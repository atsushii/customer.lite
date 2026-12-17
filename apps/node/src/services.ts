// SPDX-License-Identifier: AGPL-3.0-only
import {
  createPostgresJobQueues,
  createPostgresJobRunner,
  createPostgresScheduler,
} from "@customer-lite/adapter-postgres";
import {
  consumeQueueMessages,
  runScheduledTask,
  SIGN_IN_CLEANUP_CRON,
} from "@customer-lite/composition";
import { createApiHandler, type ApiFetch } from "./api";
import { DASHBOARD_BUILD_DIRECTORY } from "./dashboard-files";
import { databaseResponds, openPools, prepareDatabase } from "./database";
import { boundedConsumer, startDelivery, type DeliveryService } from "./delivery";
import { createInProcessEngagementDedupe } from "./engagement-dedupe";
import type { Environment } from "./environment";
import { listen, type ServiceFetch } from "./http-service";
import { nodeSettingsOf, refuseUnsupportedSettings } from "./node-settings";
import {
  createBackgroundWork,
  nodePortsFor,
  nodeProjectExecutor,
  type BackgroundWork,
  type NodePortsOptions,
} from "./ports";
import { startScheduler, type SchedulerService } from "./scheduler";
import { createTrackerHandler, trackerLists } from "./tracker";

// The services of one process (ADR 0079, decision 17): `api`, `tracker`, `delivery`, and
// `scheduler`, alone or together as `all`, over one start of the database, one set of pools, and
// one ports record per environment.

export type ServiceName = "api" | "tracker" | "delivery" | "scheduler";

/** The services each command runs. */
export const SERVICES_OF: Readonly<Record<string, readonly ServiceName[]>> = {
  api: ["api"],
  tracker: ["tracker"],
  delivery: ["delivery"],
  scheduler: ["scheduler"],
  all: ["api", "tracker", "delivery", "scheduler"],
};

export interface StartOptions extends Omit<NodePortsOptions, "pools" | "dashboardDirectory"> {
  /** The dashboard build's directory: the image's apps/dashboard/dist when unset. */
  dashboardDirectory?: string | null;
  /** The settings of each request and job: the process's environment when unset, overrides in tests. */
  environment?: () => Environment;
  /** `api` listens on the address the system picks when 0, as tests do; `PORT` when unset. */
  port?: number;
  /** `tracker`'s, as `port` is `api`'s; `TRACKER_PORT` when unset. */
  trackerPort?: number;
  /** How long `delivery` and `scheduler` wait between polls that find nothing; tests shorten it. */
  pollIntervalMs?: number;
}

export interface RunningServices {
  /** `api`'s port and handler, when the process runs it. */
  api: { port: number; fetch: ApiFetch } | null;
  /** `tracker`'s port and handler, when the process runs it. */
  tracker: { port: number; fetch: ServiceFetch } | null;
  delivery: DeliveryService | null;
  scheduler: SchedulerService | null;
  /** The work every service started past a response or a job, such as the fake provider's webhooks. */
  background: BackgroundWork;
  /**
   * Stops listening and claiming, lets the requests, batches, and wakes in flight finish, and the
   * work they started, then closes the pools: what `SIGTERM` runs (decision 17).
   */
  close(): Promise<void>;
}

/** A service listening on its port: its handler, and how it stops listening. */
type Listening = { port: number; fetch: ServiceFetch; close(): Promise<void> };

/**
 * Starts `services`: refuses what the Node root does not run, readies the database (`api` applies
 * the migrations where `MIGRATION_DATABASE_URL` is set; every other service, `tracker` among them,
 * waits for them, and refuses a newer schema), opens the pools, and starts each service. A refusal throws a
 * `ConfigurationError` naming its variable, never its value.
 */
export async function startServices(
  env: Environment,
  services: readonly ServiceName[],
  options: StartOptions,
): Promise<RunningServices> {
  refuseUnsupportedSettings(env);
  const settings = nodeSettingsOf(env);
  const { clock } = options;
  await prepareDatabase(settings, clock, services.includes("api"));
  const pools = await openPools(settings);
  const environment = options.environment ?? (() => env);
  const background = createBackgroundWork();
  const portsOf = nodePortsFor(
    {
      ...options,
      pools,
      dashboardDirectory:
        options.dashboardDirectory === undefined
          ? DASHBOARD_BUILD_DIRECTORY
          : options.dashboardDirectory,
    },
    background,
  );
  const intervalMs = options.pollIntervalMs;

  const delivery = services.includes("delivery")
    ? startDelivery({
        runner: createPostgresJobRunner({
          pool: pools.jobs,
          clock,
          consume: boundedConsumer((messages) =>
            consumeQueueMessages(messages, portsOf(environment())),
          ),
        }),
        intervalMs,
      })
    : null;

  let scheduler: SchedulerService | null = null;
  if (services.includes("scheduler")) {
    // The wakes' executor shares the scheduler's pool; its queue producers have their own.
    const executor = nodeProjectExecutor(
      clock,
      pools.scheduler,
      createPostgresJobQueues(pools.schedulerQueues, clock),
    );
    scheduler = startScheduler({
      scheduler: createPostgresScheduler({
        pool: pools.scheduler,
        clock,
        runWake: (scope) => executor.runDueWakes(scope),
      }),
      clock,
      cleanUp: () => runScheduledTask(SIGN_IN_CLEANUP_CRON, portsOf(environment())),
      intervalMs,
    });
  }

  const healthy = () => databaseResponds(pools.health);
  let api: Listening | null = null;
  let tracker: Listening | null = null;
  const close = async () => {
    await Promise.all([api?.close(), tracker?.close(), delivery?.stop(), scheduler?.stop()]);
    await background.settled();
    await pools.end();
  };
  const serve = async (fetch: ServiceFetch, port: number): Promise<Listening> => {
    try {
      return { fetch, ...(await listen(fetch, port)) };
    } catch (error) {
      // A port taken stops what already started, so the process exits with the refusal.
      await close();
      throw error;
    }
  };

  if (services.includes("api")) {
    api = await serve(
      createApiHandler({
        environment,
        forwarding: settings.forwarding,
        portsOf,
        healthy,
      }),
      options.port ?? settings.port,
    );
  }
  if (services.includes("tracker")) {
    tracker = await serve(
      createTrackerHandler({
        environment,
        forwarding: settings.forwarding,
        clock,
        lists: trackerLists(),
        // On a pool of its own, so a burst of clicks waits on no executor's drain, nor they on it.
        trackingQueue: createPostgresJobQueues(pools.tracking, clock).tracking,
        engagementDedupe: createInProcessEngagementDedupe(clock),
        healthy,
        defer: (work) => background.run(work),
      }),
      options.trackerPort ?? settings.trackerPort,
    );
  }

  const exposed = (service: Listening | null) =>
    service === null ? null : { port: service.port, fetch: service.fetch };
  return {
    api: exposed(api),
    tracker: exposed(tracker),
    delivery,
    scheduler,
    background,
    close,
  };
}

/** What a running `api` service offers its caller. */
export interface RunningApi {
  /** The port it listens on. */
  port: number;
  fetch: ApiFetch;
  background: BackgroundWork;
  /** Stops listening, lets work after responses settle, and closes the pools. */
  close(): Promise<void>;
}

/** Starts the `api` service alone. */
export async function startApi(env: Environment, options: StartOptions): Promise<RunningApi> {
  const running = await startServices(env, ["api"], options);
  return { ...running.api!, background: running.background, close: running.close };
}
