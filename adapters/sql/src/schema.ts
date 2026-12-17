// SPDX-License-Identifier: AGPL-3.0-only
import {
  definitionHash,
  type PlanLimitedRelease,
  type ReservationState,
  type WorkflowDefinition,
} from "@customer-lite/core";
import type { Generated, Kysely } from "kysely";

// The project-store schema shared by DO SQLite and node:sqlite (ADR 0010).
// Every table carries project_id, so it stays aligned with the Postgres schema.
// Timestamps are integer milliseconds; JSON columns are text; booleans are 0/1.

export interface DB {
  audiences: {
    project_id: string;
    id: string;
    name: string;
    condition: string;
    created_at: number;
    fingerprint: string;
  };
  audience_customers: { project_id: string; customer_id: string; customer_key: string };
  audience_event_names: { project_id: string; name: string; since: number };
  customer_event_stats: { project_id: string; customer_id: string; name: string; last_at: number };
  schedule_recipient_chunks: {
    project_id: string;
    occurrence_id: string;
    position: number;
    recipients: string;
  };
  schedule_occurrences: {
    project_id: string;
    id: string;
    workflow_id: string;
    version: number;
    activation_epoch: number;
    fire_at: number;
    due_at: number | null;
    status: string;
    cursor: string | null;
    remaining: string;
    cleanup_only: number;
    selected: number;
    wake_failures: number;
  };
  customers: {
    project_id: string;
    id: string;
    email: string | null;
    attributes: string;
    unsubscribed_at: number | null;
    created_at: number;
    updated_at: number;
  };
  events: {
    project_id: string;
    id: string;
    customer_id: string;
    name: string;
    properties: string;
    idempotency_key: string | null;
    received_at: number;
  };
  workflows: {
    project_id: string;
    id: string;
    name: string;
    status: string;
    /** The latest version; the column keeps its first name so migration 2 only adds columns. */
    current_version: number;
    live_version: number | null;
    activation_epoch: number;
    reentry_policy: string;
    /** The workflow's own tracking (ADR 0046): 0 turns it off, 1 follows the project. */
    tracking_opens: number;
    tracking_clicks: number;
    /** The user's pause (ADR 0044): when, and who paused it, as a change records them; null while not paused. */
    paused_at: number | null;
    paused_by_kind: string | null;
    paused_by_id: string | null;
    paused_by_user_id: string | null;
    created_at: number;
    updated_at: number;
  };
  workflow_versions: {
    project_id: string;
    workflow_id: string;
    version: number;
    definition: string;
    definition_hash: string;
    created_at: number;
  };
  workflow_entries: {
    project_id: string;
    run_id: string;
    workflow_id: string;
    customer_id: string;
    active: number;
    policy: string;
  };
  runs: {
    project_id: string;
    id: string;
    workflow_id: string;
    version: number;
    activation_epoch: number;
    customer_id: string;
    event_id: string;
    status: string;
    reason: string | null;
    current_step_id: string | null;
    wake_at: number | null;
    wake_failures: number;
    quarantined_at: number | null;
    created_at: number;
    updated_at: number;
  };
  step_logs: {
    project_id: string;
    seq: Generated<number>;
    run_id: string;
    step_id: string;
    outcome: string;
    message_id: string | null;
    at: number;
  };
  messages: {
    project_id: string;
    id: string;
    run_id: string;
    /** The run's workflow and pinned version (ADR 0047); `''` and 0 on a row whose run was gone at migration 13. */
    workflow_id: string;
    workflow_version: number;
    step_id: string;
    customer_id: string;
    to_address: string | null;
    from_address: string;
    subject: string;
    body: string;
    state: string;
    reason: string | null;
    attempt_id: string | null;
    attempt_count: number;
    unavailable_attempt_count: number;
    first_attempted_at: number | null;
    attempted_at: number | null;
    deadline_at: number | null;
    not_before: number | null;
    /** When the message first entered `waiting` (ADR 0044); set once. */
    first_waiting_at: number | null;
    provider_message_id: string | null;
    provider_reason: string | null;
    unsubscribe_token_hash: string | null;
    provider: string | null;
    delivery_status: string | null;
    /** Whether the latest recorded attempt had a link rewritten to the tracker (ADR 0055): 0 or 1. */
    tracked_clicks: number;
    /** Whether the latest recorded attempt went out with the open pixel (ADR 0046): 0 or 1. */
    tracked_opens: number;
    /** First-time facts (ADR 0047): written once, from null to a time. */
    accepted_at: number | null;
    sent_at: number | null;
    delivered_at: number | null;
    delayed_at: number | null;
    soft_bounced_at: number | null;
    bounced_at: number | null;
    complained_at: number | null;
    rejected_at: number | null;
    unsubscribed_at: number | null;
    first_click_at: number | null;
    first_human_click_at: number | null;
    first_open_at: number | null;
    first_human_open_at: number | null;
    wake_failures: number;
    quarantined_at: number | null;
    created_at: number;
    updated_at: number;
  };
  /** Recorded opens and clicks (ADR 0046): no IP address, user agent, or URL. An open has no link_index. */
  engagement_records: {
    project_id: string;
    event_id: string;
    message_id: string;
    kind: string;
    link_index: number | null;
    /** When the tracker answered the request. */
    at: number;
    class: string;
    reason: string | null;
    classifier_version: string;
    /** When the store applied it. */
    recorded_at: number;
  };
  provider_events: {
    project_id: string;
    provider_event_id: string;
    message_id: string;
    type: string;
    received_at: number;
  };
  usage_ledger: {
    project_id: string;
    seq: Generated<number>;
    message_id: string;
    kind: string;
    at: number;
  };
  suppressions: {
    project_id: string;
    address: string;
    reason: string;
    at: number;
  };
  send_approvals: {
    project_id: string;
    id: string;
    workflow_id: string;
    version: number;
    definition_hash: string;
    reentry_policy: string;
    status: string;
    requested_at: number;
    expires_at: number;
    decided_link_id: string | null;
    decided_by: string | null;
    decided_at: number | null;
  };
  send_approval_links: {
    project_id: string;
    id: string;
    approval_id: string;
    approver_id: string;
    /** SHA-256 of the link's secret; the secret itself is never stored. */
    secret_hash: string;
    mailed_at: number | null;
  };
  send_approval_link_counts: {
    project_id: string;
    /** UTC day: floor(ms / 86_400_000). */
    day: number;
    links: number;
  };
  /** Send confirmation tokens (ADR 0050). */
  send_confirmations: {
    project_id: string;
    /** SHA-256 of the token; the token itself is never stored. */
    token_hash: string;
    request_hash: string;
    binding_hash: string;
    created_at: number;
    expires_at: number;
    used_at: number | null;
    result_reference: string | null;
  };
  /** One row per project once its workspace's sending setup was replicated (ADR 0034). */
  sender_replica: {
    project_id: string;
    provider_tenant: string | null;
    /** The tenant's provider Region (ADR 0037); null in a row written before Regions. */
    provider_region: string | null;
    /** The control plane's version of the replica; -1 for a row written before versions (ADR 0035). */
    version: number;
    /** The workspace's state, `open` or `closed` (ADR 0064); `open` in a row written before it. */
    workspace_state: string;
  };
  verified_sending_domains: {
    project_id: string;
    domain: string;
  };
  /**
   * The project's changes and who made them (ADR 0057), append-only. `detail` is the JSON of the
   * kind's fields other than the workflow; `by_user_id` is a grant's user.
   */
  changes: {
    project_id: string;
    id: string;
    created_at: number;
    kind: string;
    workflow_id: string | null;
    detail: string;
    by_kind: string;
    by_id: string;
    by_user_id: string | null;
  };
  /**
   * The project's webhook endpoints (ADR 0059). Secrets are AES-256-GCM ciphertext (ADR 0021),
   * never plaintext; `event_types` is a JSON list; `enabled` is 0 or 1; a last failure has a
   * status or an error class.
   */
  webhook_endpoints: {
    project_id: string;
    id: string;
    name: string;
    url: string;
    event_types: string;
    frequency: string;
    enabled: number;
    secret_ciphertext: string;
    secret_last4: string;
    /** JSON list of the earlier secrets that still sign: ciphertext, last four, and expiry. */
    earlier_secrets: string;
    last_failure_at: number | null;
    last_failure_status: number | null;
    last_failure_error: string | null;
    /** 1 when the last failed batch was given up; null without a failure. */
    last_failure_given_up: number | null;
    last_given_up_at: number | null;
    /** When a batch last reached the endpoint; null before the first. */
    last_delivered_at: number | null;
    idempotency_key: string | null;
    created_at: number;
    updated_at: number;
  };
  /** When the project last claimed a webhook test send (ADR 0059); no row until its first. */
  webhook_tests: {
    project_id: string;
    last_at: number;
  };
  /**
   * The user's pause of all the project's sending (ADR 0044): at most one row, null columns once
   * resumed; no row until it was first paused.
   */
  project_sending: {
    project_id: string;
    paused_at: number | null;
    paused_by_kind: string | null;
    paused_by_id: string | null;
    paused_by_user_id: string | null;
  };
  /**
   * The project's send budget state (ADR 0013, `SendBudgetState`): the lease request in flight
   * and whether the budget answered it exhausted, the release of plan-limited messages (`idle`,
   * `pending`, or `released`), and when the wake last asked the budget on its own. At most one
   * row; none until a send first needed a lease or the budget first woke the store.
   */
  send_budget: {
    project_id: string;
    pending_lease_key: string | null;
    exhausted_lease_key: string | null;
    plan_limited_release: PlanLimitedRelease;
    checked_at: number | null;
  };
  /**
   * Leases of the workspace's send budget installed in the store (ADR 0013, ADR 0063), one per
   * grant: `reserved` counts held and consumed reservations, `consumed` those a Send event
   * consumed, `reported` the lowest consumed count the budget recorded (null until reported).
   */
  send_budget_leases: {
    project_id: string;
    grant_id: string;
    amount: number;
    expires_at: number;
    /** The credit grant the lease draws from; null for the allowance. */
    credit_grant_id: string | null;
    reserved: number;
    consumed: number;
    reported: number | null;
  };
  /** One reservation per send attempt that drew a unit; `state` is held, consumed, released, or returned. */
  send_budget_reservations: {
    project_id: string;
    message_id: string;
    attempt_id: string;
    grant_id: string;
    state: ReservationState;
  };
  /** One row per project once its settings were first set; without one the defaults apply (ADR 0046). */
  project_settings: {
    project_id: string;
    tracking_opens: number;
    tracking_clicks: number;
  };
  outbox: {
    project_id: string;
    seq: Generated<number>;
    /** `OutboxEntry.kind`: `deliver` for the delivery queue, `alert` for `OperatorAlerts`. */
    kind: string;
    job: string;
    created_at: number;
  };
  wakeups: {
    project_id: string;
    at: number;
    /** The write sequence it was last written at: raised by every registration of its time. */
    seq: number;
  };
  /** The last write sequence a project's wakes were given; it only rises (ADR 0079, decision 11). */
  wakeup_sequence: {
    project_id: string;
    seq: number;
  };
  /** Message events waiting for the wake to hand them to the `webhooks` queue (ADR 0059). */
  webhook_outbox: {
    seq: Generated<number>;
    project_id: string;
    endpoint_id: string;
    /** The `MessageEvent` as JSON: IDs and codes only. */
    event: string;
    created_at: number;
    /** A row a failed send left is not handed over again before this; 0 until then. */
    not_before: number;
  };
  schema_migrations: {
    version: number;
    applied_at: number;
  };
}

