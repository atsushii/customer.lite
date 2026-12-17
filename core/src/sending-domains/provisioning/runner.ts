// SPDX-License-Identifier: AGPL-3.0-only
import type { ProvisioningAlertOccurrence } from "../../extensions/operator-alerts";
import { logError } from "../../log";
import type { ClaimedProvisioningJob, ProvisioningPacing } from "../../ports";
import {
  createStepContext,
  type ProvisioningRunnerDeps,
  type AccountCheck,
  type StepContext,
} from "./context";
import { associateDomain, createDomain, setMailFrom } from "./identity";
import { checkIntegrity } from "./integrity";
import { checkOwnership } from "./ownership";
import { initialPacing } from "./pacing";
import { removeDomain } from "./removal";
import { replicate } from "./replication";
import {
  ALERT_DRAIN_LIMIT,
  ALERT_RETRY_AFTER_MS,
  JOB_LEASE_MS,
  MAX_ATTEMPTS,
  MAX_JOBS_PER_TICK,
  backoffMs,
} from "./schedule";
import { runTenant } from "./tenant";
import { checkVerification } from "./verification";

/** What a tick leaves for its caller: when to wake the runner next, or null when no job waits. */
export interface ProvisioningTick {
  nextWakeAt: number | null;
}

/**
 * A Region's provisioning runner (ADR 0039): the only caller of `ProviderProvisioning` for that
 * Region. On Cloudflare a `ProvisioningRunner` Durable Object named by the Region holds one and
 * calls `tick` from its alarm, from the cron backstop, and when a request wrote a job, then arms
 * its alarm for `nextWakeAt`. Ticks never overlap, so no call starts while another is in flight: a
 * tick asked for while one runs gets the one tick that follows it, which every such caller shares,
 * so a job its caller wrote meanwhile is in the answer and no caller waits more than two ticks.
 */
export interface ProvisioningRunner {
  tick(): Promise<ProvisioningTick>;
}

export function createProvisioningRunner(deps: ProvisioningRunnerDeps): ProvisioningRunner {
  let running: Promise<ProvisioningTick> | null = null;
  // The one tick after the running one, which every tick asked for meanwhile answers.
  let next: Promise<ProvisioningTick> | null = null;
  const drain: DrainState = { lastAt: -Infinity, lastUnraisedAt: null };
  const account: AccountCheck = { confirmed: false };
  const start = () => {
    const tick = runTick(deps, drain, account).finally(() => {
      if (running === tick) running = null;
    });
    running = tick;
    return tick;
  };
  return {
    tick() {
      if (next !== null) return next;
      if (running === null) return start();
      const following = () => {
        next = null;
        return start();
      };
      next = running.then(following, following);
      return next;
    },
  };
}

/**
 * The outbox drain's state: it runs at most once a minute, so a failing alert sink is not called
 * every tick, and `lastUnraisedAt` is when an alert was last left unraised and not yet drained,
 * which the ticks keep a wake for until a drain that raised every row it read was late enough to
 * read it.
 */
interface DrainState {
  lastAt: number;
  lastUnraisedAt: number | null;
}

/** The prefix of a tick's lease owner. */
const LEASE_PREFIX = "lse";

/**
 * One tick: first the outbox rows an earlier tick could not raise, then due jobs, one at a time,
 * until one makes a provider call (or waits for the pacing to make one), at most MAX_JOBS_PER_TICK.
 */
async function runTick(
  deps: ProvisioningRunnerDeps,
  drain: DrainState,
  account: AccountCheck,
): Promise<ProvisioningTick> {
  const stored = await deps.pacing.read();
  const pacing: { current: ProvisioningPacing } = {
    current:
      stored === null
        ? initialPacing(deps.settings.intervalMs)
        : { ...stored, intervalMs: Math.max(stored.intervalMs, deps.settings.intervalMs) },
  };
  const leftUnraised = () => {
    drain.lastUnraisedAt = deps.clock.now();
  };
  if (deps.clock.now() - drain.lastAt >= ALERT_RETRY_AFTER_MS) {
    const at = deps.clock.now();
    drain.lastAt = at;
    if (!(await raiseUnraised(deps))) leftUnraised();
    else if (drain.lastUnraisedAt !== null && drain.lastUnraisedAt < at - ALERT_RETRY_AFTER_MS) {
      // It read every row left unraised, and raised them.
      drain.lastUnraisedAt = null;
    }
  }
  for (let run = 0; run < MAX_JOBS_PER_TICK; run += 1) {
    const now = deps.clock.now();
    let job: ClaimedProvisioningJob | null;
    try {
      job = await deps.store.claimNextJob({
        region: deps.region,
        now,
        leaseOwner: deps.ids.next(LEASE_PREFIX),
        leaseUntil: now + JOB_LEASE_MS,
      });
    } catch (error) {
      // A row that cannot be read stays leased, so the next claim takes the next job.
      logError(`provisioning job claim failed: ${errorName(error)}`);
      continue;
    }
    if (job === null) break;
    const step = createStepContext(deps, job, pacing, account);
    try {
      await runJob(step.context);
    } catch (error) {
      logError(`provisioning job ${job.id} (${job.kind}) threw ${errorName(error)}`);
      await retryAfterThrow(step.context);
    }
    if (!(await raise(deps, step.written()))) leftUnraised();
    if (step.stopsTick()) break;
  }
  const due = await deps.store.nextJobAt(deps.region);
  const { lastCallAt, intervalMs } = pacing.current;
  const pacedFrom = lastCallAt === null ? -Infinity : lastCallAt + intervalMs;
  const jobWake = due === null ? null : Math.max(due, pacedFrom);
  if (drain.lastUnraisedAt === null) return { nextWakeAt: jobWake };
  // When the drain is due again and the rows are more than a minute old (it drains rows strictly
  // older than a minute, hence the millisecond).
  const alertWake = Math.max(
    drain.lastAt + ALERT_RETRY_AFTER_MS,
    drain.lastUnraisedAt + ALERT_RETRY_AFTER_MS + 1,
  );
  return { nextWakeAt: jobWake === null ? alertWake : Math.min(jobWake, alertWake) };
}

