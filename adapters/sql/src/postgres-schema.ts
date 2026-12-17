// SPDX-License-Identifier: AGPL-3.0-only

// The project store's schema on Postgres (ADR 0079, decisions 5 to 9): the `project` schema,
// shared by every project, beside the SQLite migrations it mirrors. Version 1 is the baseline,
// the SQLite store at its version 37; every later store migration brings its Postgres migration
// in the same pull request, and the schema-parity test (adapters/postgres) holds the two equal.
//
// - Column types mirror SQLite's storage (decision 6): TEXT, BIGINT for integers and times,
//   SMALLINT for 0 or 1, and JSON as TEXT.
// - `project_id` leads every primary key and index. The four `seq`-keyed tables take `seq` from
//   one identity column, with the primary key `(project_id, seq)` (decision 5).
// - Every table has row-level security, forced, and one policy for all commands whose USING and
//   WITH CHECK both hold rows to the project the transaction names (decision 7).

const tables = [
  `CREATE TABLE project.customers (
    project_id TEXT NOT NULL, id TEXT NOT NULL, email TEXT, attributes TEXT NOT NULL,
    unsubscribed_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
    PRIMARY KEY (project_id, id))`,
  `CREATE INDEX customers_created ON project.customers (project_id, created_at, id)`,
  `CREATE INDEX customers_email ON project.customers (project_id, lower(email), created_at, id)`,

  `CREATE TABLE project.events (
    project_id TEXT NOT NULL, id TEXT NOT NULL, customer_id TEXT NOT NULL, name TEXT NOT NULL,
    properties TEXT NOT NULL, idempotency_key TEXT, received_at BIGINT NOT NULL,
    PRIMARY KEY (project_id, id))`,
  `CREATE INDEX events_name ON project.events (project_id, name, received_at, customer_id)`,
  `CREATE INDEX events_received ON project.events (project_id, received_at, id)`,
  `CREATE INDEX events_customer ON project.events (project_id, customer_id, received_at, id)`,

  `CREATE TABLE project.workflows (
    project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
    current_version BIGINT NOT NULL, activation_epoch BIGINT NOT NULL, reentry_policy TEXT NOT NULL,
    created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, live_version BIGINT,
    tracking_opens SMALLINT NOT NULL DEFAULT 1, tracking_clicks SMALLINT NOT NULL DEFAULT 1,
    paused_at BIGINT, paused_by_kind TEXT, paused_by_id TEXT, paused_by_user_id TEXT,
    PRIMARY KEY (project_id, id))`,
  `CREATE INDEX workflows_updated ON project.workflows (project_id, updated_at, id)`,
  `CREATE INDEX workflows_created ON project.workflows (project_id, created_at, id)`,

  `CREATE TABLE project.workflow_versions (
    project_id TEXT NOT NULL, workflow_id TEXT NOT NULL, version BIGINT NOT NULL,
    definition TEXT NOT NULL, created_at BIGINT NOT NULL, definition_hash TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (project_id, workflow_id, version))`,

  `CREATE TABLE project.workflow_entries (
    project_id TEXT NOT NULL, run_id TEXT NOT NULL, workflow_id TEXT NOT NULL,
    customer_id TEXT NOT NULL, active SMALLINT NOT NULL, policy TEXT NOT NULL,
    PRIMARY KEY (project_id, run_id))`,
  `CREATE UNIQUE INDEX workflow_entries_one_active ON project.workflow_entries (project_id, workflow_id, customer_id)
    WHERE active = 1 AND policy <> 'always'`,

  `CREATE TABLE project.runs (
    project_id TEXT NOT NULL, id TEXT NOT NULL, workflow_id TEXT NOT NULL, version BIGINT NOT NULL,
    activation_epoch BIGINT NOT NULL, customer_id TEXT NOT NULL, event_id TEXT NOT NULL,
    status TEXT NOT NULL, reason TEXT, current_step_id TEXT, wake_at BIGINT,
    wake_failures BIGINT NOT NULL, quarantined_at BIGINT,
    created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
    PRIMARY KEY (project_id, id))`,
  `CREATE INDEX runs_due ON project.runs (project_id, wake_at) WHERE status = 'waiting' AND quarantined_at IS NULL`,
  `CREATE INDEX runs_workflow_version_started ON project.runs (project_id, workflow_id, version, created_at)`,
  `CREATE INDEX runs_customer_started ON project.runs (project_id, customer_id, created_at, id)`,
  `CREATE INDEX runs_workflow_waiting ON project.runs (project_id, workflow_id, created_at, id) WHERE status = 'waiting'`,
  `CREATE INDEX runs_workflow_started ON project.runs (project_id, workflow_id, created_at, id)`,
  `CREATE INDEX runs_activation_page ON project.runs (project_id, workflow_id, activation_epoch, created_at, id)`,

  `CREATE TABLE project.step_logs (
    seq BIGINT GENERATED ALWAYS AS IDENTITY, project_id TEXT NOT NULL, run_id TEXT NOT NULL,
    step_id TEXT NOT NULL, outcome TEXT NOT NULL, message_id TEXT, at BIGINT NOT NULL,
    PRIMARY KEY (project_id, seq))`,
  `CREATE INDEX step_logs_run ON project.step_logs (project_id, run_id, seq)`,

  `CREATE TABLE project.messages (
    project_id TEXT NOT NULL, id TEXT NOT NULL, run_id TEXT NOT NULL, step_id TEXT NOT NULL,
    customer_id TEXT NOT NULL, to_address TEXT, from_address TEXT NOT NULL, subject TEXT NOT NULL,
    body TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, attempt_id TEXT,
    attempt_count BIGINT NOT NULL, attempted_at BIGINT, deadline_at BIGINT, not_before BIGINT,
    provider_message_id TEXT, delivery_status TEXT, wake_failures BIGINT NOT NULL,
    quarantined_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
    provider_reason TEXT, first_attempted_at BIGINT,
    unavailable_attempt_count BIGINT NOT NULL DEFAULT 0, unsubscribe_token_hash TEXT, provider TEXT,
    workflow_id TEXT NOT NULL DEFAULT '', workflow_version BIGINT NOT NULL DEFAULT 0,
    accepted_at BIGINT, sent_at BIGINT, delivered_at BIGINT, delayed_at BIGINT,
    soft_bounced_at BIGINT, bounced_at BIGINT, complained_at BIGINT, rejected_at BIGINT,
    unsubscribed_at BIGINT, tracked_clicks SMALLINT NOT NULL DEFAULT 0,
    first_click_at BIGINT, first_human_click_at BIGINT, tracked_opens SMALLINT NOT NULL DEFAULT 0,
    first_open_at BIGINT, first_human_open_at BIGINT, first_waiting_at BIGINT,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, run_id, step_id))`,
  `CREATE INDEX messages_due ON project.messages (project_id, deadline_at) WHERE deadline_at IS NOT NULL AND quarantined_at IS NULL`,
  `CREATE INDEX messages_cohort ON project.messages (project_id, COALESCE(first_attempted_at, created_at))`,
  `CREATE INDEX messages_workflow_cohort ON project.messages (project_id, workflow_id, COALESCE(first_attempted_at, created_at))`,
  `CREATE INDEX messages_totals ON project.messages (project_id, state, reason, delivered_at, bounced_at, complained_at)`,
  `CREATE INDEX messages_created ON project.messages (project_id, created_at, id)`,
  `CREATE INDEX messages_customer_created ON project.messages (project_id, customer_id, created_at, id)`,
  `CREATE INDEX messages_workflow_created ON project.messages (project_id, workflow_id, created_at, id)`,
  `CREATE INDEX messages_step_created ON project.messages (project_id, workflow_id, step_id, created_at, id)`,
  `CREATE INDEX messages_waiting ON project.messages (project_id, reason, workflow_id, first_waiting_at, id) WHERE state = 'waiting' AND quarantined_at IS NULL`,
  `CREATE INDEX messages_run_state ON project.messages (project_id, run_id, state)`,

  `CREATE TABLE project.provider_events (
    project_id TEXT NOT NULL, provider_event_id TEXT NOT NULL, message_id TEXT NOT NULL,
    type TEXT NOT NULL, received_at BIGINT NOT NULL,
    PRIMARY KEY (project_id, provider_event_id))`,

  `CREATE TABLE project.usage_ledger (
    seq BIGINT GENERATED ALWAYS AS IDENTITY, project_id TEXT NOT NULL, message_id TEXT NOT NULL,
    kind TEXT NOT NULL, at BIGINT NOT NULL,
    PRIMARY KEY (project_id, seq),
    UNIQUE (project_id, message_id, kind))`,

  `CREATE TABLE project.suppressions (
    project_id TEXT NOT NULL, address TEXT NOT NULL, reason TEXT NOT NULL, at BIGINT NOT NULL,
    PRIMARY KEY (project_id, address))`,

  `CREATE TABLE project.outbox (
    seq BIGINT GENERATED ALWAYS AS IDENTITY, project_id TEXT NOT NULL, job TEXT NOT NULL,
    created_at BIGINT NOT NULL, kind TEXT NOT NULL DEFAULT 'deliver',
    PRIMARY KEY (project_id, seq))`,

  `CREATE TABLE project.wakeups (
    project_id TEXT NOT NULL, at BIGINT NOT NULL, seq BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, at))`,
  `CREATE TABLE project.wakeup_sequence (
    project_id TEXT NOT NULL, seq BIGINT NOT NULL, PRIMARY KEY (project_id))`,

  `CREATE TABLE project.send_approvals (
    project_id TEXT NOT NULL, id TEXT NOT NULL, workflow_id TEXT NOT NULL, version BIGINT NOT NULL,
    definition_hash TEXT NOT NULL, reentry_policy TEXT NOT NULL, status TEXT NOT NULL,
    requested_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
    decided_link_id TEXT, decided_by TEXT, decided_at BIGINT,
    PRIMARY KEY (project_id, id))`,
  `CREATE INDEX send_approvals_pending ON project.send_approvals (project_id, workflow_id, version, requested_at)
    WHERE status = 'pending'`,
  `CREATE TABLE project.send_approval_links (
    project_id TEXT NOT NULL, id TEXT NOT NULL, approval_id TEXT NOT NULL, approver_id TEXT NOT NULL,
    secret_hash TEXT NOT NULL, mailed_at BIGINT,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, approval_id, approver_id))`,
  `CREATE TABLE project.send_approval_link_counts (
    project_id TEXT NOT NULL, day BIGINT NOT NULL, links BIGINT NOT NULL,
    PRIMARY KEY (project_id, day))`,

  `CREATE TABLE project.sender_replica (
    project_id TEXT NOT NULL, provider_tenant TEXT, version BIGINT NOT NULL DEFAULT -1,
    provider_region TEXT, workspace_state TEXT NOT NULL DEFAULT 'open',
    PRIMARY KEY (project_id))`,
  `CREATE TABLE project.verified_sending_domains (
    project_id TEXT NOT NULL, domain TEXT NOT NULL, PRIMARY KEY (project_id, domain))`,

  `CREATE TABLE project.send_confirmations (
    project_id TEXT NOT NULL, token_hash TEXT NOT NULL, request_hash TEXT NOT NULL,
    binding_hash TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
    used_at BIGINT, result_reference TEXT,
    PRIMARY KEY (project_id, token_hash))`,
  `CREATE INDEX send_confirmations_created ON project.send_confirmations (project_id, created_at)`,
  `CREATE INDEX send_confirmations_expires ON project.send_confirmations (project_id, expires_at)`,

  `CREATE TABLE project.project_settings (
    project_id TEXT NOT NULL, tracking_opens SMALLINT NOT NULL, tracking_clicks SMALLINT NOT NULL,
    PRIMARY KEY (project_id))`,

  `CREATE TABLE project.engagement_records (
    project_id TEXT NOT NULL, event_id TEXT NOT NULL, message_id TEXT NOT NULL, kind TEXT NOT NULL,
    link_index BIGINT, at BIGINT NOT NULL, class TEXT NOT NULL, reason TEXT,
    classifier_version TEXT NOT NULL, recorded_at BIGINT NOT NULL,
    PRIMARY KEY (project_id, event_id))`,
  `CREATE INDEX engagement_records_message ON project.engagement_records (project_id, message_id, kind, at)`,

  `CREATE TABLE project.changes (
    project_id TEXT NOT NULL, id TEXT NOT NULL, created_at BIGINT NOT NULL, kind TEXT NOT NULL,
    workflow_id TEXT, detail TEXT NOT NULL, by_kind TEXT NOT NULL, by_id TEXT NOT NULL,
    by_user_id TEXT,
    PRIMARY KEY (project_id, id))`,
  `CREATE INDEX changes_created ON project.changes (project_id, created_at, id)`,

  `CREATE TABLE project.webhook_endpoints (
    project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
    event_types TEXT NOT NULL, frequency TEXT NOT NULL, enabled SMALLINT NOT NULL,
    secret_ciphertext TEXT NOT NULL, secret_last4 TEXT NOT NULL,
    earlier_secrets TEXT NOT NULL,
    last_failure_at BIGINT, last_failure_status BIGINT, last_failure_error TEXT,
    last_failure_given_up SMALLINT, last_given_up_at BIGINT,
    idempotency_key TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
    last_delivered_at BIGINT,
    PRIMARY KEY (project_id, id))`,
  `CREATE UNIQUE INDEX webhook_endpoints_idempotency ON project.webhook_endpoints (project_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL`,
  `CREATE TABLE project.webhook_tests (
    project_id TEXT NOT NULL, last_at BIGINT NOT NULL, PRIMARY KEY (project_id))`,
  `CREATE TABLE project.webhook_outbox (
    seq BIGINT GENERATED ALWAYS AS IDENTITY, project_id TEXT NOT NULL, endpoint_id TEXT NOT NULL,
    event TEXT NOT NULL, created_at BIGINT NOT NULL, not_before BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, seq))`,
  `CREATE INDEX webhook_outbox_endpoint ON project.webhook_outbox (project_id, endpoint_id, seq)`,
  `CREATE INDEX webhook_outbox_due ON project.webhook_outbox (project_id, not_before, created_at)`,
  `CREATE INDEX webhook_outbox_age ON project.webhook_outbox (project_id, created_at)`,

  `CREATE TABLE project.project_sending (
    project_id TEXT NOT NULL, paused_at BIGINT, paused_by_kind TEXT,
    paused_by_id TEXT, paused_by_user_id TEXT, PRIMARY KEY (project_id))`,

  `CREATE TABLE project.send_budget (
    project_id TEXT NOT NULL, pending_lease_key TEXT, exhausted_lease_key TEXT,
    plan_limited_release TEXT NOT NULL DEFAULT 'idle'
      CHECK (plan_limited_release IN ('idle', 'pending', 'released')),
    checked_at BIGINT, PRIMARY KEY (project_id))`,
  `CREATE TABLE project.send_budget_leases (
    project_id TEXT NOT NULL, grant_id TEXT NOT NULL, amount BIGINT NOT NULL,
    expires_at BIGINT NOT NULL, credit_grant_id TEXT,
    reserved BIGINT NOT NULL DEFAULT 0, consumed BIGINT NOT NULL DEFAULT 0, reported BIGINT,
    CHECK (consumed >= 0 AND consumed <= reserved AND reserved <= amount),
    PRIMARY KEY (project_id, grant_id))`,
  `CREATE INDEX send_budget_leases_expiry ON project.send_budget_leases (project_id, expires_at, grant_id)`,
  `CREATE INDEX send_budget_leases_to_report ON project.send_budget_leases (project_id, expires_at, grant_id)
    WHERE reported IS NULL OR reserved < reported`,
  `CREATE TABLE project.send_budget_reservations (
    project_id TEXT NOT NULL, message_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('held', 'consumed', 'released', 'returned')),
    PRIMARY KEY (project_id, message_id, attempt_id))`,

  `CREATE TABLE project.audiences (
    project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, condition TEXT NOT NULL,
    created_at BIGINT NOT NULL, fingerprint TEXT NOT NULL,
    PRIMARY KEY (project_id, id), UNIQUE (project_id, name))`,
  `CREATE INDEX audiences_created ON project.audiences (project_id, created_at, id)`,
  // 32 random hex digits after `cus_`, as SQLite's randomblob(16) gives, from two version 4
  // UUIDs (the server's strong random source) through SHA-256.
  `CREATE TABLE project.audience_customers (
    project_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    customer_key TEXT NOT NULL DEFAULT ('cus_' || substr(encode(sha256((gen_random_uuid()::text || gen_random_uuid()::text)::bytea), 'hex'), 1, 32)),
    PRIMARY KEY (project_id, customer_id), UNIQUE (project_id, customer_key),
    FOREIGN KEY (project_id, customer_id) REFERENCES project.customers (project_id, id) ON DELETE CASCADE)`,
  `CREATE TABLE project.audience_event_names (
    project_id TEXT NOT NULL, name TEXT NOT NULL, since BIGINT NOT NULL,
    PRIMARY KEY (project_id, name))`,
  `CREATE TABLE project.customer_event_stats (
    project_id TEXT NOT NULL, customer_id TEXT NOT NULL, name TEXT NOT NULL, last_at BIGINT NOT NULL,
    PRIMARY KEY (project_id, customer_id, name),
    FOREIGN KEY (project_id, customer_id) REFERENCES project.customers (project_id, id) ON DELETE CASCADE)`,

  `CREATE TABLE project.schedule_occurrences (
    project_id TEXT NOT NULL, id TEXT NOT NULL, workflow_id TEXT NOT NULL,
    version BIGINT NOT NULL, activation_epoch BIGINT NOT NULL, fire_at BIGINT NOT NULL,
    due_at BIGINT, status TEXT NOT NULL, cursor TEXT, remaining TEXT NOT NULL,
    selected BIGINT NOT NULL, wake_failures BIGINT NOT NULL,
    cleanup_only SMALLINT NOT NULL DEFAULT 0, PRIMARY KEY (project_id, id))`,
  `CREATE INDEX schedule_occurrences_due ON project.schedule_occurrences (project_id, due_at, id) WHERE due_at IS NOT NULL`,
  `CREATE INDEX schedule_occurrences_failures ON project.schedule_occurrences (project_id, status, fire_at, id)`,
  `CREATE INDEX schedule_occurrences_pending ON project.schedule_occurrences (project_id, workflow_id) WHERE due_at IS NOT NULL`,
  `CREATE TABLE project.schedule_recipient_chunks (
    project_id TEXT NOT NULL, occurrence_id TEXT NOT NULL, position BIGINT NOT NULL,
    recipients TEXT NOT NULL, PRIMARY KEY (project_id, occurrence_id, position),
    FOREIGN KEY (project_id, occurrence_id) REFERENCES project.schedule_occurrences (project_id, id) ON DELETE CASCADE)`,
];

