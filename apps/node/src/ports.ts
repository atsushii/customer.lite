// SPDX-License-Identifier: AGPL-3.0-only
import {
  createGuardedGet,
  createNodeOutboundHttp,
  createPinnedFetch,
} from "@customer-lite/adapter-node-http";
import {
  createPostgresApiKeyStore,
  createPostgresAuthDatabase,
  createPostgresControlStore,
  createPostgresInvitationStore,
  createPostgresJobQueues,
  createPostgresProjectExecutor,
  createPostgresProvisioningStore,
  createPostgresSenderSetupStore,
  createPostgresTermsAcceptanceStore,
  createPostgresWorkspaceChangeStore,
  createPostgresWorkspacePurgeStore,
  createPostgresWorkspaceStore,
  type PostgresPool,
  type PostgresProjectExecutor,
} from "@customer-lite/adapter-postgres";
import {
  createSecretCipher,
  randomIdGenerator,
  SecretKeyConfigurationError,
  secretKeyRingFromEnv,
} from "@customer-lite/adapter-webcrypto";
import {
  ConfigurationError,
  resolveExtension,
  type FakeSentEmail,
  type Ports,
  type Settings,
} from "@customer-lite/composition";
import {
  logError,
  noAbuseScreening,
  noControlPlaneAlerts,
  noFunnelCounts,
  noOperatorAlerts,
  projectCommands,
  runWakeWithBudget,
  type Clock,
  type ProjectCommands,
  type SecretCipher,
  type WakeHandler,
  type WakeItemFailure,
} from "@customer-lite/core";
import { CLIENT_ADDRESS_HEADER } from "./client-address";
import { provisioningRefusal } from "./node-settings";
import { createDashboardFiles } from "./dashboard-files";
import type { Environment } from "./environment";
import {
  deferredSystemMailer,
  invitationDelivery,
  parseSystemMail,
  smtpTransport,
  systemMailerNow,
  type SystemMailTransport,
} from "./system-mail";

// The Node root's ports record (ADR 0079, decision 1): the Postgres stores and executor, the
// resolver-pinned network, SMTP system mail, and the dashboard build's files, handed to
// `composition`'s request side. A self-hosted installation has no cloud extension: each is its
// no-op, and there are no cloud-mode stores (decision 16 refuses cloud mode at start).

/** The process's pools, each on `DATABASE_URL` as the app role. */
export interface NodePools {
  /** The control plane's, at SERIALIZABLE (decision 15). */
  control: PostgresPool;
  /** The project executor's commands, at READ COMMITTED (decision 10). */
  executor: PostgresPool;
  /** The project stores' purges, whose statements may run as long as a purge's timeout. */
  purge: PostgresPool;
  /** The queue producers', apart from the executor's, since a drain sends alongside its session. */
  queues: PostgresPool;
}

export interface NodePortsOptions {
  clock: Clock;
  pools: NodePools;
  /** The dashboard build's directory; null serves only the API. */
  dashboardDirectory: string | null;
  /**
   * The network outbound webhooks and OAuth clients' metadata documents go out on: one
   * resolver-pinned network (`createPinnedFetch`, decision 20) when unset, a stand-in in tests.
   */
  network?: typeof fetch;
  /** The transport under system mail: SMTP when unset, a recorder in tests. */
  systemMailTransport?: SystemMailTransport;
  /** The `fetch` of the SES adapter; the platform's when unset. */
  sesFetch?: typeof fetch;
  /** The `fetch` under Turnstile's Siteverify calls; the platform's when unset. */
  turnstileFetch?: typeof fetch;
  /** Called with every email the fake provider is asked to send. */
  onFakeEmailSent?: (sent: FakeSentEmail) => void;
}

/** Work that runs past a response, kept until it settles so a shutdown or a test can wait for it. */
export interface BackgroundWork {
  run(task: Promise<unknown>): void;
  /** Settles once every task started so far, and every task those started, has settled. */
  settled(): Promise<void>;
}

export function createBackgroundWork(): BackgroundWork {
  const running = new Set<Promise<unknown>>();
  return {
    run(task) {
      const tracked = task.then(
        () => undefined,
        (error: unknown) => logError("work after a response failed", error),
      );
      running.add(tracked);
      void tracked.finally(() => running.delete(tracked));
    },
    async settled() {
      while (running.size > 0) await Promise.all(running);
    },
  };
}

/** Logs a failed wake item: its kind and the redacted error summary, never the item's data. */
function logWakeItemFailure({ item, error, quarantined }: WakeItemFailure): void {
  logError(`wake item ${item.kind} failed${quarantined ? " and was quarantined" : ""}`, error);
}

/** The cipher of webhook signing secrets (ADR 0059), or null while `SECRET_KEK_ID` is unset. */
function webhookCipherOf(env: Environment): SecretCipher | null {
  let keys;
  try {
    keys = secretKeyRingFromEnv(env);
  } catch (error) {
    if (!(error instanceof SecretKeyConfigurationError)) throw error;
    throw new ConfigurationError(error.variable, error.problem);
  }
  return keys === null ? null : createSecretCipher(keys);
}

