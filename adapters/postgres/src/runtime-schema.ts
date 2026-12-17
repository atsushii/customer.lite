// SPDX-License-Identifier: AGPL-3.0-only

// What only the container target has (ADR 0079, decision 5): the `runtime` schema, which holds
// IDs and times only, and is outside the schema-parity test. `migratePostgres` creates the schema
// and `runtime.schema_versions` itself, before any migration; version 1 is the baseline below.
// No row-level security: the scheduler and the queues read it across projects by design.

const baseline = [
  // A project's next wake (decision 11): `next_at` is written only by the executor's transaction,
  // under the project's lock, and is null while the project has none (its workspace closed). A
  // scheduler claims a due row with a lease and releases it only by its token.
  `CREATE TABLE runtime.project_wakeups (
    project_id TEXT NOT NULL PRIMARY KEY, next_at BIGINT, lease_token TEXT,
    lease_expires_at BIGINT)`,
  `CREATE INDEX project_wakeups_due ON runtime.project_wakeups (next_at) WHERE next_at IS NOT NULL`,

  // The workspace a project belongs to, as the Durable Object's binding: the first command's scope
  // binds the project, and the executor refuses a scope that pairs it with another workspace.
  // The scheduler reads the scope of a due wake from it. A purge deletes it.
  `CREATE TABLE runtime.project_bindings (
    project_id TEXT NOT NULL PRIMARY KEY, workspace_id TEXT NOT NULL)`,

  // A purged project (decision 12), which the executor reads before running anything.
  `CREATE TABLE runtime.project_tombstones (
    project_id TEXT NOT NULL PRIMARY KEY, purged_at BIGINT NOT NULL)`,

  // The queues (decision 13). A job is claimable once `visible_at` is due; a claim moves it to the
  // lease's end and sets the lease's token, so an expired lease makes the job claimable again.
  // Bodies are the Queues payloads: IDs and references, no personal data.
  `CREATE TABLE runtime.jobs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    queue TEXT NOT NULL CHECK (queue IN ('deliveries', 'webhooks', 'tracking')),
    body TEXT NOT NULL, attempts BIGINT NOT NULL DEFAULT 0, visible_at BIGINT NOT NULL,
    lease_token TEXT, enqueued_at BIGINT NOT NULL)`,
  `CREATE INDEX jobs_visible ON runtime.jobs (queue, visible_at)`,
  // Jobs past their retries, of the queues that have a dead-letter queue.
  `CREATE TABLE runtime.dead_jobs (
    id BIGINT NOT NULL PRIMARY KEY,
    queue TEXT NOT NULL CHECK (queue IN ('webhooks', 'tracking')),
    body TEXT NOT NULL, attempts BIGINT NOT NULL, enqueued_at BIGINT NOT NULL,
    died_at BIGINT NOT NULL)`,

  // A Region's provisioning runner's pacing (ADR 0039's `ProvisioningPacing`), with its recent
  // calls as JSON of times and operation names.
  `CREATE TABLE runtime.provisioning_pacing (
    region TEXT NOT NULL PRIMARY KEY, last_call_at BIGINT, interval_ms BIGINT NOT NULL,
    recent_calls TEXT NOT NULL)`,
];

/**
 * The `runtime` schema's migrations: version `n` is `postgresRuntimeMigrations[n - 1]`, applied
 * in one transaction by `migratePostgres` as the owner role.
 */
export const postgresRuntimeMigrations: readonly (readonly string[])[] = [baseline];
