// SPDX-License-Identifier: AGPL-3.0-only
import type { PurgeStart, WorkspacePurgeStore } from "@customer-lite/core";
import { sql, type CompiledQuery, type RawBuilder } from "kysely";
import { firstRow, type ControlDatabase } from "./control-database";
import { CLAIM_HOLDING } from "./sending-domain-statuses";

/**
 * How ADR 0064's purge covers each control-plane table that names a workspace, a project, or a
 * user. Every key but `keptWithOrganization` and `withUser` builds the statements below;
 * `keptWithOrganization` names what the purge keeps, and `withUser` what cascades from deleting a
 * user.
 * The schema walk test fails on a table with such a column that it does not list, on a `withUser`
 * table without its cascade, and on a reference to a user that `userReferences` does not handle.
 */
export const CONTROL_PLANE_PURGE = {
  /** Their rows of the workspace's MCP grants (`reference_id`), deleted before the grants. */
  byGrant: ["oauth_access_tokens", "oauth_refresh_tokens", "oauth_consents"],
  /** Their rows of the workspace's projects. */
  byProject: ["api_keys"],
  /** Their rows of the workspace, deleted in this order. */
  byWorkspace: [
    "mcp_grants",
    // Jobs before the domains they name; the alert outbox goes unraised or not (ADR 0039).
    "provisioning_jobs",
    "provisioning_alerts",
    "sending_domains",
    "memberships",
    "invitations",
    "workspace_changes",
    // Unread since migration 0017, until a later migration drops it.
    "workspace_allowance_changes",
    "organization_workspaces",
  ],
  /**
   * Rows of the workspace's organization, which outlives it (ADR 0068): the purge deletes none of
   * them, and only sets to null the references to a member it deletes.
   */
  keptWithOrganization: [
    // Credits stay with the organization until they expire (ADR 0068, amendment of 2026-11-29).
    "credit_grants",
    "credit_checkouts",
    "organization_admins",
    "subscription_checkouts",
    "subscription_upgrade_quotes",
    "organization_billing_history",
  ],
  /** The workspace's projects, then the workspace, by these columns, after every row that references them. */
  workspace: { projects: "workspace_id", workspaces: "id" },
  /**
   * Deleted with a member left with no membership: the user's row, and what references it with
   * `ON DELETE CASCADE` (sign-in rows, OAuth clients, tokens, and consents, and the Terms the
   * user accepted, ADR 0071).
   */
  withUser: [
    "users",
    "sessions",
    "accounts",
    "terms_acceptances",
    "oauth_clients",
    "oauth_access_tokens",
    "oauth_refresh_tokens",
    "oauth_consents",
  ],
  /**
   * Rows outside the user's cascades that name a member about to be deleted: in other workspaces,
   * its ended grants go and `created_by` and an invitation's `invited_by` become null, as does the
   * user who started an organization's billing action; a membership of a workspace or of an
   * organization's admins keeps the user (ADR 0068, ADR 0070).
   */
  userReferences: {
    deleted: { mcp_grants: "user_id" },
    nulled: {
      api_keys: "created_by",
      workspaces: "created_by",
      invitations: "invited_by",
      subscription_checkouts: "user_id",
      subscription_upgrade_quotes: "user_id",
      organization_billing_history: "user_id",
    },
    keepsUser: { memberships: "user_id", organization_admins: "user_id" },
  },
} as const;

/**
 * The tables the purge writes that only cloud mode uses: the Postgres control schema leaves them
 * out (ADR 0079, decision 5), so its purge skips them. A test holds this list to the tables the
 * schema-parity test excludes.
 */
export const CLOUD_MODE_PURGE_TABLES: readonly string[] = [
  "workspace_allowance_changes",
  "subscription_checkouts",
  "subscription_upgrade_quotes",
  "organization_billing_history",
];

/** Which tables the control schema holds: every one D1's has, or not those only cloud mode uses. */
export interface PurgeSchema {
  readonly cloudModeTables: boolean;
}

/**
 * The control plane's part of the purge (ADR 0064), one set of statements for D1 and Postgres
 * (ADR 0079, decision 14). The deletion is one batch: one D1 batch, or one SERIALIZABLE
 * transaction on Postgres (decision 15).
 */
