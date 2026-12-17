-- SPDX-License-Identifier: AGPL-3.0-only
-- The workspace changes (ADR 0057), the first part of ADR 0026's audit log: each change of a
-- project's API keys (with its project) and of the workspace's members (with no project), and the
-- user who made it. Append-only; each row is written in the batch of the write that makes the
-- change. `detail` is the JSON of the kind's fields: IDs, a role, a key's prefix and last four
-- characters, never a key, its hash, or an address. The record starts empty. No foreign keys: an
-- audit record outlives what it names, and is archived after about a year (ADR 0026).
CREATE TABLE workspace_changes (
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  id TEXT NOT NULL PRIMARY KEY,
  created_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  -- The principal reference: `user` and its ID today; `operator`, which has no ID, with the send
  -- approval setting (ADR 0057).
  by_kind TEXT NOT NULL,
  by_id TEXT
);

-- changes.list reads two ranges of it, newest first: the project's, and the workspace's of no project.
CREATE INDEX workspace_changes_listed ON workspace_changes (workspace_id, project_id, created_at, id);
