// SPDX-License-Identifier: AGPL-3.0-only

// The control plane's schema on Postgres (ADR 0079, decisions 5, 6, and 9): the `control` schema.
// Version 1 is the baseline, D1's control schema at its migration 0035, without the tables and
// columns only cloud mode uses, which the schema-parity test lists as its reviewed exclusion.
// Every later D1 control migration brings its Postgres migration in the same pull request, and
// the parity test holds the two equal.
//
// - Column types mirror D1's storage (decision 6): TEXT, BIGINT for integers and millisecond
//   times, SMALLINT for 0 or 1, and JSON as TEXT.
// - Better Auth's tables (`users`, `sessions`, `accounts`, `verifications`, and the `oauth_*`
//   tables) are as Better Auth's getMigrations generates them for `postgres` from
//   adapters/auth-better-auth's configuration with MCP OAuth on (better-auth 1.7.25): `boolean`,
//   `timestamptz`, `jsonb`, and `integer`, because Better Auth reads and writes them.
// - Foreign keys and CHECK constraints are copied from D1 by hand; the parity test does not
//   compare them.
// - No row-level security: the control plane is read across projects by design (decision 7).

const betterAuth = [
  `CREATE TABLE control.users (
    id TEXT NOT NULL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    email_verified BOOLEAN NOT NULL, image TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL)`,

  `CREATE TABLE control.sessions (
    id TEXT NOT NULL PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL, token TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
    ip_address TEXT, user_agent TEXT,
    user_id TEXT NOT NULL REFERENCES control.users (id) ON DELETE CASCADE, sign_in_method TEXT)`,
  `CREATE INDEX sessions_user_id_idx ON control.sessions (user_id)`,

  `CREATE TABLE control.accounts (
    id TEXT NOT NULL PRIMARY KEY, account_id TEXT NOT NULL, provider_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES control.users (id) ON DELETE CASCADE,
    access_token TEXT, refresh_token TEXT, id_token TEXT,
    access_token_expires_at TIMESTAMPTZ, refresh_token_expires_at TIMESTAMPTZ, scope TEXT,
    password TEXT, created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL)`,
  `CREATE INDEX accounts_user_id_idx ON control.accounts (user_id)`,

  `CREATE TABLE control.verifications (
    id TEXT NOT NULL PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL)`,
  `CREATE INDEX verifications_identifier_idx ON control.verifications (identifier)`,

  `CREATE TABLE control.oauth_clients (
    id TEXT NOT NULL PRIMARY KEY, client_id TEXT NOT NULL UNIQUE, client_secret TEXT,
    client_discovery_id TEXT, disabled BOOLEAN, skip_consent BOOLEAN, enable_end_session BOOLEAN,
    subject_type TEXT, scopes JSONB, client_credentials_scopes JSONB,
    user_id TEXT REFERENCES control.users (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ, name TEXT, uri TEXT, icon TEXT,
    contacts JSONB, tos TEXT, policy TEXT, software_id TEXT, software_version TEXT,
    software_statement TEXT, redirect_uris JSONB NOT NULL, post_logout_redirect_uris JSONB,
    backchannel_logout_uri TEXT, backchannel_logout_session_required BOOLEAN,
    token_endpoint_auth_method TEXT, application_type TEXT, jwks TEXT, jwks_uri TEXT,
    grant_types JSONB, response_types JSONB, require_pkce BOOLEAN,
    dpop_bound_access_tokens BOOLEAN, reference_id TEXT, metadata JSONB)`,
  `CREATE INDEX oauth_clients_user_id_idx ON control.oauth_clients (user_id)`,

  `CREATE TABLE control.oauth_resources (
    id TEXT NOT NULL PRIMARY KEY, identifier TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    access_token_ttl INTEGER, refresh_token_ttl INTEGER, signing_algorithm TEXT,
    signing_key_id TEXT, allowed_scopes JSONB, custom_claims JSONB,
    dpop_bound_access_tokens_required BOOLEAN, disabled BOOLEAN,
    created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ, policy_version INTEGER, metadata JSONB)`,

  `CREATE TABLE control.oauth_client_resources (
    id TEXT NOT NULL PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES control.oauth_clients (client_id) ON DELETE CASCADE,
    resource_id TEXT NOT NULL REFERENCES control.oauth_resources (identifier) ON DELETE CASCADE,
    metadata JSONB, created_at TIMESTAMPTZ)`,
  `CREATE INDEX oauth_client_resources_client_id_idx ON control.oauth_client_resources (client_id)`,
  `CREATE INDEX oauth_client_resources_resource_id_idx ON control.oauth_client_resources (resource_id)`,
  `CREATE UNIQUE INDEX oauth_client_resources_client_id_resource_id_uidx
    ON control.oauth_client_resources (client_id, resource_id)`,

  `CREATE TABLE control.oauth_refresh_tokens (
    id TEXT NOT NULL PRIMARY KEY, token TEXT NOT NULL UNIQUE,
    client_id TEXT NOT NULL REFERENCES control.oauth_clients (client_id) ON DELETE CASCADE,
    session_id TEXT REFERENCES control.sessions (id) ON DELETE SET NULL,
    user_id TEXT NOT NULL REFERENCES control.users (id) ON DELETE CASCADE,
    reference_id TEXT, authorization_code_id TEXT, resources JSONB,
    requested_user_info_claims JSONB, expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL, revoked TIMESTAMPTZ, rotated_at TIMESTAMPTZ,
    rotation_replay_response TEXT, rotation_replay_expires_at TIMESTAMPTZ, auth_time TIMESTAMPTZ,
    confirmation JSONB, scopes JSONB NOT NULL)`,
  `CREATE INDEX oauth_refresh_tokens_client_id_idx ON control.oauth_refresh_tokens (client_id)`,
  `CREATE INDEX oauth_refresh_tokens_session_id_idx ON control.oauth_refresh_tokens (session_id)`,
  `CREATE INDEX oauth_refresh_tokens_user_id_idx ON control.oauth_refresh_tokens (user_id)`,
  `CREATE INDEX oauth_refresh_tokens_reference_id_idx ON control.oauth_refresh_tokens (reference_id)`,
  `CREATE INDEX oauth_refresh_tokens_authorization_code_id_idx
    ON control.oauth_refresh_tokens (authorization_code_id)`,

  `CREATE TABLE control.oauth_access_tokens (
    id TEXT NOT NULL PRIMARY KEY, token TEXT NOT NULL UNIQUE,
    client_id TEXT NOT NULL REFERENCES control.oauth_clients (client_id) ON DELETE CASCADE,
    session_id TEXT REFERENCES control.sessions (id) ON DELETE SET NULL,
    user_id TEXT REFERENCES control.users (id) ON DELETE CASCADE,
    reference_id TEXT, authorization_code_id TEXT, resources JSONB,
    requested_user_info_claims JSONB,
    refresh_id TEXT REFERENCES control.oauth_refresh_tokens (id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL, revoked TIMESTAMPTZ,
    confirmation JSONB, scopes JSONB NOT NULL)`,
  `CREATE INDEX oauth_access_tokens_client_id_idx ON control.oauth_access_tokens (client_id)`,
  `CREATE INDEX oauth_access_tokens_session_id_idx ON control.oauth_access_tokens (session_id)`,
  `CREATE INDEX oauth_access_tokens_user_id_idx ON control.oauth_access_tokens (user_id)`,
  `CREATE INDEX oauth_access_tokens_reference_id_idx ON control.oauth_access_tokens (reference_id)`,
  `CREATE INDEX oauth_access_tokens_authorization_code_id_idx
    ON control.oauth_access_tokens (authorization_code_id)`,
  `CREATE INDEX oauth_access_tokens_refresh_id_idx ON control.oauth_access_tokens (refresh_id)`,

  `CREATE TABLE control.oauth_consents (
    id TEXT NOT NULL PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES control.oauth_clients (client_id) ON DELETE CASCADE,
    user_id TEXT REFERENCES control.users (id) ON DELETE CASCADE,
    reference_id TEXT, resources JSONB, requested_user_info_claims JSONB, scopes JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL)`,
  `CREATE INDEX oauth_consents_client_id_idx ON control.oauth_consents (client_id)`,
  `CREATE INDEX oauth_consents_user_id_idx ON control.oauth_consents (user_id)`,

  `CREATE TABLE control.oauth_client_assertions (
    id TEXT NOT NULL PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL)`,
];

