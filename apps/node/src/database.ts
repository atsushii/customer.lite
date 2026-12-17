// SPDX-License-Identifier: AGPL-3.0-only
import {
  AppRoleError,
  checkAppServer,
  checkNotProjectOwner,
  checkDefaultIsolation,
  checkMigrationRole,
  connectPostgres,
  createPostgresPool,
  createPostgresSchedulerPool,
  migratePostgres,
  migrationsRunning,
  postgresControlMigrations,
  postgresRuntimeMigrations,
  projectIsolationProblems,
  PURGE_QUERY_TIMEOUT_MS,
  SCHEDULER_POOL_SIZE,
  withPooledSession,
  type PostgresPool,
  type PostgresSession,
  type SchemaMigrations,
  type TransactionIsolation,
} from "@customer-lite/adapter-postgres";
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import { ConfigurationError } from "@customer-lite/composition";
import { logError, type Clock } from "@customer-lite/core";
import type { NodeSettings } from "./node-settings";
import type { NodePools } from "./ports";

// The database at start (ADR 0079, decisions 6, 7, 9, 15, and 24): the migrations, applied by the
// owner role of `MIGRATION_DATABASE_URL` or awaited, and the refusals of a database the app role
// may not run on, each naming its variable, never its value.

/** Every schema this release migrates, in order (decision 5). */
export const SCHEMAS: readonly SchemaMigrations[] = [
  { schema: "runtime", migrations: postgresRuntimeMigrations },
  { schema: "control", migrations: postgresControlMigrations },
  { schema: "project", migrations: postgresProjectMigrations },
];

/** How often a service waiting for the migrations looks again. */
export const SCHEMA_POLL_INTERVAL_MS = 1_000;
/** How many looks apart a waiting service logs that it still waits: five minutes' at the default. */
const WAIT_LOG_EVERY_POLLS = 300;

/**
 * The sessions of each of a process's pools on `DATABASE_URL`. A pool opens a session only when
 * one is borrowed, so a process opens only the pools of the services it runs; the scheduler's
 * pool is `SCHEDULER_POOL_SIZE`.
 */
const POOL_SIZES = {
  control: 10,
  executor: 10,
  purge: 2,
  queues: 4,
  health: 1,
  // One per queue's loop in `delivery`, each claiming or settling in turn.
  jobs: 3,
  // A scheduler's wakes each drain to the queues alongside their own session (decision 11).
  schedulerQueues: SCHEDULER_POOL_SIZE,
  // The tracker's clicks and opens, one statement each, apart from the executors' drains.
  tracking: 2,
} as const;

/**
 * The most sessions one process opens on `DATABASE_URL`: every pool, the scheduler's included, as
 * `all` runs them. Size the server's `max_connections` by it (docker-compose.yml).
 */
export const SESSIONS_PER_PROCESS =
  Object.values(POOL_SIZES).reduce((sum, size) => sum + size, 0) + SCHEDULER_POOL_SIZE;

/** How long `/healthz` waits for the database. */
export const HEALTH_TIMEOUT_MS = 2_000;

/**
 * The problems of a driver's or the system's error, by its code: their messages carry the URL's
 * parts (its role, database, or host), which a refusal never names (decisions 7 and 23).
 */
const DRIVER_PROBLEMS: Readonly<Record<string, string>> = {
  "28P01": "names a role that cannot log in with its password",
  "28000": "names a role the server does not let log in",
  "3D000": "names a database that does not exist",
  "42501": "names a role without the privileges this needs",
  "57P03": "names a server that is starting up or shutting down",
  ECONNREFUSED: "names a server that refuses connections",
  ECONNRESET: "names a server that closed the connection",
  ENOTFOUND: "names a host that does not resolve",
  EAI_AGAIN: "names a host that does not resolve",
  ETIMEDOUT: "names a server that does not answer",
};

/** What a refusal says about `error`: the adapter's own words, or a fixed phrase for a code. */
function problemOf(error: unknown): string {
  if (!(error instanceof Error)) return "names a database the Node root cannot use";
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string") {
    const known = DRIVER_PROBLEMS[code];
    if (known !== undefined) return known;
    // A SQLSTATE or a system error's code is a code, never a value.
    const shown =
      /^[0-9A-Z]{5}$/.test(code) || /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? ` (${code})` : "";
    return `names a database the Node root cannot use${shown}`;
  }
  // Without a code, the error is the adapter's or the driver's own, which names no value: a
  // refusal of `checkAppDatabase`, `checkMigrationRole`, or `migratePostgres`, a URL
  // `postgresClientConfig` refuses, or a connection timeout.
  return `names a database the Node root refuses: ${error.message}`;
}

