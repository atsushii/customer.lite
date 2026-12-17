-- SPDX-License-Identifier: AGPL-3.0-only
-- Credit grants and credit-pack checkouts belong to the organization (ADR 0068, amendment of
-- 2026-11-29): every workspace of it draws on its grants, and a checkout sells credits to it. D1
-- cannot change a table's columns or references in place, so both tables are rebuilt: the new
-- table is created, each row is copied to its workspace's organization, the old table is dropped,
-- and the new one takes its name. Nothing references either table.
--
-- A grant keeps its ID, amount, grant and expiry times, origin, payment reference, and
-- idempotency key. Its ID stays the one derived from its workspace, which the organization's
-- budget counted, so the budget never counts it twice; a new grant's ID is derived from its
-- organization. A row whose workspace has no organization link has nothing to move to: the
-- purge deleted the workspace's grants and checkouts with its link, so none is expected. For a
-- grant, the left join gives such a row no organization, which the NOT NULL column refuses, so
-- the migration fails rather than drop a paid grant; the operator then decides what becomes of
-- it. A checkout carries no payment, so the inner join drops such a row instead.
--
-- No credit has been sold yet, and the purge no longer deletes these rows: they stay with the
-- organization, which outlives its workspaces. Until the Worker deployed before this migration is
-- replaced, its credit writes fail, its purge stops at step 3 with 503 (its batch deletes these
-- rows by workspace), and its close's and minute cron's checkout reads fail and are logged; each
-- is retried, or rerun, once the new Worker is out.
CREATE TABLE credit_grants_moved (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  granted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('purchase', 'operator')),
  payment_reference TEXT,
  idempotency_key TEXT NOT NULL UNIQUE
);

INSERT INTO credit_grants_moved
  (id, organization_id, amount, granted_at, expires_at, origin, payment_reference, idempotency_key)
SELECT g.id, l.organization_id, g.amount, g.granted_at, g.expires_at, g.origin,
       g.payment_reference, g.idempotency_key
FROM credit_grants g LEFT JOIN organization_workspaces l ON l.workspace_id = g.workspace_id;

DROP TABLE credit_grants;

ALTER TABLE credit_grants_moved RENAME TO credit_grants;

-- A resync reads an organization's unexpired grants, those expiring first first.
CREATE INDEX credit_grants_by_organization ON credit_grants (organization_id, expires_at);

-- The checkouts keep their processor, ID, and expiry. A close of an organization's last open
-- workspace reads its open checkouts; the minute job reads those of organizations with no open
-- workspace and deletes the expired ones.
CREATE TABLE credit_checkouts_moved (
  processor TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (processor, checkout_id)
);

INSERT INTO credit_checkouts_moved (processor, checkout_id, organization_id, expires_at)
SELECT c.processor, c.checkout_id, l.organization_id, c.expires_at
FROM credit_checkouts c JOIN organization_workspaces l ON l.workspace_id = c.workspace_id;

DROP TABLE credit_checkouts;

ALTER TABLE credit_checkouts_moved RENAME TO credit_checkouts;

CREATE INDEX credit_checkouts_by_organization ON credit_checkouts (organization_id, expires_at);
CREATE INDEX credit_checkouts_by_expiry ON credit_checkouts (expires_at);
