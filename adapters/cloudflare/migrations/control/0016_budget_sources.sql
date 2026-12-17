-- SPDX-License-Identifier: AGPL-3.0-only
-- Each workspace's send budget sources (ADR 0063), held by the control plane and pushed to its
-- WorkspaceBudget. The allowance is emails per period; null means no plan, so in cloud mode the
-- workspace sends only from its credits. The operator sets it until billing does. Every change
-- increments email_allowance_version, which the push carries (ADR 0035), and is kept in
-- workspace_allowance_changes as the audit trail.
-- ADR 0064's purge deletes both tables' rows of the workspace, credit grants with their keys,
-- before the workspace row, which both reference.
ALTER TABLE workspaces ADD COLUMN email_allowance INTEGER;
ALTER TABLE workspaces ADD COLUMN email_allowance_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE workspace_allowance_changes (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  version INTEGER NOT NULL,
  allowance INTEGER,
  changed_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, version)
);

-- A credit grant is its own audit record: its origin, issue time, and, for a purchase, the
-- processor's payment reference (ADR 0063). Its idempotency key is unique in the installation,
-- namespaced by origin. ADR 0064's purge deletes a workspace's grants with their keys.
CREATE TABLE credit_grants (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  granted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('purchase', 'operator')),
  payment_reference TEXT,
  idempotency_key TEXT NOT NULL UNIQUE
);

CREATE INDEX credit_grants_by_workspace ON credit_grants (workspace_id, expires_at);