/** An error of `work` as a refusal naming `variable`; its message names no URL, role, or host. */
async function naming<T>(variable: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    throw new ConfigurationError(variable, problemOf(error));
  }
}

/** Opens a session on `url` as `variable`'s role, a failure refused naming `variable`. */
export function connectAs(variable: string, url: string) {
  return naming(variable, () => connectPostgres(variable, url, "read committed"));
}

/**
 * Applies the pending migrations as the owner role of `MIGRATION_DATABASE_URL`, over one direct
 * session, under the runner's advisory lock (decision 9), giving `DATABASE_URL`'s role the data;
 * refuses a superuser login there, or one reaching the server's files, before it migrates anything
 * (decision 7).
 */
export async function applyMigrations(settings: NodeSettings, clock: Clock): Promise<void> {
  const url = settings.migrationDatabaseUrl;
  if (url === null) throw new ConfigurationError("MIGRATION_DATABASE_URL", "is not set");
  const owner = await connectAs("MIGRATION_DATABASE_URL", url);
  try {
    await naming("MIGRATION_DATABASE_URL", async () => {
      await checkMigrationRole(owner);
      try {
        await migratePostgres(owner, SCHEMAS, clock.now(), settings.appRole);
      } catch (error) {
        // The role the migrations grant the data to is DATABASE_URL's, not the owner's.
        if (!(error instanceof AppRoleError)) throw error;
        throw new ConfigurationError(
          "DATABASE_URL",
          `names a role the migrations refuse to grant the data to: ${error.message}`,
        );
      }
    });
  } finally {
    await owner.end().catch(() => undefined);
  }
}

/** Postgres's SQLSTATE for a statement its role has no privilege for. */
const INSUFFICIENT_PRIVILEGE = "42501";

/** Each schema's version, or null while the migrations have not made the versions' table. */
async function schemaVersions(db: PostgresSession): Promise<Map<string, number> | null> {
  // The catalogs, which every role reads, say whether the table is there yet.
  const { rows: tables } = await db.query(
    "SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'runtime' AND c.relname = 'schema_versions'",
  );
  if (tables.length === 0) return null;
  let rows;
  try {
    ({ rows } = await db.query(
      "SELECT schema_name AS schema, max(version) AS version FROM runtime.schema_versions GROUP BY schema_name",
    ));
  } catch (error) {
    if ((error as { code?: unknown }).code !== INSUFFICIENT_PRIVILEGE) {
      throw new ConfigurationError("DATABASE_URL", problemOf(error));
    }
    // A runner gives the app role its grants last: until it has, the role reads nothing.
    if (await migrationsRunning(db)) return null;
    // The migrations ran, but gave this role nothing: it is not the role they were run for.
    throw new ConfigurationError(
      "DATABASE_URL",
      "names a role the migrations gave no access to: set MIGRATION_DATABASE_URL here, or run apps/node migrate with this DATABASE_URL",
    );
  }
  return new Map((rows as { schema: string; version: number }[]).map((r) => [r.schema, r.version]));
}

/** Whether every schema is at this release's version; refuses one a later release migrated. */
async function schemasAtRelease(db: PostgresSession): Promise<boolean> {
  const versions = await schemaVersions(db);
  if (versions === null) return false;
  for (const { schema, migrations } of SCHEMAS) {
    if ((versions.get(schema) ?? 0) > migrations.length) {
      throw new ConfigurationError(
        "DATABASE_URL",
        `names a database whose ${schema} schema a later release migrated: run that release or a later one`,
      );
    }
  }
  return SCHEMAS.every(({ schema, migrations }) => versions.get(schema) === migrations.length);
}

/** Refuses an app session whose database the migrations just applied did not reach. */
export async function checkMigrated(db: PostgresSession): Promise<void> {
  if (!(await schemasAtRelease(db))) {
    throw new ConfigurationError(
      "DATABASE_URL",
      "names a database the migrations did not reach: it and MIGRATION_DATABASE_URL must name the same database",
    );
  }
}

/**
 * Waits until every schema is at this release's version, as a service does while another applies
 * the migrations (decision 9), looking again every `pollMs`; refuses a schema a later release
 * migrated.
 */