// SQLite's two triggers (store migration 33). A Postgres trigger's WHEN cannot hold a subquery,
// so the event trigger's condition moves into its function. The functions run as the role that
// writes the row, so row-level security holds their writes to that row's project; an empty
// search path keeps them to the tables they name.
const triggers = [
  `CREATE FUNCTION project.audience_customer_insert() RETURNS trigger
    LANGUAGE plpgsql SET search_path = '' AS $$
    BEGIN
      INSERT INTO project.audience_customers (project_id, customer_id) VALUES (NEW.project_id, NEW.id);
      RETURN NULL;
    END $$`,
  `CREATE TRIGGER audience_customer_insert AFTER INSERT ON project.customers
    FOR EACH ROW EXECUTE FUNCTION project.audience_customer_insert()`,
  `CREATE FUNCTION project.audience_event_insert() RETURNS trigger
    LANGUAGE plpgsql SET search_path = '' AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM project.audience_event_names
                 WHERE project_id = NEW.project_id AND name = NEW.name) THEN
        INSERT INTO project.customer_event_stats AS s (project_id, customer_id, name, last_at)
          VALUES (NEW.project_id, NEW.customer_id, NEW.name, NEW.received_at)
          ON CONFLICT (project_id, customer_id, name)
          DO UPDATE SET last_at = GREATEST(s.last_at, excluded.last_at);
      END IF;
      RETURN NULL;
    END $$`,
  `CREATE TRIGGER audience_event_insert AFTER INSERT ON project.events
    FOR EACH ROW EXECUTE FUNCTION project.audience_event_insert()`,
];

/** Row-level security on each table `statements` create (decision 7). */
function isolated(statements: readonly string[]): string[] {
  const scope = "project_id = current_setting('app.project_id', true)";
  return statements.flatMap((statement) => {
    const table = /^CREATE TABLE (project\.\w+)/.exec(statement)?.[1];
    if (!table) return [];
    return [
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
      `CREATE POLICY project_scope ON ${table} FOR ALL USING (${scope}) WITH CHECK (${scope})`,
    ];
  });
}

/**
 * The `project` schema's migrations: version `n` is `postgresProjectMigrations[n - 1]`, applied
 * in one transaction by adapters/postgres's runner as the owner role.
 */
export const postgresProjectMigrations: readonly (readonly string[])[] = [
  ["CREATE SCHEMA project", ...tables, ...triggers, ...isolated(tables)],
];