/**
 * Migration 13's backfill: the fact column each stored provider event type fills. Frozen with
 * that migration: a fact added later gets its own migration, never a line here.
 */
const MIGRATION_13_FACT_COLUMNS = {
  send: "sent_at",
  delivered: "delivered_at",
  delayed: "delayed_at",
  soft_bounce: "soft_bounced_at",
  hard_bounce: "bounced_at",
  complaint: "complained_at",
  reject: "rejected_at",
} as const;

/**
 * A message's cohort time (ADR 0047): its first claim, or its creation when it was never
 * claimed. Reports select by this exact expression and migration 14 indexes it, so SQLite reads
 * the index; a report written with another spelling of it would scan the table.
 */
export const MESSAGE_COHORT_AT = "COALESCE(first_attempted_at, created_at)";

/**
 * The condition of the partial index of one workflow's waiting runs (migration 25, ADR 0061),
 * which the migration's text freezes and a test holds this to. runs.list's query carries it word
 * for word, as SQL text and never with a bound parameter:
 * SQLite proves a partial index usable only from the very term, and `INDEXED BY` refuses the
 * query ("no query solution") when it cannot.
 */
export const RUN_WAITING = "status = 'waiting'";

/**
 * The condition of the partial index of waiting messages (migration 29, ADR 0044), frozen like
 * RUN_WAITING: a query that reads the index carries it word for word, as SQL text.
 */