export async function waitForSchemas(
  db: PostgresSession,
  pollMs = SCHEMA_POLL_INTERVAL_MS,
): Promise<void> {
  for (let polls = 0; !(await schemasAtRelease(db)); polls += 1) {
    // Once, and then about every few minutes, so a wait that does not end shows in the logs.
    if (polls % WAIT_LOG_EVERY_POLLS === 0) {
      logError("waiting for the database's migrations: MIGRATION_DATABASE_URL is not set here");
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * The start refusals that need no migrated schema (decisions 6 and 24): a server below Postgres
 * 17, a login row-level security does not bind or that reaches the server's files, and a database
 * whose text does not order and fold as SQLite's. Run before any migration or wait, so a refused
 * database is left untouched.
 */
export async function checkServer(db: PostgresSession): Promise<void> {
  await naming("DATABASE_URL", () => checkAppServer(db));
}

/**
 * The start refusals on the migrated schemas (decision 7): a login that owns the project tables,
 * and a `project` schema that breaks the isolation rules.
 */
export async function checkSchemas(db: PostgresSession): Promise<void> {
  await naming("DATABASE_URL", () => checkNotProjectOwner(db));
  const problems = await projectIsolationProblems(db);
  if (problems.length > 0) {
    throw new ConfigurationError(
      "DATABASE_URL",
      `names a database whose project schema breaks row-level isolation: ${problems.join("; ")}`,
    );
  }
}

/** Refuses a pool whose sessions do not default to `isolation`, as a pooler that drops startup options leaves them. */
async function checkPoolIsolation(pool: PostgresPool, isolation: TransactionIsolation) {
  await naming("DATABASE_URL", async () => {
    const session = await pool.connect();
    try {
      await checkDefaultIsolation(session, isolation);
    } finally {
      session.release();
    }
  });
}

export interface ProcessPools extends NodePools {
  /** `/healthz`'s, whose statements give up after `HEALTH_TIMEOUT_MS`. */
  health: PostgresPool;
  /** The `delivery` service's job runner's: its claims and settlements. */
  jobs: PostgresPool;
  /** The `scheduler` service's: its claims and releases, and the executor that runs its wakes. */
  scheduler: PostgresPool;
  /** The queue producers of the scheduler's executor, apart from its pool. */
  schedulerQueues: PostgresPool;
  /** The `tracker` service's producer of the `tracking` queue. */
  tracking: PostgresPool;
  end(): Promise<void>;
}

/** A process's pools on `DATABASE_URL`, the executors' checked for their default isolation. */
export async function openPools(settings: NodeSettings): Promise<ProcessPools> {
  const url = settings.databaseUrl;
  const open = (isolation: TransactionIsolation, max: number, queryTimeoutMs?: number) =>
    createPostgresPool("DATABASE_URL", url, isolation, { max, queryTimeoutMs });
  const pools = {
    control: open("serializable", POOL_SIZES.control),
    executor: open("read committed", POOL_SIZES.executor),
    purge: open("read committed", POOL_SIZES.purge, PURGE_QUERY_TIMEOUT_MS),
    queues: open("read committed", POOL_SIZES.queues),
    health: open("read committed", POOL_SIZES.health, HEALTH_TIMEOUT_MS),
    jobs: open("read committed", POOL_SIZES.jobs),
    scheduler: createPostgresSchedulerPool("DATABASE_URL", url),
    schedulerQueues: open("read committed", POOL_SIZES.schedulerQueues),
    tracking: open("read committed", POOL_SIZES.tracking),
  };
  const end = () => Promise.all(Object.values(pools).map((pool) => pool.end())).then(() => {});
  try {
    await checkPoolIsolation(pools.control, "serializable");
    await checkPoolIsolation(pools.executor, "read committed");
  } catch (error) {
    await end();
    throw error;
  }
  return { ...pools, end };
}

/**
 * The database at a service's start (decision 9): the refusals that need no schema, then the
 * migrations, applied when `migrate` and `MIGRATION_DATABASE_URL` is set, else awaited (a newer
 * schema refused), then the refusals on the migrated schemas.
 */
export async function prepareDatabase(
  settings: NodeSettings,
  clock: Clock,
  migrate: boolean,
): Promise<void> {
  const session = await connectAs("DATABASE_URL", settings.databaseUrl);
  try {
    await checkServer(session);
    if (!migrate || settings.migrationDatabaseUrl === null) await waitForSchemas(session);
    else {
      await applyMigrations(settings, clock);
      await checkMigrated(session);
    }
    await checkSchemas(session);
  } finally {
    await session.end().catch(() => undefined);
  }
}

/** Whether the database answers within `HEALTH_TIMEOUT_MS`, for `/healthz`. */
export async function databaseResponds(pool: PostgresPool): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), HEALTH_TIMEOUT_MS);
  });
  const probe = withPooledSession(pool, (session) => session.query("SELECT 1")).then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([probe, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
