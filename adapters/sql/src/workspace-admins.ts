// SPDX-License-Identifier: AGPL-3.0-only
import { sql, type Expression, type RawBuilder } from "kysely";

/** An operand of the shared conditions: a string is a bound value, never SQL; a column is an expression such as `sql.ref`. */
export type Operand = Expression<unknown> | string;

/**
 * The SQL condition that `user` is an admin of `workspace` (ADR 0041): the acting admin, checked
 * again in the statement that writes, which the workspace and invitation stores share.
 */
export const isWorkspaceAdmin = (workspace: Operand, user: Operand): RawBuilder<unknown> =>
  sql`EXISTS (SELECT 1 FROM memberships
    WHERE workspace_id = ${workspace} AND user_id = ${user} AND role = 'admin')`;
