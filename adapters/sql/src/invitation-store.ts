// SPDX-License-Identifier: AGPL-3.0-only
import type {
  InvitationRecord,
  InvitationStore,
  MemberWorkspaceRecord,
  WorkspaceRole,
} from "@customer-lite/core";
import { sql, type RawBuilder } from "kysely";
import { firstRow, isTrue, type ControlDatabase, type StatementResult } from "./control-database";
import { isWorkspaceAdmin, type Operand } from "./workspace-admins";
import { insertWorkspaceChange } from "./workspace-change-insert";

interface InvitationRow {
  id: string;
  email: string;
  role: WorkspaceRole;
  invited_by: string | null;
  issued_at: number;
  expires_at: number;
}

const INVITATION_COLUMNS = sql.raw("id, email, role, invited_by, issued_at, expires_at");

const toRecord = (row: InvitationRow): InvitationRecord => ({
  id: row.id,
  email: row.email,
  role: row.role,
  invitedBy: row.invited_by,
  issuedAt: row.issued_at,
  expiresAt: row.expires_at,
});

/** An invitation found by its token, with what deciding an accept needs about the actor. */
interface TokenRow {
  id: string;
  workspace_id: string;
  email: string;
  expires_at: number;
  accepted_at: number | null;
  revoked_at: number | null;
  closed: unknown;
  /** Whether the inviter is still an admin of the workspace; false once deleted. */
  inviter_admin: unknown;
  /** The actor's address if verified, else null. */
  actor_email: string | null;
  /** The actor's role in the invitation's workspace, null if not a member. */
  actor_role: WorkspaceRole | null;
}

interface MemberWorkspaceRow {
  id: string;
  name: string;
  created_at: number;
  send_approval_required: number;
  role: WorkspaceRole;
}

const toMemberWorkspace = (row: MemberWorkspaceRow): MemberWorkspaceRecord => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at,
  sendApprovalRequired: row.send_approval_required === 1,
  role: row.role,
});

/** The workspace an invitation names, with the actor's role in it, while they are a member. */
const selectActorWorkspace = (tokenHash: string, userId: string) =>
  sql<MemberWorkspaceRow>`SELECT w.id, w.name, w.created_at, w.send_approval_required, m.role
    FROM workspaces w JOIN memberships m ON m.workspace_id = w.id AND m.user_id = ${userId}
    WHERE w.id = (SELECT workspace_id FROM invitations WHERE token_hash = ${tokenHash})`;

/** True while `email` is the address of a member of `workspace`. */
const isMemberAddress = (workspace: Operand, email: Operand) =>
  sql`EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${workspace} AND u.email = ${email})`;

const PENDING = sql`accepted_at IS NULL AND revoked_at IS NULL`;

interface IssueRefusalRow {
  admin: unknown;
  member: unknown;
  workspace_ok: unknown;
  user_ok: unknown;
  address_ok: unknown;
}

const changed = (result: StatementResult | undefined) => (result?.changes ?? 0) > 0;

/**
 * The control plane's invitations (ADR 0070), one set of statements for D1 and Postgres (ADR 0079,
 * decision 14). Each write is one batch: the conditional write and the workspace change it records
 * (ADR 0057), built from one guard, then the reads that say why it changed nothing. Revoking and
 * accepting record the change first, as the member writes do; issuing records it after, found by
 * the new token's hash, so that its limits never count it. D1 runs a batch as one transaction and
 * each statement atomically, as its single writer; Postgres runs it as one SERIALIZABLE
 * transaction (decision 15), which keeps the issue limits, counted in the write's own condition,
 * under concurrent issues.
 */
