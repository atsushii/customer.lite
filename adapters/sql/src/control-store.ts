// SPDX-License-Identifier: AGPL-3.0-only
import {
  isApiScope,
  type AdminOrganizationRecord,
  type ControlStore,
  type GrantRecord,
  type ProjectRef,
  type WorkspaceRole,
} from "@customer-lite/core";
import { sql, type RawBuilder } from "kysely";
import { isTrue, type ControlDatabase } from "./control-database";
import { isOrganizationAdmin } from "./organization-admins";

const GRANT_COLUMN_NAMES = [
  "id",
  "user_id",
  "client_id",
  "workspace_id",
  "project_id",
  "api_scopes",
  "created_at",
  "expires_at",
  "revoked_at",
  "last_used_at",
];
const GRANT_COLUMNS = sql.raw(GRANT_COLUMN_NAMES.join(", "));

/** D1 binds at most 100 parameters to one statement. */
const MAX_PARAMETERS = 100;

interface GrantRow {
  id: string;
  user_id: string;
  client_id: string;
  workspace_id: string;
  project_id: string;
  api_scopes: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

function toGrant(row: GrantRow): GrantRecord {
  return {
    id: row.id,
    userId: row.user_id,
    clientId: row.client_id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    // Written only by insertGrant, from scopes core checked; a value that is not a scope
    // (edited by hand, or from a later version) gives nothing.
    apiScopes: row.api_scopes.split(" ").filter(isApiScope),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
}

const toRef = (row: { id: string; workspace_id: string } | undefined): ProjectRef | null =>
  row ? { projectId: row.id, workspaceId: row.workspace_id } : null;

/**
 * The control plane's cross-project lookups (ADR 0008, ADR 0009), one set of statements for D1
 * and Postgres (ADR 0079, decision 14). Each read is one statement; each write is one conditional
 * statement, which D1's single writer runs atomically and Postgres runs in one SERIALIZABLE
 * transaction (decision 15).
 */
export function createControlStore(db: ControlDatabase): ControlStore {
  const { compiler, dialect } = db;
  const rows = <R>(statement: RawBuilder<R>) => db.read(statement.compile(compiler));
  const first = async <R>(statement: RawBuilder<R>) => (await rows(statement))[0];
  const write = (statement: RawBuilder<unknown>) => db.batch([statement.compile(compiler)]);

  /** The workspace's admins who may be mailed, the longest-standing first. */
  const verifiedAdminsOf = async (workspaceId: string) =>
    (
      await rows<{ id: string; email: string }>(
        sql`SELECT u.id, u.email FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ${workspaceId} AND m.role = 'admin'
           AND u.email_verified = ${dialect.booleanTrue}
         ORDER BY m.created_at, m.user_id`,
      )
    ).map(({ id, email }) => ({ id, email }));

  return {
    async findApiKey(keyHash) {
      const row = await first<{
        key_id: string;
        last_used_at: number | null;
        id: string;
        workspace_id: string;
      }>(
        sql`SELECT k.id AS key_id, k.last_used_at, p.id, p.workspace_id
           FROM api_keys k JOIN projects p ON p.id = k.project_id
           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL
           WHERE k.key_hash = ${keyHash} AND k.revoked_at IS NULL`,
      );
      return row
        ? {
            keyId: row.key_id,
            project: { projectId: row.id, workspaceId: row.workspace_id },
            lastUsedAt: row.last_used_at,
          }
        : null;
    },
    async recordApiKeyUse({ projectId, keyId, at, unlessUsedAfter }) {
      // One conditional statement: of the requests that read the same stale time, only the first
      // writes.
      await write(
        sql`UPDATE api_keys SET last_used_at = ${at}
           WHERE id = ${keyId} AND project_id = ${projectId} AND revoked_at IS NULL
             AND (last_used_at IS NULL OR last_used_at <= ${unlessUsedAfter})`,
      );
    },
    async findProject(projectId) {
      return toRef(
        await first<{ id: string; workspace_id: string }>(
          sql`SELECT p.id, p.workspace_id FROM projects p
           JOIN workspaces w ON w.id = p.workspace_id AND w.purge_started_at IS NULL
           WHERE p.id = ${projectId}`,
        ),
      );
    },
    async findOpenProject(projectId) {
      return toRef(
        await first<{ id: string; workspace_id: string }>(
          sql`SELECT p.id, p.workspace_id FROM projects p
           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL
           WHERE p.id = ${projectId}`,
        ),
      );
    },
    async adminAddressesOf(workspaceId) {
      return (await verifiedAdminsOf(workspaceId)).map(({ email }) => email);
    },
    async organizationAdminAddressesOf(organizationId) {
      const found = await rows<{ email: string }>(
        sql`SELECT u.email FROM organization_admins a JOIN users u ON u.id = a.user_id
           WHERE a.organization_id = ${organizationId} AND u.email_verified = ${dialect.booleanTrue}
           ORDER BY a.created_at, a.user_id`,
      );
      return found.map((r) => r.email);
    },
    async approversOf(workspaceId) {
      return verifiedAdminsOf(workspaceId);
    },
    async sendApprovalRequired(workspaceId) {
      const row = await first<{ send_approval_required: number }>(
        sql`SELECT send_approval_required FROM workspaces WHERE id = ${workspaceId}`,
      );
      return row?.send_approval_required === 1;
    },
    async findUser(userId) {
      const row = await first<{ id: string; email: string; email_verified: unknown }>(
        sql`SELECT id, email, email_verified FROM users WHERE id = ${userId}`,
      );
      return row
        ? { id: row.id, email: row.email, emailVerified: isTrue(row.email_verified) }
        : null;
    },
    async findMembershipRole(workspaceId, userId) {
      const row = await first<{ role: WorkspaceRole }>(
        sql`SELECT m.role FROM memberships m
           JOIN workspaces w ON w.id = m.workspace_id AND w.closed_at IS NULL
           WHERE m.workspace_id = ${workspaceId} AND m.user_id = ${userId}`,
      );
      return row?.role ?? null;
    },
    async isOrganizationAdmin(organizationId, userId) {
      const row = await first<{ found: unknown }>(
        sql`SELECT ${isOrganizationAdmin(organizationId, userId)} AS found`,
      );
      return isTrue(row?.found);
    },
    async adminOrganizationsOf(userId) {
      // One read: the user's organizations, each with its workspaces (none for one whose last
      // workspace was purged), oldest first.
      const found = await rows<{
        id: string;
        organization_name: string;
        created_at: number;
        workspace_id: string | null;
        workspace_name: string | null;
        closed_at: number | null;
      }>(
        sql`SELECT o.id, o.name AS organization_name, o.created_at, w.id AS workspace_id,
                  w.name AS workspace_name,
                  w.closed_at
           FROM organization_admins a
           JOIN organizations o ON o.id = a.organization_id
           LEFT JOIN organization_workspaces ow ON ow.organization_id = o.id
           LEFT JOIN workspaces w ON w.id = ow.workspace_id
           WHERE a.user_id = ${userId}
           ORDER BY o.created_at, o.id, w.created_at, w.id`,
      );
      const organizations = new Map<string, AdminOrganizationRecord>();
      for (const row of found) {
        let organization = organizations.get(row.id);
        if (organization === undefined) {
          organization = {
            id: row.id,
            name: row.organization_name,
            createdAt: row.created_at,
            workspaces: [],
          };
          organizations.set(row.id, organization);
        }
        if (row.workspace_id !== null) {
          organization.workspaces.push({
            id: row.workspace_id,
            name: row.workspace_name ?? "",
            closed: row.closed_at !== null,
          });
        }
      }
      return [...organizations.values()];
    },
    async findProjectRole(projectId, userId) {
      // One read: an unknown project and one outside the user's workspaces cost the same.
      const row = await first<{ id: string; workspace_id: string; role: WorkspaceRole }>(
        sql`SELECT p.id, p.workspace_id, m.role FROM projects p
           JOIN memberships m ON m.workspace_id = p.workspace_id AND m.user_id = ${userId}
           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL
           WHERE p.id = ${projectId}`,
      );
      return row ? { project: toRef(row)!, role: row.role } : null;
    },
    async insertGrant(grant) {
      await write(
        sql`INSERT INTO mcp_grants (id, user_id, client_id, workspace_id, project_id, api_scopes,
             created_at, expires_at, revoked_at, last_used_at)
           VALUES (${grant.id}, ${grant.userId}, ${grant.clientId}, ${grant.workspaceId},
             ${grant.projectId}, ${grant.apiScopes.join(" ")}, ${grant.createdAt},
             ${grant.expiresAt}, ${grant.revokedAt}, ${grant.lastUsedAt})`,
      );
    },
    async findGrant(grantId) {
      const row = await first<GrantRow>(
        sql`SELECT ${GRANT_COLUMNS} FROM mcp_grants WHERE id = ${grantId}`,
      );
      return row ? toGrant(row) : null;
    },
    async findGrants(grantIds) {
      const found: GrantRecord[] = [];
      for (let i = 0; i < grantIds.length; i += MAX_PARAMETERS) {
        const ids = grantIds.slice(i, i + MAX_PARAMETERS);
        const chunk = await rows<GrantRow>(
          sql`SELECT ${GRANT_COLUMNS} FROM mcp_grants WHERE id IN (${sql.join(ids)})`,
        );
        found.push(...chunk.map(toGrant));
      }
      return found;
    },
    async endGrant(grantId, at) {
      await write(
        sql`UPDATE mcp_grants SET revoked_at = ${at} WHERE id = ${grantId} AND revoked_at IS NULL`,
      );
    },
    async listMemberGrants(actor, at) {
      // The membership in the join: a grant whose user left its workspace is not theirs to use.
      const found = await rows<GrantRow & { workspace_name: string }>(
        sql`SELECT ${sql.raw(GRANT_COLUMN_NAMES.map((c) => `g.${c}`).join(", "))}, w.name AS workspace_name
           FROM mcp_grants g
           JOIN memberships m ON m.workspace_id = g.workspace_id AND m.user_id = g.user_id
           JOIN workspaces w ON w.id = g.workspace_id AND w.closed_at IS NULL
           WHERE g.user_id = ${actor.userId} AND g.revoked_at IS NULL AND g.expires_at > ${at}
           ORDER BY g.created_at DESC, g.id DESC`,
      );
      return found.map((row) => ({ ...toGrant(row), workspaceName: row.workspace_name }));
    },
    async recordGrantUse(grantId, at, usedSince) {
      await write(
        sql`UPDATE mcp_grants SET last_used_at = ${at}
           WHERE id = ${grantId} AND (last_used_at IS NULL OR last_used_at < ${usedSince})`,
      );
    },
  };
}
