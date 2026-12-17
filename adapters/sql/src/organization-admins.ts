// SPDX-License-Identifier: AGPL-3.0-only
import { sql, type RawBuilder } from "kysely";
import type { Operand } from "./workspace-admins";

/**
 * The SQL condition that `user` is an admin of `organization` (ADR 0068): a string is a bound
 * value, never SQL; a column is an expression such as `sql.ref`. The one rule that
 * `ControlStore.isOrganizationAdmin` reads and that a workspace created in an existing
 * organization, and an organization's rename, are conditional on.
 */
export const isOrganizationAdmin = (organization: Operand, user: Operand): RawBuilder<unknown> =>
  sql`EXISTS (SELECT 1 FROM organization_admins
    WHERE organization_id = ${organization} AND user_id = ${user})`;
