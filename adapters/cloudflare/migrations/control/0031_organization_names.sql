-- SPDX-License-Identifier: AGPL-3.0-only
-- An organization's name (ADR 0068, amendment of 2026-11-29 on organization names), which its
-- admins change with organizations.rename and the dashboard shows beside its workspaces. An
-- organization is named when it is created, after its first workspace. The default exists only
-- because SQLite needs one to add a NOT NULL column; there is no backfill (the maintainer's
-- clean-slate decision of 2026-11-29), so an organization created before this keeps it.
ALTER TABLE organizations ADD COLUMN name TEXT NOT NULL DEFAULT '';
