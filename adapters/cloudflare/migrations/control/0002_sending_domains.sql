-- SPDX-License-Identifier: AGPL-3.0-only
-- Each workspace's provider tenant and sending domains (ADR 0034), and the
-- version that orders their replicas in the project stores (ADR 0035): every
-- write of either increments sender_version in the same batch.
ALTER TABLE workspaces ADD COLUMN provider_tenant TEXT;
ALTER TABLE workspaces ADD COLUMN sender_version INTEGER NOT NULL DEFAULT 0;

-- Domains are stored in normal form: lower case, no trailing dot, IDNs as A-labels.
CREATE TABLE sending_domains (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  domain TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'verified')),
  PRIMARY KEY (workspace_id, domain)
);

CREATE INDEX projects_workspace ON projects (workspace_id);