export const MESSAGE_WAITING = "state = 'waiting' AND quarantined_at IS NULL";

/** One step of a migration: a SQL statement, or a data change SQL alone cannot make. */
export type MigrationStep = string | ((db: Kysely<DB>) => Promise<void>);

/** Stores the definition hash of every saved version (ADR 0033). */
async function hashSavedDefinitions(db: Kysely<DB>): Promise<void> {
  const versions = await db
    .selectFrom("workflow_versions")
    .select(["project_id", "workflow_id", "version", "definition"])
    .execute();
  for (const v of versions) {
    await db
      .updateTable("workflow_versions")
      .set({ definition_hash: definitionHash(JSON.parse(v.definition) as WorkflowDefinition) })
      .where("project_id", "=", v.project_id)
      .where("workflow_id", "=", v.workflow_id)
      .where("version", "=", v.version)
      .execute();
  }
}

/** Forward-only SQLite migrations, applied in order. Index i is schema version i + 1. */
export const sqliteMigrations: readonly (readonly MigrationStep[])[] = [
  [
    `CREATE TABLE customers (
      project_id TEXT NOT NULL, id TEXT NOT NULL, email TEXT, attributes TEXT NOT NULL,
      unsubscribed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id))`,
    `CREATE TABLE events (
      project_id TEXT NOT NULL, id TEXT NOT NULL, customer_id TEXT NOT NULL, name TEXT NOT NULL,
      properties TEXT NOT NULL, idempotency_key TEXT, received_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id))`,
    `CREATE TABLE workflows (
      project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
      current_version INTEGER NOT NULL, activation_epoch INTEGER NOT NULL, reentry_policy TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id))`,
    `CREATE TABLE workflow_versions (
      project_id TEXT NOT NULL, workflow_id TEXT NOT NULL, version INTEGER NOT NULL,
      definition TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, workflow_id, version))`,
    `CREATE TABLE workflow_entries (
      project_id TEXT NOT NULL, run_id TEXT NOT NULL, workflow_id TEXT NOT NULL,
      customer_id TEXT NOT NULL, active INTEGER NOT NULL, policy TEXT NOT NULL,
      PRIMARY KEY (project_id, run_id))`,
    // At most one active run per workflow and customer unless the policy is `always` (ADR 0017).
    `CREATE UNIQUE INDEX workflow_entries_one_active ON workflow_entries (project_id, workflow_id, customer_id)
      WHERE active = 1 AND policy <> 'always'`,
    `CREATE TABLE runs (
      project_id TEXT NOT NULL, id TEXT NOT NULL, workflow_id TEXT NOT NULL, version INTEGER NOT NULL,
      activation_epoch INTEGER NOT NULL, customer_id TEXT NOT NULL, event_id TEXT NOT NULL,
      status TEXT NOT NULL, reason TEXT, current_step_id TEXT, wake_at INTEGER,
      wake_failures INTEGER NOT NULL, quarantined_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id))`,
    `CREATE INDEX runs_due ON runs (project_id, wake_at) WHERE status = 'waiting' AND quarantined_at IS NULL`,
    `CREATE TABLE step_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, run_id TEXT NOT NULL,
      step_id TEXT NOT NULL, outcome TEXT NOT NULL, message_id TEXT, at INTEGER NOT NULL)`,
    `CREATE INDEX step_logs_run ON step_logs (project_id, run_id, seq)`,
    `CREATE TABLE messages (
      project_id TEXT NOT NULL, id TEXT NOT NULL, run_id TEXT NOT NULL, step_id TEXT NOT NULL,
      customer_id TEXT NOT NULL, to_address TEXT, from_address TEXT NOT NULL, subject TEXT NOT NULL,
      body TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, attempt_id TEXT,
      attempt_count INTEGER NOT NULL, attempted_at INTEGER, deadline_at INTEGER, not_before INTEGER,
      provider_message_id TEXT, delivery_status TEXT, wake_failures INTEGER NOT NULL,
      quarantined_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id),
      UNIQUE (project_id, run_id, step_id))`,
    `CREATE INDEX messages_customer ON messages (project_id, customer_id, created_at)`,
    `CREATE INDEX messages_due ON messages (project_id, deadline_at) WHERE deadline_at IS NOT NULL AND quarantined_at IS NULL`,
    `CREATE TABLE provider_events (
      project_id TEXT NOT NULL, provider_event_id TEXT NOT NULL, message_id TEXT NOT NULL,
      type TEXT NOT NULL, received_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, provider_event_id))`,
    `CREATE TABLE usage_ledger (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, message_id TEXT NOT NULL,
      kind TEXT NOT NULL, at INTEGER NOT NULL,
      UNIQUE (project_id, message_id, kind))`,
    `CREATE TABLE suppressions (
      project_id TEXT NOT NULL, address TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (project_id, address))`,
    `CREATE TABLE outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, job TEXT NOT NULL,
      created_at INTEGER NOT NULL)`,
    `CREATE TABLE wakeups (project_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (project_id, at))`,
  ],
  // 2: the live version, separate from the latest saved version, and the definition hash (ADR 0033).
  [
    `ALTER TABLE workflows ADD COLUMN live_version INTEGER`,
    // Until now new runs started on the latest version of an activated workflow; drafts were never live.
    `UPDATE workflows SET live_version = current_version WHERE status <> 'draft'`,
    // SQLite adds a NOT NULL column only with a default; every row is hashed in the next step.
    `ALTER TABLE workflow_versions ADD COLUMN definition_hash TEXT NOT NULL DEFAULT ''`,
    hashSavedDefinitions,
  ],
  // 3 (ADR 0034): the provider's code apart from the closed reason, the closed set of
  // `unknown` reasons, and the first attempt's time for the `unavailable` rule.
  [
    `ALTER TABLE messages ADD COLUMN provider_reason TEXT`,
    `ALTER TABLE messages ADD COLUMN first_attempted_at INTEGER`,
    `ALTER TABLE messages ADD COLUMN unavailable_attempt_count INTEGER NOT NULL DEFAULT 0`,
    // The earliest attempt time on record is the latest one; earlier attempts left no time.
    `UPDATE messages SET first_attempted_at = attempted_at`,
    `UPDATE messages SET provider_reason = reason, reason = 'provider'
      WHERE state = 'unknown' AND reason NOT IN ('lease_expired', 'adapter_error', 'provider')`,
  ],
  // 4: send approvals, one link per approver, and the daily count of minted links (ADR 0033).
  [
    `CREATE TABLE send_approvals (
      project_id TEXT NOT NULL, id TEXT NOT NULL, workflow_id TEXT NOT NULL, version INTEGER NOT NULL,
      definition_hash TEXT NOT NULL, reentry_policy TEXT NOT NULL, status TEXT NOT NULL,
      requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      decided_link_id TEXT, decided_by TEXT, decided_at INTEGER,
      PRIMARY KEY (project_id, id))`,
    `CREATE INDEX send_approvals_pending ON send_approvals (project_id, workflow_id, version, requested_at)
      WHERE status = 'pending'`,
    `CREATE TABLE send_approval_links (
      project_id TEXT NOT NULL, id TEXT NOT NULL, approval_id TEXT NOT NULL, approver_id TEXT NOT NULL,
      secret_hash TEXT NOT NULL, mailed_at INTEGER,
      PRIMARY KEY (project_id, id),
      UNIQUE (project_id, approval_id, approver_id))`,
    `CREATE TABLE send_approval_link_counts (
      project_id TEXT NOT NULL, day INTEGER NOT NULL, links INTEGER NOT NULL,
      PRIMARY KEY (project_id, day))`,
  ],
  // 5 (ADR 0034): the replica of the workspace's provider tenant and verified sending domains.
  // A store migrated from 4 has none, so it sends nothing until the replica is written.
  [
    `CREATE TABLE sender_replica (
      project_id TEXT NOT NULL, provider_tenant TEXT, PRIMARY KEY (project_id))`,
    `CREATE TABLE verified_sending_domains (
      project_id TEXT NOT NULL, domain TEXT NOT NULL, PRIMARY KEY (project_id, domain))`,
  ],
  // 6 (ADR 0035): replicas carry the control plane's version, so an older write cannot replace a
  // newer one. A row written before versions gets -1 and gives way to any control-plane write.
  [`ALTER TABLE sender_replica ADD COLUMN version INTEGER NOT NULL DEFAULT -1`],
  // 7 (ADR 0036): the hash of the one-click unsubscribe token of a message's latest attempt.
  [`ALTER TABLE messages ADD COLUMN unsubscribe_token_hash TEXT`],
  // 8 (ADR 0037): the provider Region of the replica's tenant. A row from before has none, so it
  // sends through the provider's default Region, as it did, until the resync replaces it.
  [`ALTER TABLE sender_replica ADD COLUMN provider_region TEXT`],
  // 9 (ADR 0038): alert occurrences in the outbox beside delivery jobs, drained apart from them,
  // and the email provider of a message's latest attempt, for its alerts' incident key.
  [
    `ALTER TABLE outbox ADD COLUMN kind TEXT NOT NULL DEFAULT 'deliver'`,
    `ALTER TABLE messages ADD COLUMN provider TEXT`,
  ],
  // 10 (ADR 0050): send confirmation tokens, and an index that covers the preview's count of
  // customers with the trigger event. Building it reads every event row of the project once, in
  // the migration's transaction: one pass over the hot window, before the store serves commands.
  [
    `CREATE TABLE send_confirmations (
      project_id TEXT NOT NULL, token_hash TEXT NOT NULL, request_hash TEXT NOT NULL,
      binding_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      used_at INTEGER, result_reference TEXT,
      PRIMARY KEY (project_id, token_hash))`,
    `CREATE INDEX send_confirmations_created ON send_confirmations (project_id, created_at)`,
    `CREATE INDEX send_confirmations_expires ON send_confirmations (project_id, expires_at)`,
    `CREATE INDEX events_name ON events (project_id, name, received_at, customer_id)`,
  ],
  // 11: the order of `workflows.list`, so a limited list reads only the rows it returns.
  [`CREATE INDEX workflows_updated ON workflows (project_id, updated_at, id)`],
  // 12: the orders of `customers.list` and `events.list` (all, or one customer's), so a page
  // reads only the rows it returns. Building them reads every customer and event row of the
  // project once, in the migration's transaction, as migration 10 does.
  [
    `CREATE INDEX customers_created ON customers (project_id, created_at, id)`,
    `CREATE INDEX events_received ON events (project_id, received_at, id)`,
    `CREATE INDEX events_customer ON events (project_id, customer_id, received_at, id)`,
  ],
  // 13 (ADR 0047): a message's workflow and version, copied from its run, and its first-time
  // facts, backfilled from what the store kept: the first `accepted` in its step log, and the
  // first time each kind of provider event was applied. An unsubscribe was not recorded per
  // message before, so that fact starts empty. Three statements backfill, each one pass over
  // runs, the step log, or provider events and one rewrite of the messages it matches, in the
  // migration's transaction; none changes state a send reads. The indexes reports need come with
  // the queries that use them.
  [
    `ALTER TABLE messages ADD COLUMN workflow_id TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE messages ADD COLUMN workflow_version INTEGER NOT NULL DEFAULT 0`,
    `UPDATE messages SET workflow_id = r.workflow_id, workflow_version = r.version
      FROM runs AS r WHERE r.project_id = messages.project_id AND r.id = messages.run_id`,
    `ALTER TABLE messages ADD COLUMN accepted_at INTEGER`,
    `UPDATE messages SET accepted_at = l.at
      FROM (SELECT project_id, message_id, MIN(at) AS at FROM step_logs
        WHERE outcome = 'accepted' AND message_id IS NOT NULL GROUP BY project_id, message_id) AS l
      WHERE l.project_id = messages.project_id AND l.message_id = messages.id`,
    ...Object.values(MIGRATION_13_FACT_COLUMNS).map(
      (column) => `ALTER TABLE messages ADD COLUMN ${column} INTEGER`,
    ),
    `UPDATE messages SET ${Object.values(MIGRATION_13_FACT_COLUMNS)
      .map((column) => `${column} = e.${column}`)
      .join(", ")}
      FROM (SELECT project_id, message_id, ${Object.entries(MIGRATION_13_FACT_COLUMNS)
        .map(
          ([type, column]) => `MIN(CASE WHEN type = '${type}' THEN received_at END) AS ${column}`,
        )
        .join(", ")}
        FROM provider_events GROUP BY project_id, message_id) AS e
      WHERE e.project_id = messages.project_id AND e.message_id = messages.id`,
    `ALTER TABLE messages ADD COLUMN unsubscribed_at INTEGER`,
  ],
  // 14 (ADR 0047): the cohort indexes metrics.get reads, all of a project's messages or one
  // workflow's, in a range of their cohort time; and the index that covers its all-time totals
  // (core's TOTAL_FIGURE_FACTS), so they read the index alone instead of every row with its body.
  [
    `CREATE INDEX messages_cohort ON messages (project_id, ${MESSAGE_COHORT_AT})`,
    `CREATE INDEX messages_workflow_cohort ON messages (project_id, workflow_id, ${MESSAGE_COHORT_AT})`,
    `CREATE INDEX messages_totals ON messages (project_id, state, reason, delivered_at, bounced_at, complained_at)`,
  ],
  // 15 (ADR 0047): metrics.workflow reads one workflow's runs in a range of their start, and each
  // version's earliest run. The step logs of those runs are read through `step_logs_run`, and their
  // messages through the unique (project_id, run_id, step_id). Building each index reads every run
  // of the store once, when the store first opens after the upgrade.
  [
    `CREATE INDEX runs_workflow_started ON runs (project_id, workflow_id, created_at)`,
    `CREATE INDEX runs_workflow_version_started ON runs (project_id, workflow_id, version, created_at)`,
  ],
  // 16 (ADR 0046): the project's own settings. No row means the defaults, so a store migrated from
  // 15 tracks opens and clicks once tracking is wired, as a new project does.
  [
    `CREATE TABLE project_settings (
      project_id TEXT NOT NULL, tracking_opens INTEGER NOT NULL, tracking_clicks INTEGER NOT NULL,
      PRIMARY KEY (project_id))`,
  ],
  // 17 (ADR 0056): the orders of messages.list, newest created first with ties by ID, of all
  // of a project's messages, one customer's, one workflow's, and one workflow step's, so a page
  // reads only the rows it returns, and a filter outside them reads the rows in order. The
  // customer's index replaces migration 1's, which had no ID to break ties and served only the
  // list. Building them reads every message row of the project once, in the migration's
  // transaction, as migration 12 does for customers and events.
  [
    `DROP INDEX messages_customer`,
    `CREATE INDEX messages_created ON messages (project_id, created_at, id)`,
    `CREATE INDEX messages_customer_created ON messages (project_id, customer_id, created_at, id)`,
    `CREATE INDEX messages_workflow_created ON messages (project_id, workflow_id, created_at, id)`,
    `CREATE INDEX messages_step_created ON messages (project_id, workflow_id, step_id, created_at, id)`,
  ],
  // 18 (ADR 0055): whether a message's latest attempt went out with a link rewritten to the
  // tracker. Every message before it was sent untracked, so the default is right for them.
  [`ALTER TABLE messages ADD COLUMN tracked_clicks INTEGER NOT NULL DEFAULT 0`],
  // 19 (ADR 0046, ADR 0047): recorded clicks, applied once per event ID and read by message in
  // time order for the burst rule, and the first-time click facts on the message. No click was
  // recorded before it, so the facts start null.
  [
    `CREATE TABLE engagement_records (
      project_id TEXT NOT NULL, event_id TEXT NOT NULL, message_id TEXT NOT NULL, kind TEXT NOT NULL,
      link_index INTEGER, at INTEGER NOT NULL, class TEXT NOT NULL, reason TEXT,
      classifier_version TEXT NOT NULL, recorded_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, event_id))`,
    `CREATE INDEX engagement_records_message ON engagement_records (project_id, message_id, kind, at)`,
    `ALTER TABLE messages ADD COLUMN first_click_at INTEGER`,
    `ALTER TABLE messages ADD COLUMN first_human_click_at INTEGER`,
  ],
  // 20 (ADR 0057): the project's changes, newest first for changes.list. The record starts empty.
  [
    `CREATE TABLE changes (
      project_id TEXT NOT NULL, id TEXT NOT NULL, created_at INTEGER NOT NULL, kind TEXT NOT NULL,
      workflow_id TEXT, detail TEXT NOT NULL, by_kind TEXT NOT NULL, by_id TEXT NOT NULL,
      by_user_id TEXT,
      PRIMARY KEY (project_id, id))`,
    `CREATE INDEX changes_created ON changes (project_id, created_at, id)`,
  ],
  // 21 (ADR 0058): customers.getByEmail, the newest created customer whose email is the one asked for in
  // normal form. Stored emails are ASCII (the API's email rule), so SQLite's ASCII lower() gives
  // core's normalizeEmail form. Building it reads every customer row of the project once, in the
  // migration's transaction, as migration 12 does.
  [`CREATE INDEX customers_email ON customers (project_id, lower(email), created_at, id)`],
  // 22 (ADR 0046, ADR 0047): whether a message's latest attempt went out with the open pixel, and
  // the first-time open facts. Every message before it was sent without the pixel and never
  // opened, so the defaults are right for them. Opens share engagement_records with clicks.
  [
    `ALTER TABLE messages ADD COLUMN tracked_opens INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE messages ADD COLUMN first_open_at INTEGER`,
    `ALTER TABLE messages ADD COLUMN first_human_open_at INTEGER`,
  ],
  // 23 (ADR 0046, amendment of 2026-11-23): a workflow's own tracking, kept on the workflow and
  // not in its versions, so a change applies at once. Every workflow before it followed its
  // project, which is what 1 means.
  [
    `ALTER TABLE workflows ADD COLUMN tracking_opens INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE workflows ADD COLUMN tracking_clicks INTEGER NOT NULL DEFAULT 1`,
  ],
  // 24 (ADR 0059): the project's webhook endpoints, with their secrets encrypted (ADR 0021), and
  // the idempotency key of the create that made each, unique per project. The table starts empty.
  [
    `CREATE TABLE webhook_endpoints (
      project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
      event_types TEXT NOT NULL, frequency TEXT NOT NULL, enabled INTEGER NOT NULL,
      secret_ciphertext TEXT NOT NULL, secret_last4 TEXT NOT NULL,
      earlier_secrets TEXT NOT NULL,
      last_failure_at INTEGER, last_failure_status INTEGER, last_failure_error TEXT,
      last_failure_given_up INTEGER, last_given_up_at INTEGER,
      idempotency_key TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id))`,
    `CREATE UNIQUE INDEX webhook_endpoints_idempotency ON webhook_endpoints (project_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL`,
  ],
  // 25 (ADR 0061): the orders of runs.list, newest started first with ties by ID: one customer's
  // runs, one workflow's waiting runs (partial, so finished runs never weigh on who is in a
  // workflow now), and one workflow's runs. The last rebuilds migration 15's index under its name
  // with the run ID last, so metrics.workflow and metrics.get, which name it with INDEXED BY, read
  // it with the same prefix, and a build from before this migration still finds it. Building them
  // reads every run of the project once, in the migration's transaction, as migration 15 does.
  [
    `CREATE INDEX runs_customer_started ON runs (project_id, customer_id, created_at, id)`,
    // Literal, not RUN_WAITING: the index stores already built keep this condition.
    `CREATE INDEX runs_workflow_waiting ON runs (project_id, workflow_id, created_at, id) WHERE status = 'waiting'`,
    `DROP INDEX runs_workflow_started`,
    `CREATE INDEX runs_workflow_started ON runs (project_id, workflow_id, created_at, id)`,
  ],
  // 26 (ADR 0059): when the project last sent a webhook test, which may be sent once every 10
  // seconds whatever the endpoint. The table starts empty.
  [`CREATE TABLE webhook_tests (project_id TEXT NOT NULL PRIMARY KEY, last_at INTEGER NOT NULL)`],
  // 27 (ADR 0059): the webhook outbox, apart from `outbox`, so a webhook backlog never slows the
  // drain of delivery jobs after every command. Its rows hold IDs and codes only. The table
  // starts empty.
  [
    `CREATE TABLE webhook_outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, endpoint_id TEXT NOT NULL,
      event TEXT NOT NULL, created_at INTEGER NOT NULL, not_before INTEGER NOT NULL DEFAULT 0)`,
    `CREATE INDEX webhook_outbox_endpoint ON webhook_outbox (project_id, endpoint_id, seq)`,
    // When rows are next due, and which are due, without scanning a backlog at every wake.
    `CREATE INDEX webhook_outbox_due ON webhook_outbox (project_id, not_before, created_at)`,
    `CREATE INDEX webhook_outbox_age ON webhook_outbox (project_id, created_at)`,
  ],
  // 28 (ADR 0059, amendment of 2026-11-25): when a batch last reached each endpoint, written at
  // most once every 5 minutes. An endpoint delivered to before it reads null until its next
  // delivery.
  [`ALTER TABLE webhook_endpoints ADD COLUMN last_delivered_at INTEGER`],
  // 29 (ADR 0044): the user's pause of a workflow, and when a message first waited, so its 72 hours
  // are counted from then. No workflow was paused and no message waited before it, so null is
  // right for every row. The partial index finds the messages one reason holds, by workflow and
  // the first to wait first, for a resume's count and release (MESSAGE_WAITING), without weighing
  // on the writes of every other message. A quarantined message is left to the operator: it is
  // neither counted as held nor released.
  [
    `ALTER TABLE workflows ADD COLUMN paused_at INTEGER`,
    `ALTER TABLE workflows ADD COLUMN paused_by_kind TEXT`,
    `ALTER TABLE workflows ADD COLUMN paused_by_id TEXT`,
    `ALTER TABLE workflows ADD COLUMN paused_by_user_id TEXT`,
    `ALTER TABLE messages ADD COLUMN first_waiting_at INTEGER`,
    // Literal, not MESSAGE_WAITING: the index stores already built keep this condition.
    `CREATE INDEX messages_waiting ON messages (project_id, reason, workflow_id, first_waiting_at, id) WHERE state = 'waiting' AND quarantined_at IS NULL`,
  ],
  // 30 (ADR 0064): the workspace's state in the replica, so a closed workspace's store does no
  // work of its own. Every workspace was open before it.
  [`ALTER TABLE sender_replica ADD COLUMN workspace_state TEXT NOT NULL DEFAULT 'open'`],
  // 31 (ADR 0044): the user's pause of all the project's sending, who set it in the three columns
  // of a principal reference, as a workflow's pause has. No project was paused before it, so the
  // table starts empty. Only the user's pause lives here: the operator's kill switch and the
  // sender-protection holds of ADR 0062 live in the sender replica, not in this row.
  [
    `CREATE TABLE project_sending (
      project_id TEXT NOT NULL PRIMARY KEY, paused_at INTEGER, paused_by_kind TEXT,
      paused_by_id TEXT, paused_by_user_id TEXT)`,
  ],
  // 32 (ADR 0013, ADR 0063): the project's share of its workspace's send budget: the lease request
  // in flight and the budget's last wake, the leases installed, and a reservation per attempt that
  // drew a unit. No send reserved before it, and a root without a budget writes none, so the
  // tables start empty. The checks keep a lease from lending more than its amount, and a
  // reservation in one of its states.
  [
    `CREATE TABLE send_budget (
      project_id TEXT NOT NULL PRIMARY KEY, pending_lease_key TEXT, exhausted_lease_key TEXT,
      plan_limited_release TEXT NOT NULL DEFAULT 'idle'
        CHECK (plan_limited_release IN ('idle', 'pending', 'released')),
      checked_at INTEGER)`,
    `CREATE TABLE send_budget_leases (
      project_id TEXT NOT NULL, grant_id TEXT NOT NULL, amount INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, credit_grant_id TEXT,
      reserved INTEGER NOT NULL DEFAULT 0, consumed INTEGER NOT NULL DEFAULT 0, reported INTEGER,
      CHECK (consumed >= 0 AND consumed <= reserved AND reserved <= amount),
      PRIMARY KEY (project_id, grant_id))`,
    `CREATE INDEX send_budget_leases_expiry ON send_budget_leases (project_id, expires_at, grant_id)`,
    // Only the leases left to report, so a wake's listing does not grow with the store's age.
    `CREATE INDEX send_budget_leases_to_report ON send_budget_leases (project_id, expires_at, grant_id)
      WHERE reported IS NULL OR reserved < reported`,
    `CREATE TABLE send_budget_reservations (
      project_id TEXT NOT NULL, message_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
      grant_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('held', 'consumed', 'released', 'returned')),
      PRIMARY KEY (project_id, message_id, attempt_id))`,
  ],
  // Stable creation-order pages for workflows.list, scoped by project.
  [`CREATE INDEX workflows_created ON workflows (project_id, created_at, id)`],
  [
    `CREATE TABLE audiences (project_id TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,condition TEXT NOT NULL,created_at INTEGER NOT NULL,fingerprint TEXT NOT NULL, PRIMARY KEY(project_id,id), UNIQUE(project_id,name))`,
    `CREATE INDEX audiences_created ON audiences(project_id,created_at,id)`,
    `CREATE TABLE audience_customers (project_id TEXT NOT NULL,customer_id TEXT NOT NULL,customer_key TEXT NOT NULL DEFAULT ('cus_' || lower(hex(randomblob(16)))), PRIMARY KEY(project_id,customer_id),UNIQUE(project_id,customer_key),FOREIGN KEY(project_id,customer_id) REFERENCES customers(project_id,id) ON DELETE CASCADE)`,
    `INSERT INTO audience_customers(project_id,customer_id) SELECT project_id,id FROM customers`,
    `CREATE TRIGGER audience_customer_insert AFTER INSERT ON customers BEGIN INSERT INTO audience_customers(project_id,customer_id) VALUES(NEW.project_id,NEW.id); END`,
    `CREATE TABLE audience_event_names (project_id TEXT NOT NULL,name TEXT NOT NULL,since INTEGER NOT NULL,PRIMARY KEY(project_id,name))`,
    `CREATE TABLE customer_event_stats (project_id TEXT NOT NULL,customer_id TEXT NOT NULL,name TEXT NOT NULL,last_at INTEGER NOT NULL,PRIMARY KEY(project_id,customer_id,name),FOREIGN KEY(project_id,customer_id) REFERENCES customers(project_id,id) ON DELETE CASCADE)`,
    `CREATE TRIGGER audience_event_insert AFTER INSERT ON events WHEN EXISTS (SELECT 1 FROM audience_event_names WHERE project_id=NEW.project_id AND name=NEW.name) BEGIN INSERT INTO customer_event_stats(project_id,customer_id,name,last_at) VALUES(NEW.project_id,NEW.customer_id,NEW.name,NEW.received_at) ON CONFLICT(project_id,customer_id,name) DO UPDATE SET last_at=max(last_at,excluded.last_at); END`,
  ],
  [
    `CREATE TABLE schedule_occurrences (
      project_id TEXT NOT NULL, id TEXT NOT NULL, workflow_id TEXT NOT NULL,
      version INTEGER NOT NULL, activation_epoch INTEGER NOT NULL, fire_at INTEGER NOT NULL,
      due_at INTEGER, status TEXT NOT NULL, cursor TEXT, remaining TEXT NOT NULL,
      selected INTEGER NOT NULL, wake_failures INTEGER NOT NULL, PRIMARY KEY (project_id, id))`,
    `CREATE INDEX runs_activation_page ON runs (project_id, workflow_id, activation_epoch, created_at, id)`,
    `CREATE INDEX messages_run_state ON messages (project_id, run_id, state)`,
    `CREATE INDEX schedule_occurrences_due ON schedule_occurrences (project_id, due_at, id) WHERE due_at IS NOT NULL`,
    `CREATE INDEX schedule_occurrences_failures ON schedule_occurrences (project_id, status, fire_at, id)`,
    `CREATE INDEX schedule_occurrences_pending ON schedule_occurrences (project_id, workflow_id) WHERE due_at IS NOT NULL`,
  ],
  [
    `ALTER TABLE schedule_occurrences ADD COLUMN cleanup_only INTEGER NOT NULL DEFAULT 0`,
    `CREATE TABLE schedule_recipient_chunks (
      project_id TEXT NOT NULL, occurrence_id TEXT NOT NULL, position INTEGER NOT NULL,
      recipients TEXT NOT NULL, PRIMARY KEY (project_id, occurrence_id, position),
      FOREIGN KEY (project_id, occurrence_id) REFERENCES schedule_occurrences(project_id, id) ON DELETE CASCADE)`,
  ],
  // 37 (ADR 0079, decision 11): a write sequence on each wake, so a wake settles only the wakes it
  // found due and one registered meanwhile survives. Wakes written before get 0, below every new one.
  [
    `ALTER TABLE wakeups ADD COLUMN seq INTEGER NOT NULL DEFAULT 0`,
    `CREATE TABLE wakeup_sequence (project_id TEXT NOT NULL PRIMARY KEY, seq INTEGER NOT NULL)`,
  ],
];
