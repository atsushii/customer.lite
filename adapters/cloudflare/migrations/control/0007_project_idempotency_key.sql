-- SPDX-License-Identifier: AGPL-3.0-only
-- The idempotency key of the projects.create call that made a project (ADR
-- 0041), unique per workspace. Projects made by the operator have none.
ALTER TABLE projects ADD COLUMN create_idempotency_key TEXT;

CREATE UNIQUE INDEX projects_workspace_idempotency_key ON projects (workspace_id, create_idempotency_key);
