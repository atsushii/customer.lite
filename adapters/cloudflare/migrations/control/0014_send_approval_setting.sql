-- SPDX-License-Identifier: AGPL-3.0-only
-- Whether the workspace requires send approval (ADR 0044, ADR 0060): while it is 1, a sending
-- workflow version goes live only after a person approves it through a mailed link (ADR 0033).
-- Off by default, for every new workspace and every existing one. Only workspaces.setSendApproval,
-- for an admin's session, changes it; each change is a workspace change of kind
-- `send_approval_setting_changed` (ADR 0057).
ALTER TABLE workspaces ADD COLUMN send_approval_required INTEGER NOT NULL DEFAULT 0;
