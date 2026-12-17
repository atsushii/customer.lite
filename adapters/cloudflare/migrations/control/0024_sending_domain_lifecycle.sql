-- SPDX-License-Identifier: AGPL-3.0-only
-- Sending domains get a lifecycle, an ID as their key, and an owner per installation, and the
-- control plane holds the provisioning jobs and their alert outbox (ADR 0039). D1 cannot change a
-- table's CHECK or primary key in place, so sending_domains is rebuilt: the new table is created,
-- the rows are copied, the old table is dropped, and the new one takes its name. No other table
-- references sending_domains before this migration, so nothing else is rebuilt.
--
-- Each existing row was written by the operator endpoints: it becomes `managed_by = operator`, and
-- `pending` becomes `pending_dns`. Its verification time is not known, so `verified_at` stays null.
--
-- The defaults of `id`, `managed_by`, `created_at`, and `updated_at` keep the Worker deployed
-- before this migration writing until it is replaced: it inserts only the workspace, the domain,
-- and the status (`verified`; its `pending` is refused by the CHECK until the new Worker serves).
CREATE TABLE sending_domains_lifecycle (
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
  -- Why a `pending_ownership` row whose TXT record was found is not claimed yet: `sending_held` or
  -- `no_plan`. Set only while `pending_ownership`.
  waiting_reason TEXT CHECK (waiting_reason IN ('sending_held', 'no_plan')),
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
  -- A workspace has at most one row per domain.
  UNIQUE (workspace_id, domain),
  -- What a job's reference names, so a job and its domain are always of one workspace.
  UNIQUE (workspace_id, id),
  -- An operator row is recorded as pending or verified, and never provisioned.
  CHECK (managed_by = 'runtime' OR status IN ('pending_dns', 'verified')),
  CHECK ((status = 'removing') = (removal_reason IS NOT NULL)),
  CHECK (waiting_reason IS NULL OR status = 'pending_ownership')
);

INSERT INTO sending_domains_lifecycle (workspace_id, domain, status, managed_by)
SELECT workspace_id, domain, CASE status WHEN 'pending' THEN 'pending_dns' ELSE status END, 'operator'
FROM sending_domains;

DROP TABLE sending_domains;

ALTER TABLE sending_domains_lifecycle RENAME TO sending_domains;

-- A domain is claimed by at most one workspace per installation: a runtime row in a claim-holding
-- status holds the claim, so of two workspaces whose TXT records are seen at once only one takes it,
-- while rows of the same domain that hold no claim stay beside it. Operator rows are not in it yet,
-- so until the operator endpoints refuse a domain another workspace holds (ADR 0039), an operator
-- row and a runtime claim of one domain can stand in two workspaces. When that refusal is built,
-- this index extends to operator rows, after any domain that operator rows of two workspaces hold
-- is resolved, since the new index would refuse such rows.
CREATE UNIQUE INDEX sending_domains_claim ON sending_domains (domain)
WHERE managed_by = 'runtime' AND status IN ('provisioning', 'pending_dns', 'verified', 'removing');

-- The version every project store of the workspace has taken (ADR 0035's `sender_version`), which
-- the runner's `replicate` job records; removing a domain that left `verified` waits for it.
ALTER TABLE workspaces ADD COLUMN replicated_sender_version INTEGER NOT NULL DEFAULT 0;

-- The runner's jobs: one per domain, and one of each workspace kind per workspace, at a time, each
-- written in the batch of the state change that needs it and deleted when it is done. A job carries
-- IDs only. The runner of a Region takes the jobs of the workspaces whose recorded Region is its own.
-- The time of a Region's last provider call is kept by that Region's runner in its own durable
-- storage, not here: the runner is the only caller for its Region.
CREATE TABLE provisioning_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  -- Null for the workspace jobs, `tenant` and `replicate`; otherwise a domain of the same workspace.
  domain_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'check_ownership', 'create_domain', 'set_mail_from', 'associate', 'check_verification', 'check_integrity',
    'remove_domain', 'tenant', 'replicate'
  )),
  -- Where a job of several calls is (`tenant`'s calls, `check_verification`'s phases).
  step TEXT,
  -- The `sender_version` a `replicate` job was written for.
  version INTEGER,
  -- Attempts that count toward the job's limit, and when it was first attempted.
  attempts INTEGER NOT NULL DEFAULT 0,
  first_attempted_at INTEGER,
  -- When the job is due, in milliseconds.
  next_at INTEGER NOT NULL,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  -- The provider's code for the last outcome; never a message, an ARN, or an account ID.
  provider_reason TEXT,
  FOREIGN KEY (workspace_id, domain_id) REFERENCES sending_domains (workspace_id, id),
  CHECK ((domain_id IS NULL) = (kind IN ('tenant', 'replicate')))
);

CREATE UNIQUE INDEX provisioning_jobs_one_per_domain ON provisioning_jobs (domain_id);
CREATE UNIQUE INDEX provisioning_jobs_one_per_workspace_kind ON provisioning_jobs (workspace_id, kind)
WHERE domain_id IS NULL;
-- The runner reads the jobs that are due.
CREATE INDEX provisioning_jobs_due ON provisioning_jobs (next_at);

-- The alert outbox of the control plane (ADR 0038's mechanism, ADR 0039): each occurrence is written
-- in the batch that records its outcome and raised through OperatorAlerts after the commit. It names
-- the workspace and the domain by ID, never the domain's name. `domain_id` has no reference, since an
-- alert can outlive its domain's row.
CREATE TABLE provisioning_alerts (
  id INTEGER PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  domain_id TEXT,
  -- `provisioning:<job kind>:<outcome>`.
  condition TEXT NOT NULL,
  provider_reason TEXT,
  occurred_at INTEGER NOT NULL,
  -- Null until OperatorAlerts took it.
  raised_at INTEGER
);

-- The runner retries the occurrences that were not raised.
CREATE INDEX provisioning_alerts_unraised ON provisioning_alerts (occurred_at)
WHERE raised_at IS NULL;
