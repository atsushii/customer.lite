// SPDX-License-Identifier: AGPL-3.0-only
import type {
  MemberRecord,
  MemberWorkspaceRecord,
  ProjectRecord,
  WorkspaceRecord,
  WorkspaceRole,
  WorkspaceStore,
} from "@customer-lite/core";
import { sql, type RawBuilder } from "kysely";
import { firstRow, isTrue, type ControlDatabase, type StatementResult } from "./control-database";
import { isOrganizationAdmin } from "./organization-admins";
import type { StoreDialect } from "./store-dialect";
import { isWorkspaceAdmin, type Operand } from "./workspace-admins";
import { insertWorkspaceChange } from "./workspace-change-insert";

interface WorkspaceRow {
  id: string;
  name: string;
  created_at: number;
  send_approval_required: number;
}

type MemberWorkspaceRow = WorkspaceRow & { role: WorkspaceRole };

/**
 * A workspace found by its creator's idempotency key, with the creator's role in
 * it and its oldest project, if any.
 */
type KeyedWorkspaceRow = WorkspaceRow & {
  role: WorkspaceRole | null;
  project_id: string | null;
  project_created_at: number | null;
  organization_id: string | null;
};

interface ProjectRow {
  id: string;
  created_at: number;
}

interface MemberRow {
  user_id: string;
  email: string;
  role: WorkspaceRole;
  created_at: number;
}

const toWorkspaceRecord = (row: WorkspaceRow): WorkspaceRecord => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at,
  sendApprovalRequired: row.send_approval_required === 1,
});

const toRecord = (row: MemberWorkspaceRow): MemberWorkspaceRecord => ({
  ...toWorkspaceRecord(row),
  role: row.role,
});

const toProjectRecord = (row: ProjectRow): ProjectRecord => ({
  id: row.id,
  createdAt: row.created_at,
});

const toMemberRecord = (row: MemberRow): MemberRecord => ({
  userId: row.user_id,
  email: row.email,
  role: row.role,
  createdAt: row.created_at,
});

const WORKSPACE_COLUMNS = sql.raw("w.id, w.name, w.created_at, w.send_approval_required");

const SELECT_MEMBER = sql`SELECT m.user_id, u.email, m.role, m.created_at
  FROM memberships m JOIN users u ON u.id = m.user_id`;

/**
 * The last-admin rule of ADR 0041, for the membership row a statement demotes or removes in
 * `workspace`: it is not an admin's, or another admin remains. D1 runs one statement at a time,
 * so two admins demoting or removing each other at once leave one of them; on Postgres the
 * statement runs in a `SERIALIZABLE` transaction (ADR 0079, decision 15), which fails one of the
 * two.
 */
const anotherAdminRemains = (workspace: string) =>
  sql`(role <> 'admin'
    OR (SELECT count(*) FROM memberships WHERE workspace_id = ${workspace} AND role = 'admin') > 1)`;

/**
 * True while `user` is an installation admin: they signed in with a verified address that
 * `list`, a JSON array of `ADMIN_EMAILS` in normal form, names.
 */
const isInstallationAdmin = (dialect: StoreDialect, user: Operand, list: string) =>
  sql`EXISTS (SELECT 1 FROM users
    WHERE id = ${user} AND email_verified = ${dialect.booleanTrue}
      AND email IN (SELECT value FROM ${dialect.jsonTextElements(sql`${list}`)}))`;

const changed = (result: StatementResult | undefined) => (result?.changes ?? 0) > 0;

const actorIsAdmin = (result: StatementResult | undefined) =>
  firstRow<{ role: WorkspaceRole }>(result)?.role === "admin";

const isListed = (result: StatementResult | undefined) =>
  isTrue(firstRow<{ listed: unknown }>(result)?.listed);

/**
 * The control plane's workspaces and memberships (ADR 0041), one set of statements for D1 and
 * Postgres (ADR 0079, decision 14). Creating a workspace is one batch: the workspace, its admins,
 * its one project, and its organization (ADR 0068), new or the existing one it joins, are written
 * together or not at all. The cap, the idempotency key, the creator's admin row in an existing
 * organization, and the insert are one conditional statement. Each member write is one batch
 * too: the workspace change it records (ADR 0057), the conditional write, then reads that say why
 * it changed nothing. D1 runs a batch as one transaction and each statement atomically, as its
 * single writer; Postgres runs it as one SERIALIZABLE transaction (decision 15), which keeps the
 * conditions, the cap and the last-admin rule among them, under concurrent writes.
 */
