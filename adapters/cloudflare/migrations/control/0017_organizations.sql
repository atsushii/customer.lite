-- SPDX-License-Identifier: AGPL-3.0-only
-- Organizations (ADR 0068): the billing account of their workspaces. Each workspace belongs to
-- exactly one organization, by its row in organization_workspaces, which workspace creation writes
-- in the same batch as the workspace and ADR 0064's purge deletes with it. An organization, its
-- admins, and its billing records outlive its workspaces: nothing here is deleted by a purge.
CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  -- The operator's allowance (ADR 0063), now the organization's: emails per UTC month, or null
  -- for none. Every change increments its version, which numbers its audit trail in
  -- organization_allowance_changes and which ADR 0063's push to each workspace's budget carries
  -- until the budget is per organization.
  email_allowance INTEGER,
  email_allowance_version INTEGER NOT NULL DEFAULT 0,
  -- The version of the organization's allowance push (ADR 0068), in milliseconds: set in the
  -- organization's turn to the greater of the time and the last version plus one, so it only goes
  -- up. It replaces the version above in the push once the budget is per organization.
  allowance_push_version INTEGER NOT NULL DEFAULT 0
);

-- The link goes with its workspace, also when the Worker deployed before this migration purges one.
CREATE TABLE organization_workspaces (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces (id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations (id)
);

CREATE INDEX organization_workspaces_by_organization ON organization_workspaces (organization_id);

-- The organization's admins, who manage its billing. Being one is a membership of its own:
-- workspace membership never grants it, and ADR 0064's purge keeps a user who is one. No cascade
-- from users, as for memberships.
CREATE TABLE organization_admins (
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id, user_id)
);

CREATE INDEX organization_admins_by_user ON organization_admins (user_id);

CREATE TABLE organization_allowance_changes (
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  version INTEGER NOT NULL,
  allowance INTEGER,
  changed_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id, version)
);

-- One organization per existing workspace, with no grouping by creator or by shared members,
-- named by the workspace's ID so that it never equals one. It takes the workspace's allowance with
-- its version and changes.
INSERT INTO organizations (id, created_at, email_allowance, email_allowance_version)
SELECT 'org_' || id, created_at, email_allowance, email_allowance_version FROM workspaces;

INSERT INTO organization_workspaces (workspace_id, organization_id)
SELECT id, 'org_' || id FROM workspaces;

-- Its admins are the workspace's admin members (ADR 0068). A self-hosted installation's admins
-- hold an admin membership in every workspace and so become admins of every organization; billing
-- is sold only by the managed service, which has none. None for a workspace whose purge has
-- started: ADR 0064's purge deletes its users, and an organization admin would be kept.
INSERT INTO organization_admins (organization_id, user_id, created_at)
SELECT 'org_' || m.workspace_id, m.user_id, m.created_at
FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
WHERE m.role = 'admin' AND w.purge_started_at IS NULL;

INSERT INTO organization_allowance_changes (organization_id, version, allowance, changed_at)
SELECT 'org_' || workspace_id, version, allowance, changed_at FROM workspace_allowance_changes;

-- The workspace's own allowance columns and workspace_allowance_changes stay, unread, so the
-- Worker deployed before this migration keeps serving until it is replaced; what it writes there
-- in between is not read, and its purge of a workspace whose admin would be deleted fails on
-- organization_admins until the new Worker runs it again. A later migration,
-- applied once this Worker is deployed, links any workspace that Worker created in between to an
-- organization of its own, as above, and then drops them.
