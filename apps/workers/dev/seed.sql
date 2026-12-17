-- SPDX-License-Identifier: AGPL-3.0-only
-- Local development only: one workspace, one project, and the API key
-- cl_sk_local_development_only_0001 (stored hashed, like every key).
INSERT OR IGNORE INTO workspaces (id, created_at) VALUES ('wsp_local', 0);
INSERT OR IGNORE INTO projects (id, workspace_id, created_at) VALUES ('prj_local', 'wsp_local', 0);
INSERT OR IGNORE INTO api_keys (id, key_hash, project_id, prefix, last4, created_at)
VALUES ('key_local', '5eb893626749b1c6e32d3106913645c59490cffd05e5b16845efb2e6206c9d8b', 'prj_local', 'cl_sk_', '0001', 0);
-- The development workspace may send from example.test. `pnpm dev:setup` then
-- runs the resync, which writes the replica to the project store (ADR 0035).
-- It is an operator row, as the operator endpoint writes one (ADR 0039).
INSERT OR IGNORE INTO sending_domains
  (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)
VALUES ('sdm_local', 'wsp_local', 'example.test', 'verified', 'operator', 0, 0, 0);
-- A write by SQL increments the version, or stores that hold it already would ignore it.
UPDATE workspaces SET sender_version = sender_version + 1 WHERE id = 'wsp_local';
