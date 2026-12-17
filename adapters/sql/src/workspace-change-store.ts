// SPDX-License-Identifier: AGPL-3.0-only
import type {
  PrincipalRef,
  WorkspaceChangeDetail,
  WorkspaceChangeRecord,
  WorkspaceChangeStore,
} from "@customer-lite/core";
import { sql, type RawBuilder } from "kysely";
import type { ControlDatabase } from "./control-database";

interface WorkspaceChangeRow {
  id: string;
  created_at: number;
  kind: string;
  detail: string;
  by_kind: string;
  by_id: string | null;
}

// The kinds this build reads. A row of another kind, written by a newer build (a later kind of
// ADR 0026's audit log), is left out of the list rather than failing it (ADR 0057: a change the
// reader does not know never breaks it).
const KINDS: Record<WorkspaceChangeDetail["kind"], true> = {
  api_key_created: true,
  api_key_revoked: true,
  member_added: true,
  member_role_changed: true,
  member_removed: true,
  send_approval_setting_changed: true,
  invitation_issued: true,
  invitation_revoked: true,
  invitation_accepted: true,
};

function isKnownKind(kind: string): kind is WorkspaceChangeDetail["kind"] {
  return Object.hasOwn(KINDS, kind);
}

/** The acting user; null for a principal this build does not read (`operator` comes later). */
function principalFromRow(row: WorkspaceChangeRow): PrincipalRef | null {
  return row.by_kind === "user" && row.by_id !== null ? { kind: "user", id: row.by_id } : null;
}

/** The kind's fields a row holds; null when its detail is not a JSON object. */
function detailFromRow(row: WorkspaceChangeRow): object | null {
  try {
    const detail: unknown = JSON.parse(row.detail);
    return typeof detail === "object" && detail !== null && !Array.isArray(detail) ? detail : null;
  } catch {
    return null;
  }
}

/**
 * The change a row holds, or null for one this build cannot read. As the project store's, the
 * kind's fields are checked against the kind where the change is shown (`toChangeView`), so a row
 * whose fields drifted is left out there; the columns win over any key of the same name.
 */
function toRecord(row: WorkspaceChangeRow): WorkspaceChangeRecord | null {
  const by = principalFromRow(row);
  const fields = detailFromRow(row);
  if (by === null || fields === null || !isKnownKind(row.kind)) return null;
  const detail = { ...fields, kind: row.kind } as WorkspaceChangeDetail;
  return { ...detail, id: row.id, createdAt: row.created_at, by };
}

/**
 * The control plane's workspace changes (ADR 0057), one statement for D1 and Postgres (ADR 0079,
 * decision 14). The writes that record them are the API key, workspace, and invitation stores';
 * this reads them. Each page reads two ranges of the index on (workspace_id, project_id,
 * created_at, id), each at most `limit` rows, so the number of projects and of their changes does
 * not change what a page costs.
 */
export function createWorkspaceChangeStore(db: ControlDatabase): WorkspaceChangeStore {
  return {
    async list(scope, { limit, after }) {
      /** One of the two index ranges a page reads, newest first, at most `limit` rows. */
      const range = (project: RawBuilder<unknown>) =>
        sql`SELECT id, created_at, kind, detail, by_kind, by_id FROM workspace_changes
           WHERE workspace_id = ${scope.workspaceId} AND project_id ${project}
             ${after === null ? sql`` : sql`AND (created_at, id) < (${after.at}, ${after.id})`}
           ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
      const results = await db.read(
        sql<WorkspaceChangeRow>`SELECT * FROM (${range(sql`= ${scope.projectId}`)})
           UNION ALL
           SELECT * FROM (${range(sql`IS NULL`)})
           ORDER BY created_at DESC, id DESC LIMIT ${limit}`.compile(db.compiler),
      );
      // A row this build cannot read is left out. The read still goes on after the last row it
      // read: both ranges hold no unread row newer than it.
      const last = results.length === limit ? results[results.length - 1]! : null;
      return {
        rows: results.map(toRecord).filter((c): c is WorkspaceChangeRecord => c !== null),
        stoppedAt: last === null ? null : { at: last.created_at, id: last.id },
      };
    },
  };
}
