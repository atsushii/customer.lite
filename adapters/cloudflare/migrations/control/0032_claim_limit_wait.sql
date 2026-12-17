-- SPDX-License-Identifier: AGPL-3.0-only
-- A proven domain waits while taking its claim would pass the workspace's claim limits (ADR 0039,
-- amendment of 2026-11-29 "Claims within the limits"): `waiting_reason` gains `domain_limit`. D1
-- cannot change a CHECK in place, so sending_domains is rebuilt as migration 0024 rebuilt it, with
-- migration 0028's columns, and its indexes made again. provisioning_jobs references it, so its
-- rows are set aside first and put back after, and no reference is ever left without its row.
CREATE TABLE provisioning_jobs_kept AS SELECT * FROM provisioning_jobs;
DELETE FROM provisioning_jobs;

CREATE TABLE sending_domains_next (
  -- `sdm_` and 32 hex digits, as IdGenerator makes them.
  id TEXT PRIMARY KEY DEFAULT ('sdm_' || lower(hex(randomblob(16)))),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  -- Normal form: lower case, no trailing dot, IDNs as A-labels.
  domain TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending_ownership', 'provisioning', 'pending_dns', 'verified', 'removing', 'expired', 'failed'
  )),
  -- Rows the operator endpoints write are never provisioned, checked, or expired by the runner.
  managed_by TEXT NOT NULL DEFAULT 'operator' CHECK (managed_by IN ('runtime', 'operator')),
  -- The value of the TXT record that proves control of the domain by this workspace; public DNS
  -- data, not a secret. Every runtime row has one; operator rows have none.
  ownership_token TEXT CHECK ((managed_by = 'runtime') = (ownership_token IS NOT NULL)),
  -- Why the row is `removing`: `removed`, `expired`, `failed`, or `revoked`, which decides where it
  -- goes once its identity is deleted. Set exactly while it is `removing`.
  removal_reason TEXT CHECK (removal_reason IN ('removed', 'expired', 'failed', 'revoked')),
  -- The reason a `failed` row shows (`domain_in_use`, a provider reason).
  failure_reason TEXT,
  -- Why a `pending_ownership` row whose TXT record was found is not claimed yet: `sending_held`,
  -- `no_plan`, or `domain_limit`. Set only while `pending_ownership`.
  waiting_reason TEXT CHECK (waiting_reason IN ('sending_held', 'no_plan', 'domain_limit')),
  -- The custom MAIL FROM domain, `<label>.<domain>` with one label (`MAIL_FROM_LABEL`), recorded at
  -- `add` so a later change of the label does not move the domain (ADR 0039's 2026-11-28
  -- amendment). Every runtime row has one; the runner gives operator rows none.
  mail_from_domain TEXT CHECK (
    (managed_by = 'runtime') = (mail_from_domain IS NOT NULL)
    AND (mail_from_domain IS NULL OR (
      length(mail_from_domain) > length(domain) + 1
      AND substr(mail_from_domain, -length(domain) - 1) = '.' || domain
      AND instr(substr(mail_from_domain, 1, length(mail_from_domain) - length(domain) - 1), '.') = 0
    ))
  ),
  -- Times in milliseconds.
  claimed_at INTEGER,
  -- When the current window ends: the 72 hours of `pending_ownership`, or SES's 72 hours of
  -- `pending_dns`.
  expires_at INTEGER,
  verified_at INTEGER,
  last_checked_at INTEGER,
  -- Facts about the provider that outlive a job: when `createDomain` succeeded, and when one last
  -- had an unknown outcome.
  identity_created_at INTEGER,
  last_unknown_create_at INTEGER,
  -- Daily integrity checks in a row that did not find the three DKIM CNAMEs; at three the runner
  -- raises an operator alert and removes nothing (ADR 0039's 2026-11-28 amendment, "A domain that
  -- changes hands").
  dkim_missing_checks INTEGER NOT NULL DEFAULT 0 CHECK (dkim_missing_checks >= 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  -- Migration 0028's columns: the Easy DKIM tokens (a JSON array) and their zone, public DNS data,
  -- null until the identity is created or adopted and again once it is deleted.
  dkim_tokens TEXT,
  dkim_signing_zone TEXT,
  -- What the last DNS check saw of each record, a JSON array of `{ purpose, name, state }`.
  record_states TEXT,
  -- Since when a required record of this verified domain is missing, mismatched, or proxied (the
  -- user-visible warning), and when the workspace's admins were mailed about it.
  dns_warning_since INTEGER,
  dns_warning_mailed_at INTEGER,
  -- A workspace has at most one row per domain.
  UNIQUE (workspace_id, domain),
  -- What a job's reference names, so a job and its domain are always of one workspace.
  UNIQUE (workspace_id, id),
  -- An operator row is recorded as pending or verified, and never provisioned.
  CHECK (managed_by = 'runtime' OR status IN ('pending_dns', 'verified')),
  CHECK ((status = 'removing') = (removal_reason IS NOT NULL)),
  CHECK (waiting_reason IS NULL OR status = 'pending_ownership')
);

INSERT INTO sending_domains_next (
  id, workspace_id, domain, status, managed_by, ownership_token, removal_reason, failure_reason,
  waiting_reason, mail_from_domain, claimed_at, expires_at, verified_at, last_checked_at,
  identity_created_at, last_unknown_create_at, dkim_missing_checks, created_at, updated_at,
  dkim_tokens, dkim_signing_zone, record_states, dns_warning_since, dns_warning_mailed_at
)
SELECT
  id, workspace_id, domain, status, managed_by, ownership_token, removal_reason, failure_reason,
  waiting_reason, mail_from_domain, claimed_at, expires_at, verified_at, last_checked_at,
  identity_created_at, last_unknown_create_at, dkim_missing_checks, created_at, updated_at,
  dkim_tokens, dkim_signing_zone, record_states, dns_warning_since, dns_warning_mailed_at
FROM sending_domains;

DROP TABLE sending_domains;

ALTER TABLE sending_domains_next RENAME TO sending_domains;

-- Migration 0024's claim index and migration 0028's lookup indexes, as they were.
CREATE UNIQUE INDEX sending_domains_claim ON sending_domains (domain)
WHERE managed_by = 'runtime' AND status IN ('provisioning', 'pending_dns', 'verified', 'removing');
CREATE INDEX sending_domains_domain ON sending_domains (domain);
CREATE INDEX sending_domains_mail_from_domain ON sending_domains (mail_from_domain)
  WHERE mail_from_domain IS NOT NULL;

INSERT INTO provisioning_jobs SELECT * FROM provisioning_jobs_kept;
DROP TABLE provisioning_jobs_kept;

-- An occurrence no job raised (`provisioning:screening:failed`) is written once per workspace and
-- incident window: the write looks for the window's row of the workspace by this index.
CREATE INDEX provisioning_alerts_workspace_condition
  ON provisioning_alerts (workspace_id, condition, occurred_at);
