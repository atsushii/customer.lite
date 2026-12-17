-- SPDX-License-Identifier: AGPL-3.0-only
-- Each workspace's approvers of send approvals (ADR 0033) until workspace users
-- exist: addresses the operator provisions. Only the ID is stored in a project
-- store's approval links; the address stays here.
CREATE TABLE approvers (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  -- In normal form: trimmed and lower case.
  email TEXT NOT NULL,
  UNIQUE (workspace_id, email)
);