// `'sdm_'` and 32 hex digits, as IdGenerator makes them: SQLite's `randomblob(16)` in hex.
const SENDING_DOMAIN_ID =
  "'sdm_' || substr(encode(sha256((gen_random_uuid()::text || gen_random_uuid()::text)::bytea), 'hex'), 1, 32)";
// SQLite's `unixepoch() * 1000`: the statement's time, whole seconds, in milliseconds.
const NOW_MS = "floor(extract(epoch FROM statement_timestamp()))::bigint * 1000";

const controlPlane = [
  `CREATE TABLE control.auth_rate_limits (
    key_hash TEXT NOT NULL PRIMARY KEY, window_start BIGINT NOT NULL, count BIGINT NOT NULL,
    expires_at BIGINT NOT NULL)`,
  `CREATE INDEX auth_rate_limits_expires_at ON control.auth_rate_limits (expires_at)`,

  `CREATE TABLE control.workspaces (
    id TEXT NOT NULL PRIMARY KEY, created_at BIGINT NOT NULL, provider_tenant TEXT,
    sender_version BIGINT NOT NULL DEFAULT 0, provider_region TEXT, name TEXT NOT NULL DEFAULT '',
    created_by TEXT REFERENCES control.users (id), create_idempotency_key TEXT,
    send_approval_required SMALLINT NOT NULL DEFAULT 0, closed_at BIGINT, purge_started_at BIGINT,
    closure_mailed_at BIGINT, replicated_sender_version BIGINT NOT NULL DEFAULT 0,
    sending_domain_adds_day BIGINT,
    sending_domain_adds BIGINT NOT NULL DEFAULT 0 CHECK (sending_domain_adds >= 0))`,
  `CREATE UNIQUE INDEX workspaces_creator_idempotency_key
    ON control.workspaces (created_by, create_idempotency_key)`,

  `CREATE TABLE control.organizations (
    id TEXT NOT NULL PRIMARY KEY, created_at BIGINT NOT NULL, name TEXT NOT NULL DEFAULT '')`,

  `CREATE TABLE control.organization_admins (
    organization_id TEXT NOT NULL REFERENCES control.organizations (id),
    user_id TEXT NOT NULL REFERENCES control.users (id), created_at BIGINT NOT NULL,
    PRIMARY KEY (organization_id, user_id))`,
  `CREATE INDEX organization_admins_by_user ON control.organization_admins (user_id)`,

  `CREATE TABLE control.organization_workspaces (
    workspace_id TEXT NOT NULL PRIMARY KEY REFERENCES control.workspaces (id) ON DELETE CASCADE,
    organization_id TEXT NOT NULL REFERENCES control.organizations (id))`,
  `CREATE INDEX organization_workspaces_by_organization
    ON control.organization_workspaces (organization_id)`,

  `CREATE TABLE control.projects (
    id TEXT NOT NULL PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES control.workspaces (id),
    created_at BIGINT NOT NULL, create_idempotency_key TEXT)`,
  `CREATE INDEX projects_workspace ON control.projects (workspace_id)`,
  `CREATE UNIQUE INDEX projects_workspace_idempotency_key
    ON control.projects (workspace_id, create_idempotency_key)`,

  `CREATE TABLE control.api_keys (
    id TEXT NOT NULL PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES control.projects (id), prefix TEXT NOT NULL,
    last4 TEXT NOT NULL, created_by TEXT REFERENCES control.users (id),
    create_idempotency_key TEXT, created_at BIGINT NOT NULL, revoked_at BIGINT, name TEXT,
    last_used_at BIGINT)`,
  `CREATE INDEX api_keys_project ON control.api_keys (project_id, created_at)`,
  `CREATE UNIQUE INDEX api_keys_project_idempotency_key
    ON control.api_keys (project_id, create_idempotency_key)`,

  `CREATE TABLE control.memberships (
    workspace_id TEXT NOT NULL REFERENCES control.workspaces (id),
    user_id TEXT NOT NULL REFERENCES control.users (id),
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')), created_at BIGINT NOT NULL,
    PRIMARY KEY (workspace_id, user_id))`,
  `CREATE INDEX memberships_user ON control.memberships (user_id)`,

  `CREATE TABLE control.invitations (
    id TEXT NOT NULL PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES control.workspaces (id),
    email TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    token_hash TEXT NOT NULL UNIQUE, invited_by TEXT REFERENCES control.users (id),
    issued_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, accepted_at BIGINT, revoked_at BIGINT,
    accepted_while_unlisted SMALLINT NOT NULL DEFAULT 0)`,
  `CREATE INDEX invitations_email ON control.invitations (email)`,
  `CREATE UNIQUE INDEX invitations_pending ON control.invitations (workspace_id, email)
    WHERE accepted_at IS NULL AND revoked_at IS NULL`,

  `CREATE TABLE control.mcp_grants (
    id TEXT NOT NULL PRIMARY KEY, user_id TEXT NOT NULL REFERENCES control.users (id),
    client_id TEXT NOT NULL, workspace_id TEXT NOT NULL REFERENCES control.workspaces (id),
    project_id TEXT NOT NULL REFERENCES control.projects (id), api_scopes TEXT NOT NULL,
    created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, revoked_at BIGINT,
    last_used_at BIGINT)`,
  `CREATE INDEX mcp_grants_user ON control.mcp_grants (user_id, workspace_id)`,

  `CREATE TABLE control.workspace_changes (
    workspace_id TEXT NOT NULL, project_id TEXT, id TEXT NOT NULL PRIMARY KEY,
    created_at BIGINT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, by_kind TEXT NOT NULL,
    by_id TEXT)`,
  `CREATE INDEX workspace_changes_by_user ON control.workspace_changes (by_id, kind, created_at)`,
  `CREATE INDEX workspace_changes_listed
    ON control.workspace_changes (workspace_id, project_id, created_at, id)`,

  `CREATE TABLE control.terms_acceptances (
    user_id TEXT NOT NULL REFERENCES control.users (id) ON DELETE CASCADE,
    version TEXT NOT NULL, accepted_at BIGINT NOT NULL,
    sign_in_method TEXT CHECK (sign_in_method IN ('email_code', 'google', 'bootstrap')),
    PRIMARY KEY (user_id, version))`,
  `CREATE INDEX terms_acceptances_latest ON control.terms_acceptances (user_id, accepted_at)`,

  `CREATE TABLE control.sending_domains (
    id TEXT NOT NULL PRIMARY KEY DEFAULT (${SENDING_DOMAIN_ID}),
    workspace_id TEXT NOT NULL REFERENCES control.workspaces (id),
    domain TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN (
      'pending_ownership', 'provisioning', 'pending_dns', 'verified', 'removing', 'expired', 'failed'
    )),
    managed_by TEXT NOT NULL DEFAULT 'operator' CHECK (managed_by IN ('runtime', 'operator')),
    ownership_token TEXT CHECK ((managed_by = 'runtime') = (ownership_token IS NOT NULL)),
    removal_reason TEXT CHECK (removal_reason IN ('removed', 'expired', 'failed', 'revoked')),
    failure_reason TEXT,
    waiting_reason TEXT CHECK (waiting_reason IN ('sending_held', 'no_plan', 'domain_limit')),
    mail_from_domain TEXT CHECK (
      (managed_by = 'runtime') = (mail_from_domain IS NOT NULL)
      AND (mail_from_domain IS NULL OR (
        length(mail_from_domain) > length(domain) + 1
        AND right(mail_from_domain, length(domain) + 1) = '.' || domain
        AND strpos(left(mail_from_domain, length(mail_from_domain) - length(domain) - 1), '.') = 0
      ))
    ),
    claimed_at BIGINT, expires_at BIGINT, verified_at BIGINT, last_checked_at BIGINT,
    identity_created_at BIGINT, last_unknown_create_at BIGINT,
    dkim_missing_checks BIGINT NOT NULL DEFAULT 0 CHECK (dkim_missing_checks >= 0),
    created_at BIGINT NOT NULL DEFAULT (${NOW_MS}),
    updated_at BIGINT NOT NULL DEFAULT (${NOW_MS}),
    dkim_tokens TEXT, dkim_signing_zone TEXT, record_states TEXT,
    dns_warning_since BIGINT, dns_warning_mailed_at BIGINT,
    UNIQUE (workspace_id, domain),
    UNIQUE (workspace_id, id),
    CHECK (managed_by = 'runtime' OR status IN ('pending_dns', 'verified')),
    CHECK ((status = 'removing') = (removal_reason IS NOT NULL)),
    CHECK (waiting_reason IS NULL OR status = 'pending_ownership'))`,
  `CREATE UNIQUE INDEX sending_domains_claim ON control.sending_domains (domain)
    WHERE managed_by = 'runtime' AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')`,
  `CREATE INDEX sending_domains_domain ON control.sending_domains (domain)`,
  `CREATE INDEX sending_domains_mail_from_domain ON control.sending_domains (mail_from_domain)
    WHERE mail_from_domain IS NOT NULL`,

  `CREATE TABLE control.provisioning_jobs (
    id TEXT NOT NULL PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES control.workspaces (id),
    domain_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN (
      'check_ownership', 'create_domain', 'set_mail_from', 'associate', 'check_verification',
      'check_integrity', 'remove_domain', 'tenant', 'replicate'
    )),
    step TEXT, version BIGINT, attempts BIGINT NOT NULL DEFAULT 0, first_attempted_at BIGINT,
    next_at BIGINT NOT NULL, lease_owner TEXT, lease_expires_at BIGINT, provider_reason TEXT,
    wait_until BIGINT, alerted_at BIGINT, unsettled_attempts BIGINT NOT NULL DEFAULT 0,
    FOREIGN KEY (workspace_id, domain_id) REFERENCES control.sending_domains (workspace_id, id),
    CHECK ((domain_id IS NULL) = (kind IN ('tenant', 'replicate'))))`,
  `CREATE INDEX provisioning_jobs_due ON control.provisioning_jobs (next_at)`,
  `CREATE UNIQUE INDEX provisioning_jobs_one_per_domain ON control.provisioning_jobs (domain_id)`,
  `CREATE UNIQUE INDEX provisioning_jobs_one_per_workspace_kind
    ON control.provisioning_jobs (workspace_id, kind) WHERE domain_id IS NULL`,

  `CREATE TABLE control.provisioning_alerts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES control.workspaces (id), domain_id TEXT,
    condition TEXT NOT NULL, provider_reason TEXT, occurred_at BIGINT NOT NULL, raised_at BIGINT,
    provider TEXT)`,
  `CREATE INDEX provisioning_alerts_unraised ON control.provisioning_alerts (occurred_at)
    WHERE raised_at IS NULL`,
  `CREATE INDEX provisioning_alerts_workspace_condition
    ON control.provisioning_alerts (workspace_id, condition, occurred_at)`,
];

/**
 * The `control` schema's migrations: version `n` is `postgresControlMigrations[n - 1]`, applied
 * in one transaction by `migratePostgres` as the owner role.
 */
export const postgresControlMigrations: readonly (readonly string[])[] = [
  ["CREATE SCHEMA control", ...betterAuth, ...controlPlane],
];
