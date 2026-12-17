-- SPDX-License-Identifier: AGPL-3.0-only
-- D1 control plane: the fixed cross-project lookups of the walking skeleton.
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  created_at INTEGER NOT NULL
);

-- API keys are stored hashed (SHA-256 of the full key) with a redacted form for display.
CREATE TABLE api_keys (
  key_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  prefix TEXT NOT NULL,
  last4 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX api_keys_project ON api_keys (project_id);
