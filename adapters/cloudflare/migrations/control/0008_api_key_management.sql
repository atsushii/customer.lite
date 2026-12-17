-- SPDX-License-Identifier: AGPL-3.0-only
-- API keys managed by signed-in admins (ADR 0041). Each key gets a stored ID,
-- which apiKeys.list shows, apiKeys.revoke takes, and a send confirmation binds
-- (ADR 0050), and the user who created it: null for a key made before users.
-- Keys made before this migration get a random ID. The table is rebuilt so the
-- ID is NOT NULL; nothing references api_keys.
CREATE TABLE api_keys_with_ids (
  id TEXT NOT NULL PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects (id),
  prefix TEXT NOT NULL,
  last4 TEXT NOT NULL,
  created_by TEXT REFERENCES users (id),
  -- The idempotency key of the apiKeys.create call that made it, unique per project.
  create_idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

INSERT INTO api_keys_with_ids (id, key_hash, project_id, prefix, last4, created_at, revoked_at)
SELECT 'key_' || lower(hex(randomblob(16))), key_hash, project_id, prefix, last4, created_at, revoked_at
FROM api_keys;

DROP TABLE api_keys;

ALTER TABLE api_keys_with_ids RENAME TO api_keys;

CREATE INDEX api_keys_project ON api_keys (project_id, created_at);

CREATE UNIQUE INDEX api_keys_project_idempotency_key ON api_keys (project_id, create_idempotency_key);
