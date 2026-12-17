-- SPDX-License-Identifier: AGPL-3.0-only
-- A workspace's state (ADR 0064): open while both are null; closed from `closed_at`, which the
-- operator's close sets and reopen clears; and purging from `purge_started_at`, which the purge
-- sets before its first step and which nothing clears, so a workspace whose purge started is
-- never reopened. Every existing workspace is open. Each close and reopen increments
-- `sender_version`, because the project stores' copy of the state travels in the sender replica
-- (ADR 0035). The closure record the operator keeps of these times is outside D1, so a D1 restore
-- cannot erase it. `closure_mailed_at` marks the closure whose admins were mailed, so a repeated
-- close mails no one again; reopen clears it with `closed_at`.
ALTER TABLE workspaces ADD COLUMN closed_at INTEGER;
ALTER TABLE workspaces ADD COLUMN purge_started_at INTEGER;
ALTER TABLE workspaces ADD COLUMN closure_mailed_at INTEGER;