/** The steps of each job kind. */
const STEPS: Record<ClaimedProvisioningJob["kind"], (context: StepContext) => Promise<void>> = {
  check_ownership: checkOwnership,
  tenant: runTenant,
  create_domain: createDomain,
  set_mail_from: setMailFrom,
  associate: associateDomain,
  check_verification: checkVerification,
  check_integrity: checkIntegrity,
  remove_domain: removeDomain,
  replicate,
};

/** The kinds whose steps make no provider call, which a lost lease never leaves unknown. */
const NO_CALL = new Set<ClaimedProvisioningJob["kind"]>(["check_ownership", "replicate"]);

async function runJob(context: StepContext): Promise<void> {
  if (context.job.leaseExpired && !NO_CALL.has(context.job.kind)) {
    // An earlier tick lost its lease mid-step: its call's outcome is unknown, so the same step
    // runs again only after backoff (ADR 0039), however often it happens.
    await retryUnsettled(context, "lease_expired");
    return;
  }
  await STEPS[context.job.kind](context);
}

/**
 * A step that threw (a store error, or a bug) runs again after backoff, counted as unsettled,
 * and never fails its domain: nothing about the provider was learnt.
 */
async function retryAfterThrow(context: StepContext): Promise<void> {
  try {
    await retryUnsettled(context, "runner_error");
  } catch (error) {
    // The lease runs out, and the next tick takes the job as one whose outcome is unknown.
    logError(`provisioning job ${context.job.id} was not released: ${errorName(error)}`);
  }
}

/**
 * A step whose outcome the runner does not know: retried after backoff, counted on its own, never failed,
 * with `provisioning:runner:error` at the tenth in a row. A create's step may have taken effect,
 * which its domain keeps, so a removal reads the identity before the claim is released.
 */
async function retryUnsettled(context: StepContext, providerReason: string): Promise<void> {
  const { job, now } = context;
  // Counted apart from `attempts`, which only the provider's answers move toward failing the domain.
  const unsettledAttempts = job.unsettledAttempts + 1;
  await context.retry({
    nextAt: now + backoffMs(unsettledAttempts),
    attempts: job.attempts,
    unsettledAttempts,
    // Unchanged: only the provider's answers start the window an `unavailable` fails a domain in.
    firstAttemptedAt: job.firstAttemptedAt,
    providerReason,
    ...(job.kind === "create_domain" ? { facts: { lastUnknownCreateAt: now } } : {}),
    ...(unsettledAttempts === MAX_ATTEMPTS
      ? { alerts: [{ condition: "provisioning:runner:error" as const }] }
      : {}),
  });
}

/** Only an error's kind: a provider's or a store's message can name the domain. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Raises occurrences after their commit, one call per workspace, and marks those it raised;
 * false when one is left in the outbox.
 */
async function raise(
  deps: ProvisioningRunnerDeps,
  written: readonly { id: number; occurrence: ProvisioningAlertOccurrence }[],
): Promise<boolean> {
  let all = true;
  const byWorkspace = new Map<
    string,
    { ids: number[]; occurrences: ProvisioningAlertOccurrence[] }
  >();
  for (const { id, occurrence } of written) {
    const group = byWorkspace.get(occurrence.workspaceId) ?? { ids: [], occurrences: [] };
    group.ids.push(id);
    group.occurrences.push(occurrence);
    byWorkspace.set(occurrence.workspaceId, group);
  }
  for (const [workspaceId, { ids, occurrences }] of byWorkspace) {
    try {
      // One workspace's incident held elsewhere keeps only its own rows (ADR 0038's outbox).
      await deps.alerts.raiseProvisioning(occurrences);
      await deps.store.markAlertsRaised(ids, deps.clock.now());
    } catch (error) {
      all = false;
      logError(
        `provisioning alerts of workspace ${workspaceId} were not raised: ${errorName(error)}`,
      );
    }
  }
  return all;
}

/**
 * Raises again the Region's outbox rows that are older than a minute and were not raised; false
 * when some are left (unread, not raised, or past the limit).
 */
async function raiseUnraised(deps: ProvisioningRunnerDeps): Promise<boolean> {
  try {
    const rows = await deps.store.unraisedAlerts(
      deps.region,
      deps.clock.now() - ALERT_RETRY_AFTER_MS,
      ALERT_DRAIN_LIMIT,
    );
    return (await raise(deps, rows)) && rows.length < ALERT_DRAIN_LIMIT;
  } catch (error) {
    logError(`provisioning alerts were not read: ${errorName(error)}`);
    return false;
  }
}