export function createWorkspaceStore(db: ControlDatabase): WorkspaceStore {
  const { compiler, dialect } = db;
  const compile = (statement: RawBuilder<unknown>) => statement.compile(compiler);
  const rows = <R>(statement: RawBuilder<R>) => db.read(statement.compile(compiler));
  const first = async <R>(statement: RawBuilder<R>) => (await rows(statement))[0];
  const write = (statement: RawBuilder<unknown>) => db.batch([compile(statement)]);

  const installationAdmin = (user: Operand, admins: string) =>
    isInstallationAdmin(dialect, user, admins);
  const selectRole = (workspaceId: string, userId: string) =>
    compile(
      sql`SELECT role FROM memberships WHERE workspace_id = ${workspaceId} AND user_id = ${userId}`,
    );
  const selectInstallationAdmin = (userId: string, admins: string) =>
    compile(sql`SELECT ${installationAdmin(userId, admins)} AS listed`);
  const selectWorkspace = (workspaceId: string) =>
    compile(sql`SELECT ${WORKSPACE_COLUMNS} FROM workspaces w WHERE w.id = ${workspaceId}`);
  const selectMember = (workspaceId: string, userId: string) =>
    compile(sql`${SELECT_MEMBER} WHERE m.workspace_id = ${workspaceId} AND m.user_id = ${userId}`);

  return {
    async create(actor, workspace, maxPerUser, installationAdmins) {
      const { id, name, createdAt, idempotencyKey, projectId, organization } = workspace;
      const isNew = organization.kind === "new";
      const creator = actor.userId;
      /** Holds only for the workspace this batch inserted: a replay or a capped creator inserted no row with this ID and creator. */
      const insertedHere = sql`EXISTS (SELECT 1 FROM workspaces WHERE id = ${id} AND created_by = ${creator})`;
      // The organization rows (ADR 0068): a new organization, named after the workspace, with the
      // creator as its only admin, or only the link to an existing one, whose admins and name
      // stay as they are.
      const link = sql`INSERT INTO organization_workspaces (workspace_id, organization_id) SELECT ${id}, ${organization.id}`;
      const organizationInserts = isNew
        ? [
            sql`INSERT INTO organizations (id, created_at, name) SELECT ${organization.id}, ${createdAt}, (SELECT name FROM workspaces WHERE id = ${id})`,
            link,
            sql`INSERT INTO organization_admins (organization_id, user_id, created_at) SELECT ${organization.id}, ${creator}, ${createdAt}`,
          ]
        : [link];
      const [inserted] = await db.batch([
        compile(
          sql`INSERT INTO workspaces (id, name, created_by, create_idempotency_key, created_at)
             SELECT ${id}, ${name}, ${creator}, ${idempotencyKey}, ${createdAt}
             WHERE (SELECT count(*) FROM workspaces WHERE created_by = ${creator}) < ${maxPerUser}
               AND NOT EXISTS (
                 SELECT 1 FROM workspaces WHERE created_by = ${creator} AND create_idempotency_key = ${idempotencyKey}
               )
               AND (${isNew ? 1 : 0} = 1 OR ${isOrganizationAdmin(organization.id, creator)})`,
        ),
        compile(
          sql`INSERT INTO memberships (workspace_id, user_id, role, created_at)
             SELECT ${id}, ${creator}, 'admin', ${createdAt}
             WHERE ${insertedHere}`,
        ),
        // The installation admins, unless the creator is one: they already have their row.
        compile(
          sql`INSERT INTO memberships (workspace_id, user_id, role, created_at)
             SELECT ${id}, u.id, 'admin', ${createdAt} FROM users u
             WHERE ${installationAdmin(sql.ref("u.id"), JSON.stringify(installationAdmins))}
               AND ${insertedHere}
             ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        ),
        // The workspace's one project. A workspace this batch inserted has no project yet, so the
        // one-project rule needs no check here.
        compile(
          sql`INSERT INTO projects (id, workspace_id, created_at)
             SELECT ${projectId}, ${id}, ${createdAt}
             WHERE ${insertedHere}`,
        ),
        ...organizationInserts.map((insert) => compile(sql`${insert} WHERE ${insertedHere}`)),
      ]);
      if (changed(inserted)) {
        return {
          status: "created",
          workspace: { id, name, role: "admin", createdAt, sendApprovalRequired: false },
          project: { id: projectId, createdAt },
          organizationId: organization.id,
        };
      }
      if (idempotencyKey !== null) {
        // Found by its creator and key alone: the creator may have been removed since. A closed
        // workspace (ADR 0064) answers as one the creator is no longer in, so a replay reaches
        // nothing of it.
        const earlier = await first<KeyedWorkspaceRow>(
          sql`SELECT ${WORKSPACE_COLUMNS}, m.role,
                    p.id AS project_id, p.created_at AS project_created_at, ow.organization_id
             FROM workspaces w
             LEFT JOIN memberships m
               ON m.workspace_id = w.id AND m.user_id = ${creator} AND w.closed_at IS NULL
             LEFT JOIN projects p ON p.id = (
               SELECT id FROM projects WHERE workspace_id = w.id ORDER BY created_at, id LIMIT 1
             )
             LEFT JOIN organization_workspaces ow ON ow.workspace_id = w.id
             WHERE w.created_by = ${creator} AND w.create_idempotency_key = ${idempotencyKey}`,
        );
        if (earlier !== undefined) {
          const project =
            earlier.project_id === null || earlier.project_created_at === null
              ? null
              : { id: earlier.project_id, createdAt: earlier.project_created_at };
          return {
            status: "duplicate",
            workspace: toWorkspaceRecord(earlier),
            callerRole: earlier.role,
            project,
            organizationId: earlier.organization_id,
          };
        }
      }
      if (!isNew) {
        // Only says why nothing was written; the insert's condition is what authorizes.
        const admin = await first<{ found: unknown }>(
          sql`SELECT ${isOrganizationAdmin(organization.id, creator)} AS found`,
        );
        if (!isTrue(admin?.found)) return { status: "organization_not_found" };
      }
      return { status: "limit_reached" };
    },

    async listForActor(actor) {
      const found = await rows<MemberWorkspaceRow>(
        sql`SELECT ${WORKSPACE_COLUMNS}, m.role FROM memberships m
           JOIN workspaces w ON w.id = m.workspace_id
           WHERE m.user_id = ${actor.userId} AND w.closed_at IS NULL ORDER BY w.created_at, w.id`,
      );
      return found.map(toRecord);
    },

    async get(scope) {
      const [row] = await db.read<WorkspaceRow>(selectWorkspace(scope.workspaceId));
      return row === undefined ? null : toWorkspaceRecord(row);
    },

    async setSendApprovalRequired(scope, required, change) {
      const { workspaceId, userId } = scope;
      const flag = required ? 1 : 0;
      // Both writes are guarded alike, and the change is inserted before the update, while the
      // guard still sees the value before it.
      const changesValue = sql`id = ${workspaceId} AND send_approval_required <> ${flag} AND ${isWorkspaceAdmin(workspaceId, userId)}`;
      const [, , workspace, actor] = await db.batch([
        compile(
          insertWorkspaceChange(
            change,
            {
              workspace: sql`${workspaceId}`,
              project: sql`NULL`,
              kind: "send_approval_setting_changed",
              detail: dialect.jsonObjectOfFlag("required", sql`${flag}`),
              user: userId,
            },
            sql`FROM workspaces WHERE ${changesValue}`,
          ),
        ),
        compile(sql`UPDATE workspaces SET send_approval_required = ${flag} WHERE ${changesValue}`),
        selectWorkspace(workspaceId),
        selectRole(workspaceId, userId),
      ]);
      // An admin's membership means the workspace exists.
      if (!actorIsAdmin(actor)) return { status: "actor_not_admin" };
      return {
        status: "updated",
        workspace: toWorkspaceRecord(firstRow<WorkspaceRow>(workspace)!),
      };
    },

    async listMembers(scope) {
      const found = await rows<MemberRow>(
        sql`${SELECT_MEMBER} WHERE m.workspace_id = ${scope.workspaceId} ORDER BY m.created_at, m.user_id`,
      );
      return found.map(toMemberRecord);
    },

    // The acting-admin check, the one-project rule, and the insert are one conditional
    // statement in one transaction, so concurrent calls create at most one project and the key is
    // looked up in the same snapshot. The insert needs no check of the key: while a workspace has
    // one project, the one-project rule already refuses a second, and the UNIQUE index on
    // (workspace_id, create_idempotency_key) is what guards a repeated key once a workspace may
    // have several.
    async createProject(scope, { id, createdAt, idempotencyKey }) {
      const { workspaceId, userId } = scope;
      const [inserted, keyed, actor] = await db.batch([
        compile(
          sql`INSERT INTO projects (id, workspace_id, create_idempotency_key, created_at)
             SELECT ${id}, ${workspaceId}, ${idempotencyKey}, ${createdAt}
             WHERE ${isWorkspaceAdmin(workspaceId, userId)}
               AND NOT EXISTS (SELECT 1 FROM projects WHERE workspace_id = ${workspaceId})`,
        ),
        // A null key matches no row.
        compile(
          sql`SELECT id, created_at FROM projects WHERE workspace_id = ${workspaceId} AND create_idempotency_key = ${idempotencyKey}`,
        ),
        selectRole(workspaceId, userId),
      ]);
      if (changed(inserted)) return { status: "created", project: { id, createdAt } };
      if (!actorIsAdmin(actor)) return { status: "actor_not_admin" };
      const row = firstRow<ProjectRow>(keyed);
      return row === undefined
        ? { status: "has_project" }
        : { status: "duplicate", project: toProjectRecord(row) };
    },

    async listProjects(scope) {
      const found = await rows<ProjectRow>(
        sql`SELECT id, created_at FROM projects WHERE workspace_id = ${scope.workspaceId} ORDER BY created_at, id`,
      );
      return found.map(toProjectRecord);
    },

    // The change and the write are built from one guard, and the change goes first, adding that
    // the write changes the row (a role other than the new one), because D1 counts the rows an
    // update matches, not those it changed: setting a member's role to the one they have still
    // answers `updated` and records nothing.
    async addMember(scope, { email, role, createdAt }, change) {
      const { workspaceId, userId } = scope;
      const addsMember = sql`FROM users u
        WHERE u.email = ${email} AND ${isWorkspaceAdmin(workspaceId, userId)}
          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ${workspaceId} AND user_id = u.id)`;
      const [, inserted, , member, actor] = await db.batch([
        compile(
          insertWorkspaceChange(
            change,
            {
              workspace: sql`${workspaceId}`,
              project: sql`NULL`,
              kind: "member_added",
              detail: dialect.jsonObjectOfText([
                ["userId", sql.ref("u.id")],
                ["role", sql`${role}`],
              ]),
              user: userId,
            },
            addsMember,
          ),
        ),
        // The guard already leaves out a member; the conflict clause keeps it so on any backend.
        compile(
          sql`INSERT INTO memberships (workspace_id, user_id, role, created_at)
             SELECT ${workspaceId}, u.id, ${role}, ${createdAt} ${addsMember}
             ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        ),
        // ADR 0070: a pending invitation to the added address ends with the add, found by the
        // change the add recorded above, so accepting it later makes no membership of its own.
        compile(
          sql`UPDATE invitations SET revoked_at = ${change.createdAt}
             WHERE workspace_id = ${workspaceId} AND email = ${email} AND accepted_at IS NULL AND revoked_at IS NULL
               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ${change.id})`,
        ),
        compile(sql`${SELECT_MEMBER} WHERE m.workspace_id = ${workspaceId} AND u.email = ${email}`),
        selectRole(workspaceId, userId),
      ]);
      const row = firstRow<MemberRow>(member);
      // A row the write changed is there for the read that follows it in the batch.
      if (changed(inserted) && row !== undefined)
        return { status: "member", member: toMemberRecord(row) };
      if (!actorIsAdmin(actor)) return { status: "actor_not_admin" };
      return row === undefined
        ? { status: "user_not_found" }
        : { status: "member", member: toMemberRecord(row) };
    },

    async setMemberRole(scope, memberId, role, installationAdmins, change) {
      const { workspaceId, userId } = scope;
      const admins = JSON.stringify(installationAdmins);
      const setsRole = sql`workspace_id = ${workspaceId} AND user_id = ${memberId}
        AND (${role} = 'admin'
          OR (${anotherAdminRemains(workspaceId)} AND NOT ${installationAdmin(memberId, admins)}))
        AND ${isWorkspaceAdmin(workspaceId, userId)}`;
      const [, updated, member, actor, listed] = await db.batch([
        compile(
          insertWorkspaceChange(
            change,
            {
              workspace: sql`${workspaceId}`,
              project: sql`NULL`,
              kind: "member_role_changed",
              detail: dialect.jsonObjectOfText([
                ["userId", sql.ref("user_id")],
                ["role", sql`${role}`],
              ]),
              user: userId,
            },
            sql`FROM memberships WHERE ${setsRole} AND role <> ${role}`,
          ),
        ),
        compile(sql`UPDATE memberships SET role = ${role} WHERE ${setsRole}`),
        selectMember(workspaceId, memberId),
        selectRole(workspaceId, userId),
        selectInstallationAdmin(memberId, admins),
      ]);
      const row = firstRow<MemberRow>(member);
      if (changed(updated) && row !== undefined)
        return { status: "updated", member: toMemberRecord(row) };
      if (!actorIsAdmin(actor)) return { status: "actor_not_admin" };
      if (row === undefined) return { status: "not_found" };
      return { status: isListed(listed) ? "installation_admin" : "last_admin" };
    },

    async ensureInstallationAdminMemberships(userId, installationAdmins, createdAt) {
      // The conflict's WHERE leaves a row that is already admin unwritten, its join time
      // included. The SELECT's own WHERE keeps SQLite from reading ON CONFLICT as part of it.
      await write(
        sql`INSERT INTO memberships (workspace_id, user_id, role, created_at)
           SELECT w.id, ${userId}, 'admin', ${createdAt} FROM workspaces w
           WHERE ${installationAdmin(userId, JSON.stringify(installationAdmins))}
           ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'admin'
           WHERE ${dialect.conflictingRowColumn("memberships", "role")} <> 'admin'`,
      );
    },

    async removeInstallationAdminMemberships(userId, installationAdmins) {
      // A membership that is the only admin of a workspace with other members stays: the
      // last-admin rule holds even here.
      await write(
        sql`DELETE FROM memberships AS gone
           WHERE gone.user_id = ${userId} AND ${installationAdmin(userId, JSON.stringify(installationAdmins))}
             AND (gone.role <> 'admin'
               OR NOT EXISTS (SELECT 1 FROM memberships other
                 WHERE other.workspace_id = gone.workspace_id AND other.user_id <> ${userId}
                   AND other.role <> 'admin')
               OR EXISTS (SELECT 1 FROM memberships other
                 WHERE other.workspace_id = gone.workspace_id AND other.user_id <> ${userId}
                   AND other.role = 'admin'))`,
      );
    },

    async removeMember(scope, memberId, installationAdmins, change) {
      const { workspaceId, userId } = scope;
      const admins = JSON.stringify(installationAdmins);
      const removes = sql`workspace_id = ${workspaceId} AND user_id = ${memberId}
        AND ${anotherAdminRemains(workspaceId)}
        AND NOT ${installationAdmin(memberId, admins)}
        AND ${isWorkspaceAdmin(workspaceId, userId)}`;
      const [, deleted, , , member, actor, listed] = await db.batch([
        compile(
          insertWorkspaceChange(
            change,
            {
              workspace: sql`${workspaceId}`,
              project: sql`NULL`,
              kind: "member_removed",
              detail: dialect.jsonObjectOfText([["userId", sql.ref("user_id")]]),
              user: userId,
            },
            sql`FROM memberships WHERE ${removes}`,
          ),
        ),
        compile(sql`DELETE FROM memberships WHERE ${removes}`),
        // ADR 0070: a pending invitation to the removed address ends with the removal, found by
        // the change the removal recorded above, so a link they still hold does not undo it.
        compile(
          sql`UPDATE invitations SET revoked_at = ${change.createdAt}
             WHERE workspace_id = ${workspaceId} AND accepted_at IS NULL AND revoked_at IS NULL
               AND email = (SELECT email FROM users WHERE id = ${memberId})
               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ${change.id})`,
        ),
        // And its accepted invitation, which let the address sign in while a member (ADR 0070):
        // a later membership is not an invitation's.
        compile(
          sql`DELETE FROM invitations
             WHERE workspace_id = ${workspaceId} AND accepted_at IS NOT NULL
               AND email = (SELECT email FROM users WHERE id = ${memberId})
               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ${change.id})`,
        ),
        selectRole(workspaceId, memberId),
        selectRole(workspaceId, userId),
        selectInstallationAdmin(memberId, admins),
      ]);
      if (changed(deleted)) return { status: "removed" };
      if (!actorIsAdmin(actor)) return { status: "actor_not_admin" };
      if (firstRow<{ role: WorkspaceRole }>(member) === undefined) return { status: "not_found" };
      return { status: isListed(listed) ? "installation_admin" : "last_admin" };
    },

    async renameOrganization(scope, name) {
      // Conditional on the admin row, so an admin removed since the scope was minted writes
      // nothing, as a workspace added to the organization is.
      const [renamed] = await write(
        sql`UPDATE organizations SET name = ${name}
           WHERE id = ${scope.organizationId} AND ${isOrganizationAdmin(scope.organizationId, scope.userId)}`,
      );
      return changed(renamed) ? "renamed" : "not_found";
    },
  };
}
