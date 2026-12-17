-- SPDX-License-Identifier: AGPL-3.0-only
-- Workspaces made by users, and their memberships (ADR 0041). Workspaces made
-- before users (by the operator) have no name, no creator, and no members, so
-- no `api` action reaches them.
ALTER TABLE workspaces ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE workspaces ADD COLUMN created_by TEXT REFERENCES users (id);
-- The idempotency key of the workspaces.create call that made it, unique per creator.
ALTER TABLE workspaces ADD COLUMN create_idempotency_key TEXT;

-- Counts each user's workspaces against MAX_WORKSPACES_PER_USER and finds an
-- idempotency key's workspace.
CREATE UNIQUE INDEX workspaces_creator_idempotency_key ON workspaces (created_by, create_idempotency_key);

-- A workspace always keeps at least one admin; every statement that removes or
-- demotes an admin is conditional on another one remaining (ADR 0041). No
-- cascade from users: deleting a user must go through that rule too.
CREATE TABLE memberships (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX memberships_user ON memberships (user_id);
