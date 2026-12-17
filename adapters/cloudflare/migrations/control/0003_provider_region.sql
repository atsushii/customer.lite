-- SPDX-License-Identifier: AGPL-3.0-only
-- The provider Region of each workspace's tenant and sending domains (ADR 0037).
-- Rows from before it have none; the sender replica resync gives them the
-- installation's default Region; any later write of the workspace records it too.
ALTER TABLE workspaces ADD COLUMN provider_region TEXT;
