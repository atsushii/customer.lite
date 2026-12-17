// SPDX-License-Identifier: AGPL-3.0-only
// SQL over the control plane's workspaces and organizations, kept apart from the D1 stores that
// read it.
// Not exported from the package index.

/** The organization of a workspace, as SQL that takes the workspace's ID as `?`. */
export const ORGANIZATION_OF_WORKSPACE =
  "SELECT organization_id FROM organization_workspaces WHERE workspace_id = ?";

/**
 * Whether the organization has an open workspace (ADR 0064, ADR 0068): one neither closed nor
 * being purged, as an SQL expression over the organization's ID, given as one of the column
 * expressions or the bound parameter the stores use, so no other SQL is spliced in. A new credit
 * grant and a new credit-pack checkout need one.
 */
export const openWorkspaceExistsSql = (organizationId: "o.id" | "c.organization_id" | "?") =>
  `EXISTS (
  SELECT 1 FROM organization_workspaces l JOIN workspaces w ON w.id = l.workspace_id
  WHERE l.organization_id = ${organizationId} AND w.closed_at IS NULL
    AND w.purge_started_at IS NULL)`;
