// SPDX-License-Identifier: AGPL-3.0-only
import type { ChangeStamp, WorkspaceChangeDetail } from "@customer-lite/core";
import { sql, type Expression, type RawBuilder } from "kysely";
import type { Operand } from "./workspace-admins";

/** What a write records as its workspace change (ADR 0057), as SQL over the write's source rows. */
interface ChangeColumns {
  workspace: Expression<unknown>;
  project: Expression<unknown>;
  kind: WorkspaceChangeDetail["kind"];
  detail: RawBuilder<string>;
  /** The acting user: a bound ID, or the column of the source rows that holds it. */
  user: Operand;
}

/**
 * The statement that appends a write's workspace change, to run first in the write's batch: an
 * `INSERT … SELECT` whose `source`, the `FROM` or `WHERE` after the `SELECT`, is the write's own
 * guard, so the change is recorded exactly when the write changes a row.
 */
export const insertWorkspaceChange = (
  change: ChangeStamp,
  { workspace, project, kind, detail, user }: ChangeColumns,
  source: RawBuilder<unknown>,
) =>
  sql`INSERT INTO workspace_changes
       (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)
     SELECT ${workspace}, ${project}, ${change.id}, ${change.createdAt}, ${sql.lit(kind)}, ${detail}, 'user', ${user}
     ${source}`;
