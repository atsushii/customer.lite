-- SPDX-License-Identifier: AGPL-3.0-only
-- Workspace invitations (ADR 0070). An invitation is pending while neither `accepted_at` nor
-- `revoked_at` is set, expired or not; a re-issue gives the pending one a new token and times.
-- Only the token's SHA-256 is stored. `email` is in normalizeEmail's form. `invited_by` is the
-- admin who issued it last, null once that user is deleted (the purge's user references).
CREATE TABLE invitations (
  id TEXT NOT NULL PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces (id),
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES users (id),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER,
  revoked_at INTEGER
);

-- One pending invitation per workspace and address; invitations.list reads the workspace's.
CREATE UNIQUE INDEX invitations_pending ON invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- The invitations to one address. The per-address issue limit reads a workspace's invitations to
-- it, ended ones included; sign-in admission will read them across workspaces, while a list
-- restricts sign-in, to let an invited address in (ADR 0070).
CREATE INDEX invitations_email ON invitations (email);

-- The per-user issue limit counts a user's `invitation_issued` changes across workspaces.
CREATE INDEX workspace_changes_by_user ON workspace_changes (by_id, kind, created_at);
