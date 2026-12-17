// SPDX-License-Identifier: AGPL-3.0-only
import {
  type Clock,
  createProvisioningRunner,
  logError,
  type ProvisioningPacing,
  type ProvisioningPacingStore,
  type ProvisioningRunner,
  type ProvisioningRunnerDeps,
  type ProvisioningTick,
} from "@customer-lite/core";
import { DurableObject } from "cloudflare:workers";

// The provisioning runner on Cloudflare (ADR 0039): one Durable Object per provider Region, named
// by the Region, holding that Region's runner, the only caller of `ProviderProvisioning` there. It
// ticks from its alarm, from the cron backstop's wake, and from the wake of a request that wrote a
// job, and arms its alarm for the tick's `nextWakeAt`. The runner never overlaps its ticks, and
// its pacing lives in this object's storage, written before each call, so neither a wake nor a
// restart shortens the interval.

/** Where the object keeps its Region and its pacing. */
const REGION_KEY = "region";
const PACING_KEY = "pacing";

/** How long the alarm waits after a tick that threw before it ticks again. */
export const PROVISIONING_TICK_RETRY_MS = 60_000;

export interface ProvisioningRunnerDurableObjectOptions<Env> {
  /** The runner's clock, which its `nextWakeAt` is in; the alarm is armed by it. */
  clock: Clock;
  /**
   * The runner's dependencies for `region`, its pacing kept in `pacing`; null where nothing is
   * provisioned (`PROVIDER_PROVISIONING=manual`), and then a wake does nothing. Called once per
   * object instance; a throw (a refused setting) fails that wake or alarm, and the next tries again.
   */
  runnerDeps: (
    env: Env,
    region: string,
    pacing: ProvisioningPacingStore,
  ) => ProvisioningRunnerDeps | null;
}

/**
 * A wake's result crossing the RPC boundary: a thrown error travels as a value and is rethrown by
 * `wakeProvisioningRunner`, as the budget store's calls are, so it never escapes the object.
 */
export type ProvisioningWakeOutcome =
  { ok: true; tick: ProvisioningTick } | { ok: false; error: string };

/** The RPC surface of a Region's runner object. */
export interface ProvisioningRunnerDurableObjectRpc {
  /**
   * Runs a tick of `region`'s runner, which must be the Region the object is named by, and arms
   * the alarm for its `nextWakeAt`. A wake while a tick runs shares the one tick that follows it.
   */
  wake(region: string): Promise<ProvisioningWakeOutcome>;
}

export type ProvisioningRunnerDurableObjectClass<Env> = new (
  ctx: DurableObjectState,
  env: Env,
) => DurableObject<Env> & ProvisioningRunnerDurableObjectRpc;

export function createProvisioningRunnerDurableObject<Env>(
  options: ProvisioningRunnerDurableObjectOptions<Env>,
): ProvisioningRunnerDurableObjectClass<Env> {
  return class ProvisioningRunnerDurableObject
    extends DurableObject<Env>
    implements ProvisioningRunnerDurableObjectRpc
  {
    /** The runner, once built; null where nothing is provisioned. */
    #runner: ProvisioningRunner | null | undefined;

    async wake(region: string): Promise<ProvisioningWakeOutcome> {
      try {
        return { ok: true, tick: await this.#tick(await this.#bind(region)) };
      } catch (error) {
        // As after an alarm's failed tick: tried again a minute later, not only by the backstop.
        await this.#retryLater();
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    override async alarm(): Promise<void> {
      const region = await this.ctx.storage.get<string>(REGION_KEY);
      // Only a wake arms the alarm, and it records the Region first.
      if (region === undefined) return;
      try {
        await this.#tick(region);
      } catch (error) {
        // Not rethrown: the platform's alarm retries would tick again within seconds.
        logError("ProvisioningRunnerDO alarm", error);
        await this.#retryLater();
      }
    }

    /** Arms the alarm a minute from now, unless one is armed sooner; never throws. */
    async #retryLater(): Promise<void> {
      try {
        if ((await this.ctx.storage.get<string>(REGION_KEY)) === undefined) return;
        await this.#arm(options.clock.now() + PROVISIONING_TICK_RETRY_MS);
      } catch (error) {
        logError("ProvisioningRunnerDO retry", error);
      }
    }

    /** Records the object's Region at its first wake, and refuses any other. */
    async #bind(region: string): Promise<string> {
      const bound = await this.ctx.storage.get<string>(REGION_KEY);
      if (bound === undefined) await this.ctx.storage.put(REGION_KEY, region);
      else if (bound !== region) throw new Error("this provisioning runner is another Region's");
      return region;
    }

    async #tick(region: string): Promise<ProvisioningTick> {
      const runner = this.#runnerOf(region);
      if (runner === null) return { nextWakeAt: null };
      const tick = await runner.tick();
      await this.#arm(tick.nextWakeAt);
      return tick;
    }

    #runnerOf(region: string): ProvisioningRunner | null {
      if (this.#runner === undefined) {
        const storage = this.ctx.storage;
        const pacing: ProvisioningPacingStore = {
          read: async () => (await storage.get<ProvisioningPacing>(PACING_KEY)) ?? null,
          write: (value) => storage.put(PACING_KEY, value),
        };
        const deps = options.runnerDeps(this.env, region, pacing);
        this.#runner = deps === null ? null : createProvisioningRunner(deps);
      }
      return this.#runner;
    }

    /**
     * Arms the alarm for `at` unless one is armed sooner. An alarm due already is the one firing
     * now, or one this tick has done the work of, so it is moved. Nothing is due when `at` is null:
     * an alarm left armed only ticks once more, and the cron backstop wakes the runner meanwhile.
     */
    async #arm(at: number | null): Promise<void> {
      if (at === null) return;
      const current = await this.ctx.storage.getAlarm();
      if (current === null || current > at || current <= options.clock.now()) {
        await this.ctx.storage.setAlarm(at);
      }
    }
  };
}

/**
 * Wakes the runner of `region` in its namespace: one object per Region, named by it. Resolves
 * with the tick's answer; throws when the object or its tick failed.
 */
export async function wakeProvisioningRunner(
  namespace: DurableObjectNamespace,
  region: string,
): Promise<ProvisioningTick> {
  const stub = namespace.get(
    namespace.idFromName(region),
  ) as unknown as ProvisioningRunnerDurableObjectRpc;
  const outcome = await stub.wake(region);
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.tick;
}
