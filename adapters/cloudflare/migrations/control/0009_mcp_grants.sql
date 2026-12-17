-- SPDX-License-Identifier: AGPL-3.0-only
-- OAuth grants of MCP OAuth (ADR 0051), owned by core behind ControlStore: one
-- row per consent, never deleted, so a grant ID always names its user.
-- api_scopes is space-separated; times are milliseconds since the epoch.
-- revoked_at records only our revocations; the authorization server's token
-- rows say whether a grant still has a live token. The references hold while
-- users, workspaces, and projects are never deleted; the slice that deletes
-- them revokes their grants and decides how these rows outlive them.
CREATE TABLE mcp_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  client_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  api_scopes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

-- A user's grants, for "Connected apps" and for revoking them with the user or a membership.
CREATE INDEX mcp_grants_user ON mcp_grants (user_id, workspace_id);