/** The queue producers a project executor drains its outbox to. */
export type NodeJobQueues = ReturnType<typeof createPostgresJobQueues>;

/**
 * The Node root's project executor on `pool`, draining to `queues`, whose pool must be another
 * (ADR 0079, decision 11): a drain sends to the queues while it holds its own session. Self-hosted,
 * a wake has no send budget (ADR 0013) and raises no cloud alert (ADR 0038).
 */
export function nodeProjectExecutor(
  clock: Clock,
  pool: PostgresPool,
  queues: NodeJobQueues,
): PostgresProjectExecutor<ProjectCommands> {
  const onWake: WakeHandler<ProjectCommands> = (execute, { scope }) =>
    runWakeWithBudget(execute, scope, null, logWakeItemFailure);
  return createPostgresProjectExecutor<ProjectCommands>({
    commands: projectCommands,
    clock,
    ids: randomIdGenerator,
    deliveryQueue: queues.deliveries,
    operatorAlerts: noOperatorAlerts,
    webhookQueue: queues.webhooks,
    onWake,
    pool,
  });
}

const platformFetch: typeof fetch = (input, init) => fetch(input, init);

/**
 * The ports of each environment, from the root's options, built once per settings object: the
 * settings' identity is the environment's (`Ports.settings`), and on Node one environment lasts
 * the process. Every request of an environment shares its ports; the work it runs after its
 * response goes to `background`.
 */
export function nodePortsFor(
  options: NodePortsOptions,
  background: BackgroundWork,
): (env: Environment) => Ports {
  const { clock, pools } = options;
  // One pinned network for both of its uses (decision 20), so they share one connection pool.
  const network = options.network ?? createPinnedFetch();
  const clientMetadataFetch = createGuardedGet({ fetch: network });
  const transport = options.systemMailTransport ?? smtpTransport;
  const queues = createPostgresJobQueues(pools.queues, clock);
  const executor = nodeProjectExecutor(clock, pools.executor, queues);
  const purger = nodeProjectExecutor(clock, pools.purge, queues);
  const stores = {
    control: createPostgresControlStore(pools.control),
    workspaces: createPostgresWorkspaceStore(pools.control),
    apiKeys: createPostgresApiKeyStore(pools.control),
    workspaceChanges: createPostgresWorkspaceChangeStore(pools.control),
    invitations: createPostgresInvitationStore(pools.control),
    termsAcceptances: createPostgresTermsAcceptanceStore(pools.control),
    provisioning: createPostgresProvisioningStore(pools.control),
    senderSetup: createPostgresSenderSetupStore(pools.control),
    workspacePurge: createPostgresWorkspacePurgeStore(pools.control),
  };
  // Better Auth's statements on the control plane's pool, each on its own session (decision 22).
  const authDb = { db: createPostgresAuthDatabase(pools.control), dialect: "postgres" } as const;
  const dashboardAssets =
    options.dashboardDirectory === null ? null : createDashboardFiles(options.dashboardDirectory);
  const portsByEnv = new WeakMap<Environment, Ports>();
  const portsOf = (env: Environment): Ports => {
    // Read once per environment, which on Node lasts the process.
    const systemMail = parseSystemMail(env, transport);
    return {
      settings: env as Settings,
      clock,
      stores,
      authDb,
      executor,
      projectStores: purger,
      webhookHttp: (ownHosts) => createNodeOutboundHttp({ ownHosts, fetch: network }),
      webhookCipher: () => webhookCipherOf(env),
      // The `webhooks` queue is the jobs table, always there (decision 13).
      webhookQueueBound: true,
      deferredSystemMailer: deferredSystemMailer(systemMail),
      systemMailerNow: () => systemMailerNow(systemMail),
      invitationDelivery: () => invitationDelivery(env, systemMail),
      provisioningRunners: () => {
        throw provisioningRefusal();
      },
      dashboardAssets,
      sesFetch: options.sesFetch,
      turnstileFetch: options.turnstileFetch ?? platformFetch,
      clientMetadataFetch,
      onFakeEmailSent: options.onFakeEmailSent,
      clientIpHeader: CLIENT_ADDRESS_HEADER,
      runInBackground: (task) => background.run(task),
      waitUntil: (task) => background.run(task),
      extensions: {
        operatorAlerts: resolveExtension(() => noOperatorAlerts),
        controlPlaneAlerts: resolveExtension(() => noControlPlaneAlerts),
        funnelCounts: resolveExtension(() => noFunnelCounts),
        abuseScreening: resolveExtension(() => noAbuseScreening),
        creditSales: resolveExtension(() => null),
        subscriptionSales: resolveExtension(() => null),
        termsOfService: resolveExtension(() => null),
        sendBudget: resolveExtension(() => null),
        cloudStores: null,
      },
    };
  };
  return (env) => {
    let ports = portsByEnv.get(env);
    if (ports === undefined) {
      ports = portsOf(env);
      portsByEnv.set(env, ports);
    }
    return ports;
  };
}