export function createInvitationStore(db: ControlDatabase): InvitationStore {
  const { compiler, dialect } = db;
  const compile = (statement: RawBuilder<unknown>) => statement.compile(compiler);
  const rows = <R>(statement: RawBuilder<R>) => db.read(statement.compile(compiler));

  /** True while `user` is verified and signed in with an address `list`, a JSON array, names. */
  const verifiedAndListed = (list: string | null) =>
    sql`email_verified = ${dialect.booleanTrue}
      AND email IN (SELECT value FROM ${dialect.jsonTextElements(sql`${list}`)})`;

  /**
   * The inviter of `invitation` (an alias of the invitations table) can still invite: an admin of
   * the workspace, and listed if `list`, a JSON array, restricts sign-in.
   */
  const inviterCanInvite = (invitation: string, list: string | null) => {
    const invitedBy = sql.ref(`${invitation}.invited_by`);
    return sql`(${isWorkspaceAdmin(sql.ref(`${invitation}.workspace_id`), invitedBy)}
      AND (${dialect.nullableText(list)} IS NULL OR EXISTS (SELECT 1 FROM users
        WHERE id = ${invitedBy} AND ${verifiedAndListed(list)})))`;
  };

  return {
    async issue(scope, invitation, limits, change) {
      const { workspaceId, userId } = scope;
      const { id, email, role, tokenHash, issuedAt, expiresAt } = invitation;
      const { since } = limits;
      // ADR 0070's issue limits. Each counts `invitation_issued` changes: the workspace's, the
      // user's in any workspace, and the workspace's of its invitations to the address.
      const workspaceUnderLimit = sql`((SELECT count(*) FROM workspace_changes
        WHERE workspace_id = ${workspaceId} AND project_id IS NULL AND kind = 'invitation_issued'
          AND created_at > ${since}) < ${limits.perWorkspace})`;
      const userUnderLimit = sql`((SELECT count(*) FROM workspace_changes
        WHERE by_kind = 'user' AND by_id = ${userId} AND kind = 'invitation_issued' AND created_at > ${since}) < ${limits.perUser})`;
      const addressUnderLimit = sql`((SELECT count(*) FROM workspace_changes
        WHERE workspace_id = ${workspaceId} AND project_id IS NULL AND kind = 'invitation_issued' AND created_at > ${since}
          AND ${dialect.jsonTextField(sql.ref("detail"), "invitationId")} IN
            (SELECT id FROM invitations WHERE workspace_id = ${workspaceId} AND email = ${email})) < ${limits.perAddress})`;
      // An admin of an open workspace: one closed mid-request (ADR 0064) answers as not an admin.
      const admin = sql`${isWorkspaceAdmin(workspaceId, userId)}
        AND EXISTS (SELECT 1 FROM workspaces WHERE id = ${workspaceId} AND closed_at IS NULL)`;
      const member = isMemberAddress(workspaceId, email);
      const issues = sql`${admin}
        AND NOT ${member}
        AND ${workspaceUnderLimit} AND ${userUnderLimit} AND ${addressUnderLimit}`;
      const pendingId = sql`(SELECT id FROM invitations WHERE workspace_id = ${workspaceId} AND email = ${email} AND ${PENDING})`;
      const [, , , issued, refusal] = await db.batch([
        // A re-issue: the pending invitation keeps its ID and gets everything else anew.
        compile(
          sql`UPDATE invitations
             SET role = ${role}, token_hash = ${tokenHash}, issued_at = ${issuedAt}, expires_at = ${expiresAt}, invited_by = ${userId}
             WHERE workspace_id = ${workspaceId} AND email = ${email} AND ${PENDING} AND ${issues}`,
        ),
        compile(
          sql`INSERT INTO invitations
               (id, workspace_id, email, role, token_hash, invited_by, issued_at, expires_at)
             SELECT ${id}, ${workspaceId}, ${email}, ${role}, ${tokenHash}, ${userId}, ${issuedAt}, ${expiresAt}
             WHERE ${issues} AND NOT EXISTS ${pendingId}`,
        ),
        // After the write, so the limits never count it: the new token's hash finds the one row
        // either statement wrote, and nothing when both refused.
        compile(
          insertWorkspaceChange(
            change,
            {
              workspace: sql.ref("workspace_id"),
              project: sql`NULL`,
              kind: "invitation_issued",
              detail: dialect.jsonObjectOfText([
                ["invitationId", sql.ref("id")],
                ["role", sql.ref("role")],
              ]),
              user: sql.ref("invited_by"),
            },
            sql`FROM invitations WHERE workspace_id = ${workspaceId} AND token_hash = ${tokenHash}`,
          ),
        ),
        compile(
          sql`SELECT ${INVITATION_COLUMNS} FROM invitations
             WHERE workspace_id = ${workspaceId} AND token_hash = ${tokenHash}`,
        ),
        // Why nothing was written, in the order the answer gives.
        compile(
          sql`SELECT ${admin} AS admin, ${member} AS member,
                    ${workspaceUnderLimit} AS workspace_ok, ${userUnderLimit} AS user_ok,
                    ${addressUnderLimit} AS address_ok`,
        ),
      ]);
      const row = firstRow<InvitationRow>(issued);
      if (row !== undefined) return { status: "issued", invitation: toRecord(row) };
      const why = firstRow<IssueRefusalRow>(refusal);
      if (!isTrue(why?.admin)) return { status: "actor_not_admin" };
      if (isTrue(why?.member)) return { status: "already_member" };
      if (!isTrue(why?.workspace_ok)) return { status: "rate_limited", limit: "workspace" };
      if (!isTrue(why?.user_ok)) return { status: "rate_limited", limit: "user" };
      if (!isTrue(why?.address_ok)) return { status: "rate_limited", limit: "address" };
      throw new Error("an invitation's issue changed nothing, and no refusal explains it");
    },

    async list(scope) {
      const found = await rows<InvitationRow>(
        sql`SELECT ${INVITATION_COLUMNS} FROM invitations
           WHERE workspace_id = ${scope.workspaceId} AND ${PENDING} ORDER BY issued_at, id`,
      );
      return found.map(toRecord);
    },

    async revoke(scope, invitationId, revokedAt, change) {
      const { workspaceId, userId } = scope;
      const revokes = sql`id = ${invitationId} AND workspace_id = ${workspaceId} AND ${PENDING} AND ${isWorkspaceAdmin(workspaceId, userId)}`;
      const [, revoked, actor] = await db.batch([
        compile(
          insertWorkspaceChange(
            change,
            {
              workspace: sql`${workspaceId}`,
              project: sql`NULL`,
              kind: "invitation_revoked",
              detail: dialect.jsonObjectOfText([["invitationId", sql.ref("id")]]),
              user: userId,
            },
            sql`FROM invitations WHERE ${revokes}`,
          ),
        ),
        compile(sql`UPDATE invitations SET revoked_at = ${revokedAt} WHERE ${revokes}`),
        compile(sql`SELECT ${isWorkspaceAdmin(workspaceId, userId)} AS admin`),
      ]);
      if (changed(revoked)) return { status: "revoked" };
      if (!isTrue(firstRow<{ admin: unknown }>(actor)?.admin)) return { status: "actor_not_admin" };
      return { status: "not_found" };
    },

    async accept(actor, tokenHash, at, change, signInList) {
      const { userId } = actor;
      const list = signInList === null ? null : JSON.stringify(signInList);
      const actorEmail = sql`(SELECT email FROM users WHERE id = ${userId} AND email_verified = ${dialect.booleanTrue})`;
      // Two passes at most: a write that changed nothing lost a race, and the second read decides.
      for (let attempt = 0; attempt < 2; attempt++) {
        const [row] = await rows<TokenRow>(
          sql`SELECT i.id, i.workspace_id, i.email, i.expires_at, i.accepted_at, i.revoked_at,
                    w.closed_at IS NOT NULL AS closed,
                    ${inviterCanInvite("i", list)} AS inviter_admin,
                    ${actorEmail} AS actor_email,
                    (SELECT role FROM memberships
                     WHERE workspace_id = i.workspace_id AND user_id = ${userId}) AS actor_role
             FROM invitations i JOIN workspaces w ON w.id = i.workspace_id
             WHERE i.token_hash = ${tokenHash}`,
        );
        if (row === undefined) return { status: "not_found" };
        // Before anything else about the invitation, so another address learns nothing of it.
        if (row.actor_email !== row.email) return { status: "wrong_address" };
        if (isTrue(row.closed)) return { status: "not_found" };
        if (row.accepted_at !== null) {
          if (row.actor_role === null) return { status: "used" };
          const [workspace] = await rows(selectActorWorkspace(tokenHash, userId));
          if (workspace === undefined) {
            throw new Error("the member's workspace was not found after the read");
          }
          return { status: "accepted", workspace: toMemberWorkspace(workspace) };
        }
        if (row.revoked_at !== null) return { status: "revoked" };
        if (row.expires_at <= at) return { status: "expired" };
        if (!isTrue(row.inviter_admin)) return { status: "inviter_not_admin" };

        const accepts = sql`token_hash = ${tokenHash} AND ${PENDING} AND expires_at > ${at}
          AND email = ${actorEmail}
          AND EXISTS (SELECT 1 FROM workspaces
                      WHERE id = invitations.workspace_id AND closed_at IS NULL)
          AND ${inviterCanInvite("invitations", list)}`;
        const [, , , accepted, workspace] = await db.batch([
          compile(
            insertWorkspaceChange(
              change,
              {
                workspace: sql.ref("workspace_id"),
                project: sql`NULL`,
                kind: "invitation_accepted",
                // A member keeps their role, which is what the change records.
                detail: dialect.jsonObjectOfText([
                  ["invitationId", sql.ref("id")],
                  ["userId", sql`${userId}`],
                  [
                    "role",
                    sql`COALESCE(
                      (SELECT role FROM memberships
                       WHERE workspace_id = invitations.workspace_id AND user_id = ${userId}), role)`,
                  ],
                ]),
                user: userId,
              },
              sql`FROM invitations WHERE ${accepts}`,
            ),
          ),
          // Whether this accept is what lets the address sign in, decided before the membership
          // is written: a list restricts sign-in, the list does not name the address, and the
          // caller is not yet a member.
          compile(
            sql`UPDATE invitations SET accepted_while_unlisted = ${dialect.integerOf(
              sql`${dialect.nullableText(list)} IS NOT NULL
                AND email NOT IN (SELECT value FROM ${dialect.jsonTextElements(sql`${list}`)})
                AND NOT EXISTS (SELECT 1 FROM memberships
                  WHERE workspace_id = invitations.workspace_id AND user_id = ${userId})`,
            )}
             WHERE ${accepts}`,
          ),
          compile(
            sql`INSERT INTO memberships (workspace_id, user_id, role, created_at)
               SELECT workspace_id, ${userId}, role, ${at} FROM invitations WHERE ${accepts}
               ON CONFLICT (workspace_id, user_id) DO NOTHING`,
          ),
          compile(sql`UPDATE invitations SET accepted_at = ${at} WHERE ${accepts}`),
          compile(selectActorWorkspace(tokenHash, userId)),
        ]);
        const joined = firstRow<MemberWorkspaceRow>(workspace);
        if (changed(accepted) && joined !== undefined) {
          return { status: "accepted", workspace: toMemberWorkspace(joined) };
        }
      }
      throw new Error("an invitation's accept changed nothing twice");
    },

    async admitsUnlisted(email, list, at) {
      // A live pending invitation from a listed inviter who is still an admin; or only a
      // membership an invitation's accept let in, while a listed admin remains.
      const listed = JSON.stringify(list);
      const [row] = await rows<{ admitted: unknown }>(
        sql`SELECT EXISTS (
             SELECT 1 FROM invitations i
             JOIN workspaces w ON w.id = i.workspace_id AND w.closed_at IS NULL
             JOIN users inviter ON inviter.id = i.invited_by AND inviter.email_verified = ${dialect.booleanTrue}
             WHERE i.email = ${email} AND i.accepted_at IS NULL AND i.revoked_at IS NULL
               AND i.expires_at > ${at}
               AND inviter.email IN (SELECT value FROM ${dialect.jsonTextElements(sql`${listed}`)})
               AND ${isWorkspaceAdmin(sql.ref("i.workspace_id"), sql.ref("i.invited_by"))}
           ) OR EXISTS (
             SELECT 1 FROM invitations i
             JOIN workspaces w ON w.id = i.workspace_id AND w.closed_at IS NULL
             WHERE i.email = ${email} AND i.accepted_at IS NOT NULL AND i.accepted_while_unlisted = 1
               AND EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
                 WHERE m.workspace_id = i.workspace_id AND u.email = ${email} AND u.email_verified = ${dialect.booleanTrue})
               AND EXISTS (
                 SELECT 1 FROM memberships m JOIN users a ON a.id = m.user_id
                 WHERE m.workspace_id = i.workspace_id AND m.role = 'admin'
                   AND a.email_verified = ${dialect.booleanTrue} AND a.email IN (SELECT value FROM ${dialect.jsonTextElements(sql`${listed}`)}))
           ) AS admitted`,
      );
      return isTrue(row?.admitted);
    },

    async deleteEnded(endedBefore) {
      await db.batch([
        compile(
          sql`DELETE FROM invitations
             WHERE revoked_at < ${endedBefore}
                OR (accepted_at IS NULL AND revoked_at IS NULL AND expires_at < ${endedBefore})
                OR (accepted_at IS NOT NULL
                    AND NOT ${isMemberAddress(sql.ref("invitations.workspace_id"), sql.ref("invitations.email"))})`,
        ),
      ]);
    },
  };
}