export function createWorkspacePurgeStore(
  db: ControlDatabase,
  schema: PurgeSchema,
): WorkspacePurgeStore {
  const { compiler, dialect } = db;
  const compile = (statement: RawBuilder<unknown>) => statement.compile(compiler);
  const rows = <R>(statement: RawBuilder<R>) => db.read(statement.compile(compiler));
  const present = (table: string) =>
    schema.cloudModeTables || !CLOUD_MODE_PURGE_TABLES.includes(table);

  return {
    async startPurge(workspaceId, at, closedBefore): Promise<PurgeStart> {
      // One conditional statement: with reopen's `purge_started_at IS NULL`, only one succeeds.
      const [started] = await db.batch([
        compile(sql`UPDATE workspaces SET purge_started_at = COALESCE(purge_started_at, ${at})
          WHERE id = ${workspaceId} AND closed_at IS NOT NULL
            AND (purge_started_at IS NOT NULL OR closed_at <= ${closedBefore})
          RETURNING purge_started_at`),
      ]);
      const start = firstRow<{ purge_started_at: number }>(started);
      if (start !== undefined)
        return { outcome: "started", purgeStartedAt: start.purge_started_at };
      const [row] = await rows<{ closed_at: number | null }>(
        sql`SELECT closed_at FROM workspaces WHERE id = ${workspaceId}`,
      );
      if (row === undefined) return { outcome: "not_found" };
      return row.closed_at === null
        ? { outcome: "not_closed" }
        : { outcome: "in_grace_period", closedAt: row.closed_at };
    },

    async providerSetupOf(workspaceId) {
      const [workspace, domains] = await db.batch([
        compile(sql`SELECT provider_tenant FROM workspaces WHERE id = ${workspaceId}`),
        compile(sql`SELECT domain FROM sending_domains
          WHERE workspace_id = ${workspaceId} AND status IN ${CLAIM_HOLDING}
          ORDER BY domain`),
      ]);
      const row = firstRow<{ provider_tenant: string | null }>(workspace);
      if (row === undefined) return null;
      return {
        providerTenant: row.provider_tenant,
        sendingDomains: (domains?.rows as { domain: string }[]).map((d) => d.domain),
      };
    },

    async deleteWorkspace(workspaceId) {
      const [workspace, memberRows] = await db.batch([
        compile(sql`SELECT purge_started_at FROM workspaces WHERE id = ${workspaceId}`),
        compile(
          sql`SELECT user_id FROM memberships WHERE workspace_id = ${workspaceId} ORDER BY user_id`,
        ),
      ]);
      const row = firstRow<{ purge_started_at: number | null }>(workspace);
      if (row === undefined) return;
      // Only a workspace whose purge has started is deleted, whoever calls this.
      if (row.purge_started_at === null) throw new Error("the workspace's purge has not started");
      const members = memberRows?.rows as { user_id: string }[];
      const statements: CompiledQuery[] = [];
      const run = (statement: RawBuilder<unknown>) => statements.push(compile(statement));
      for (const table of CONTROL_PLANE_PURGE.byGrant.filter(present)) {
        run(sql`DELETE FROM ${sql.table(table)}
          WHERE reference_id IN (SELECT id FROM mcp_grants WHERE workspace_id = ${workspaceId})`);
      }
      for (const table of CONTROL_PLANE_PURGE.byProject.filter(present)) {
        run(sql`DELETE FROM ${sql.table(table)}
          WHERE project_id IN (SELECT id FROM projects WHERE workspace_id = ${workspaceId})`);
      }
      for (const table of CONTROL_PLANE_PURGE.byWorkspace.filter(present)) {
        run(sql`DELETE FROM ${sql.table(table)} WHERE workspace_id = ${workspaceId}`);
      }
      for (const [table, column] of Object.entries(CONTROL_PLANE_PURGE.workspace)) {
        run(sql`DELETE FROM ${sql.table(table)} WHERE ${sql.ref(column)} = ${workspaceId}`);
      }
      // Each member is deleted only if no membership remains when the batch runs, so one added
      // elsewhere meanwhile keeps the user; what references the user goes first, the rest cascades.
      const { deleted, nulled, keepsUser } = CONTROL_PLANE_PURGE.userReferences;
      if (members.length > 0) {
        // One statement per table for all the members, whatever their number: the members' IDs
        // as JSON, and a member keeps every row while a membership remains.
        const ids = JSON.stringify(members.map((m) => m.user_id));
        const leaver = (column: string) =>
          sql`${sql.ref(column)} IN (SELECT value FROM ${dialect.jsonTextElements(sql`${ids}`)}) AND ${sql.join(
            Object.entries(keepsUser).map(
              ([table, kept]) =>
                sql`NOT EXISTS (SELECT 1 FROM ${sql.table(table)} k WHERE ${sql.ref(`k.${kept}`)} = ${sql.ref(column)})`,
            ),
            sql` AND `,
          )}`;
        for (const [table, column] of Object.entries(deleted).filter(([t]) => present(t))) {
          run(sql`DELETE FROM ${sql.table(table)} WHERE ${leaver(`${table}.${column}`)}`);
        }
        for (const [table, column] of Object.entries(nulled).filter(([t]) => present(t))) {
          run(
            sql`UPDATE ${sql.table(table)} SET ${sql.ref(column)} = NULL WHERE ${leaver(`${table}.${column}`)}`,
          );
        }
        run(sql`DELETE FROM users WHERE ${leaver("users.id")}`);
      }
      await db.batch(statements);
    },
  };
}
