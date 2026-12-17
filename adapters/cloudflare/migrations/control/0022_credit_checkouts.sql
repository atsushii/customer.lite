-- SPDX-License-Identifier: AGPL-3.0-only
-- The credit-pack checkouts the service started (ADR 0064, amendment of 2026-11-28), kept while
-- they can be paid, so closing a workspace expires those still open. A checkout is open while
-- `expires_at` is later than now; the minute job deletes the others. The purge deletes the
-- workspace's rows.
CREATE TABLE credit_checkouts (
  processor TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (processor, checkout_id)
);

-- A close reads its workspace's open checkouts.
CREATE INDEX credit_checkouts_by_workspace ON credit_checkouts (workspace_id, expires_at);
-- The minute job reads the open ones of closed workspaces and deletes the expired ones.
CREATE INDEX credit_checkouts_by_expiry ON credit_checkouts (expires_at);
