// SPDX-License-Identifier: AGPL-3.0-only
import type { NoWorkspaceMailStore } from "@customer-lite/core";
import { sql, type RawBuilder } from "kysely";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's no-workspace mail (ADR 0068), cloud mode's, which only this target has
 * (ADR 0079, decision 16). Each read is one statement and each write one conditional statement, as
 * `ControlStore`'s, which they were part of. Schema: migrations/control, 0017 and 0029.
 */
export function createD1NoWorkspaceMailStore(d1: D1Database): NoWorkspaceMailStore {
  const db = d1ControlDatabase(d1);
  const first = async <R>(statement: RawBuilder<R>) =>
    (await db.read(statement.compile(db.compiler)))[0];
  const write = (statement: RawBuilder<unknown>) => db.batch([statement.compile(db.compiler)]);

  return {
    async organizationWithNoOpenWorkspace(workspaceId) {
      const row = await first<{ organization_id: string }>(
        sql`SELECT l.organization_id FROM organization_workspaces l
           WHERE l.workspace_id = ${workspaceId}
             AND NOT EXISTS (
               SELECT 1 FROM organization_workspaces o JOIN workspaces w ON w.id = o.workspace_id
               WHERE o.organization_id = l.organization_id AND w.closed_at IS NULL
             )`,
      );
      return row?.organization_id ?? null;
    },
    async claimNoWorkspaceMail(organizationId) {
      const latestClosure = sql`(SELECT MAX(w.closed_at) FROM organization_workspaces o
        JOIN workspaces w ON w.id = o.workspace_id WHERE o.organization_id = organizations.id)`;
      const [claimed] = await write(
        sql`UPDATE organizations SET no_workspace_mailed_at = ${latestClosure}
           WHERE id = ${organizationId}
             AND ${latestClosure} IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM organization_workspaces o JOIN workspaces w ON w.id = o.workspace_id
               WHERE o.organization_id = organizations.id AND w.closed_at IS NULL
             )
             AND (no_workspace_mailed_at IS NULL OR no_workspace_mailed_at < ${latestClosure})
           RETURNING no_workspace_mailed_at`,
      );
      const row = claimed?.rows[0] as { no_workspace_mailed_at: number } | undefined;
      return row?.no_workspace_mailed_at ?? null;
    },
    async releaseNoWorkspaceMail(organizationId, mark) {
      await write(
        sql`UPDATE organizations SET no_workspace_mailed_at = NULL
           WHERE id = ${organizationId} AND no_workspace_mailed_at = ${mark}`,
      );
    },
  };
}
