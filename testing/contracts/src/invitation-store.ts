// SPDX-License-Identifier: AGPL-3.0-only
import {
  type InvitationStore,
  type InvitationToIssue,
  type ProjectScope,
  type WorkspaceChangeStore,
  type WorkspaceRole,
  type WorkspaceStore,
} from "@customer-lite/core";
import {
  actorScopeForTest,
  scopeForTest,
  workspaceScopeForTest,
} from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";

// The invitations of the control plane (ADR 0070). Every control-plane adapter runs this suite:
// issuing, re-issuing, listing, and revoking are scoped by the workspace and checked against the
// acting admin in the write; accepting is by the token's hash, only for the invited address, once,
// while its inviter is still an admin; the issue limits and the member check are part of the
// write; each write that changes an invitation records one workspace change, and a refusal records
// none; removing a member revokes a pending invitation to their address; sign-in's check answers
// only whether an address off the list may sign in.

export interface InvitationStoreHarness {
  invitationStore: InvitationStore;
  workspaceStore: WorkspaceStore;
  workspaceChanges: WorkspaceChangeStore;
  /** Inserts a user, as sign-in would, with this address (in normal form), verified unless said otherwise. */
  seedUser(email: string, verified?: boolean): Promise<string>;
  /** Closes the workspace, as the operator's close does (ADR 0064). */
  closeWorkspace(workspaceId: string): Promise<void>;
  /**
   * Makes the user a member of the workspace without touching any invitation, as an installation
   * admin's sign-in does (ADR 0041): how a member comes to hold a pending invitation.
   */
  seedMembership(workspaceId: string, userId: string, role: WorkspaceRole): Promise<void>;
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;

const NOW = 1_900_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
/** The workspace limit is small enough to reach; the others are out of the way unless a test sets them. */
const LIMIT = { since: NOW - DAY, perWorkspace: 3, perUser: 99, perAddress: 99 };
const NO_LIMIT = { since: 0, perWorkspace: 999, perUser: 999, perAddress: 999 };

/** The ID and time of a change: at `at`, unique. */
const stamp = (at = NOW) => ({ id: `chg_inv_${unique()}`, createdAt: at });

/** How the target runs the invitation store suite. */
export interface InvitationStoreSuiteOptions {
  /**
   * For a target whose write can fail under concurrent writes, with nothing written: whether
   * `error` is that failure. Postgres runs each write at `SERIALIZABLE` and tries it at most three
   * times (ADR 0079, decision 15), so concurrent issues can exhaust the tries. Absent by default:
   * D1's single writer never fails one, so any error fails the suite.
   */
  isExhaustedRetry?: (error: unknown) => boolean;
}

export function describeInvitationStore(
  name: string,
  harness: () => InvitationStoreHarness,
  { isExhaustedRetry }: InvitationStoreSuiteOptions = {},
): void {
  describe(`invitation store contract: ${name}`, () => {
    /**
     * The answers of `writes`, run at once. Only the failure the target names, which writes
     * nothing, may stand in for an answer; any other error fails the case. At least one write
     * answers: of writes that conflict, the database lets one commit.
     */
    async function settle<T>(writes: Promise<T>[]): Promise<T[]> {
      const settled = await Promise.allSettled(writes);
      const failed = settled.flatMap((s) => (s.status === "rejected" ? [s.reason as unknown] : []));
      expect(failed.filter((error) => !isExhaustedRetry?.(error))).toEqual([]);
      const answered = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
      expect(answered.length).toBeGreaterThan(0);
      return answered;
    }

    /**
     * Of `count` issues run at once against a limit of `limit`: exactly `limit` issued when every
     * issue answered, and never more; every other answer is `refusal`.
     */
    function expectLimited<R extends { status: string }>(
      results: R[],
      count: number,
      limit: number,
      refusal: unknown,
    ) {
      const issued = results.filter((r) => r.status === "issued");
      expect(issued.length).toBeLessThanOrEqual(limit);
      if (results.length === count) expect(issued).toHaveLength(limit);
      expect(results.filter((r) => r.status !== "issued")).toEqual(
        Array.from({ length: results.length - issued.length }, () => refusal),
      );
      return issued.length;
    }

    /** A workspace whose creator (a new user unless given) is its only admin, with its one project. */
    async function newTeam(creator?: string) {
      const { workspaceStore, seedUser } = harness();
      const admin = creator ?? (await seedUser(`admin-${unique()}@example.test`));
      const workspaceId = `wsp_inv_${unique()}`;
      const projectId = `prj_inv_${unique()}`;
      await workspaceStore.create(
        actorScopeForTest(admin),
        {
          id: workspaceId,
          name: "Team",
          createdAt: 1,
          idempotencyKey: null,
          projectId,
          organization: { kind: "new" as const, id: `org_${workspaceId}` },
        },
        3,
        [],
      );
      const as = (actor: string) => workspaceScopeForTest(workspaceId, actor);
      const project: ProjectScope = scopeForTest(workspaceId, projectId);
      return { admin, workspaceId, scope: as(admin), as, project };
    }

    function invitation(email: string, role: WorkspaceRole = "member", issuedAt = NOW) {
      const id = `inv_${unique()}`;
      return {
        id,
        email,
        role,
        tokenHash: `hash_${id}`,
        issuedAt,
        expiresAt: issuedAt + WEEK,
      } satisfies InvitationToIssue;
    }

    const changesOf = async (scope: ProjectScope) =>
      (await harness().workspaceChanges.list(scope, { limit: 100, after: null })).rows;

    const address = (who: string) => `${who}-${unique()}@example.test`;

    describe("issuing", () => {
      it("issues an invitation, lists it, and records it by the admin", async () => {
        const { invitationStore } = harness();
        const team = await newTeam();
        const sent = invitation(address("bob"), "admin");
        const change = stamp();
        expect(await invitationStore.issue(team.scope, sent, LIMIT, change)).toEqual({
          status: "issued",
          invitation: {
            id: sent.id,
            email: sent.email,
            role: "admin",
            invitedBy: team.admin,
            issuedAt: NOW,
            expiresAt: NOW + WEEK,
          },
        });
        expect(await invitationStore.list(team.scope)).toEqual([
          expect.objectContaining({ id: sent.id, email: sent.email }),
        ]);
        expect(await changesOf(team.project)).toEqual([
          {
            id: change.id,
            createdAt: change.createdAt,
            kind: "invitation_issued",
            invitationId: sent.id,
            role: "admin",
            by: { kind: "user", id: team.admin },
          },
        ]);
      });

      it("issues a pending invitation again: the same ID, the new role, token, and times", async () => {
        const { invitationStore } = harness();
        const team = await newTeam();
        const email = address("bob");
        const first = invitation(email, "member");
        await invitationStore.issue(team.scope, first, LIMIT, stamp());
        const again = { ...invitation(email, "admin", NOW + 10) };
        const result = await invitationStore.issue(team.scope, again, LIMIT, stamp(NOW + 10));
        expect(result).toEqual({
          status: "issued",
          invitation: expect.objectContaining({
            id: first.id,
            role: "admin",
            issuedAt: NOW + 10,
            expiresAt: NOW + 10 + WEEK,
          }),
        });
        expect(await invitationStore.list(team.scope)).toHaveLength(1);
        // The first link no longer finds it; the new one does.
        const bob = await harness().seedUser(email);
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(bob),
              first.tokenHash,
              NOW + 20,
              stamp(),
              null,
            )
          ).status,
        ).toBe("not_found");
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(bob),
              again.tokenHash,
              NOW + 20,
              stamp(NOW + 20),
              null,
            )
          ).status,
        ).toBe("accepted");
        const kinds = (await changesOf(team.project)).map((c) => [
          c.kind,
          "invitationId" in c ? c.invitationId : null,
        ]);
        expect(kinds).toEqual([
          ["invitation_accepted", first.id],
          ["invitation_issued", first.id],
          ["invitation_issued", first.id],
        ]);
      });

      it("makes the admin who issues a pending invitation again its inviter", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const coEmail = address("co");
        const co = await seedUser(coEmail);
        await workspaceStore.addMember(
          team.scope,
          { email: coEmail, role: "admin", createdAt: 2 },
          stamp(),
        );
        const email = address("bob");
        const first = invitation(email);
        await invitationStore.issue(team.scope, first, LIMIT, stamp());
        const again = invitation(email, "member", NOW + 10);
        const result = await invitationStore.issue(team.as(co), again, LIMIT, stamp(NOW + 10));
        expect(result).toEqual({
          status: "issued",
          invitation: expect.objectContaining({ id: first.id, invitedBy: co }),
        });
        // Accepting follows the new inviter: the first admin's demotion does not end it.
        await workspaceStore.setMemberRole(team.as(co), team.admin, "member", [], stamp());
        const bob = actorScopeForTest(await seedUser(email));
        expect(
          (await invitationStore.accept(bob, again.tokenHash, NOW + 20, stamp(), null)).status,
        ).toBe("accepted");
      });

      it("refuses an address that is already a member, a member's issue, and past the workspace's limit, recording nothing", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const memberEmail = address("mia");
        const mia = await seedUser(memberEmail);
        await workspaceStore.addMember(
          team.scope,
          { email: memberEmail, role: "member", createdAt: 2 },
          stamp(),
        );
        const before = await changesOf(team.project);
        expect(
          (await invitationStore.issue(team.scope, invitation(memberEmail), LIMIT, stamp())).status,
        ).toBe("already_member");
        expect(
          (await invitationStore.issue(team.as(mia), invitation(address("x")), LIMIT, stamp()))
            .status,
        ).toBe("actor_not_admin");
        expect(await changesOf(team.project)).toEqual(before);
        expect(await invitationStore.list(team.scope)).toEqual([]);
        // Three issues, a re-issue among them, fill the limit; the fourth is refused.
        const email = address("bob");
        for (const sent of [invitation(email), invitation(email), invitation(address("cy"))]) {
          expect((await invitationStore.issue(team.scope, sent, LIMIT, stamp())).status).toBe(
            "issued",
          );
        }
        const fourth = invitation(address("dee"));
        const before4 = await changesOf(team.project);
        expect(await invitationStore.issue(team.scope, fourth, LIMIT, stamp())).toEqual({
          status: "rate_limited",
          limit: "workspace",
        });
        expect(await invitationStore.list(team.scope)).toHaveLength(2);
        expect(await changesOf(team.project)).toEqual(before4);
        // Issues older than the window no longer count.
        const later = { ...LIMIT, since: NOW + 1 };
        expect(
          (await invitationStore.issue(team.scope, fourth, later, stamp(NOW + DAY))).status,
        ).toBe("issued");
      });

      it("counts and lists each workspace's invitations apart", async () => {
        const { invitationStore } = harness();
        const [team, other] = [await newTeam(), await newTeam()];
        for (let i = 0; i < 3; i++) {
          await invitationStore.issue(other.scope, invitation(address("o")), LIMIT, stamp());
        }
        const email = address("bob");
        expect(
          (await invitationStore.issue(team.scope, invitation(email), LIMIT, stamp())).status,
        ).toBe("issued");
        // The same address may hold a pending invitation to each workspace.
        expect(
          (await invitationStore.issue(other.scope, invitation(email), NO_LIMIT, stamp())).status,
        ).toBe("issued");
        expect((await invitationStore.list(team.scope)).map((i) => i.email)).toEqual([email]);
        expect(await invitationStore.list(other.as(team.admin))).toHaveLength(4);
        // An admin of one workspace issues nothing in another.
        expect(
          (
            await invitationStore.issue(
              other.as(team.admin),
              invitation(address("z")),
              LIMIT,
              stamp(),
            )
          ).status,
        ).toBe("actor_not_admin");
      });

      it("issues no more than the limit when issues run at once", async () => {
        const { invitationStore } = harness();
        const team = await newTeam();
        const two = { ...NO_LIMIT, since: NOW - DAY, perWorkspace: 2 };
        const results = await settle(
          [0, 1, 2, 3].map(() =>
            invitationStore.issue(team.scope, invitation(address("r")), two, stamp()),
          ),
        );
        const issued = expectLimited(results, 4, 2, { status: "rate_limited", limit: "workspace" });
        expect(await invitationStore.list(team.scope)).toHaveLength(issued);
        expect(
          (await changesOf(team.project)).filter((c) => c.kind === "invitation_issued"),
        ).toHaveLength(issued);
      });

      it("limits what one user issues across their workspaces", async () => {
        const { invitationStore } = harness();
        const first = await newTeam();
        const second = await newTeam(first.admin);
        const byUser = { ...NO_LIMIT, since: NOW - DAY, perUser: 2 };
        expect(
          (await invitationStore.issue(first.scope, invitation(address("a")), byUser, stamp()))
            .status,
        ).toBe("issued");
        expect(
          (await invitationStore.issue(second.scope, invitation(address("b")), byUser, stamp()))
            .status,
        ).toBe("issued");
        expect(
          await invitationStore.issue(second.scope, invitation(address("c")), byUser, stamp()),
        ).toEqual({ status: "rate_limited", limit: "user" });
        // The refusal records nothing.
        expect(
          (await changesOf(second.project)).filter((c) => c.kind === "invitation_issued"),
        ).toHaveLength(1);
        // Another user has their own count.
        const other = await newTeam();
        expect(
          (await invitationStore.issue(other.scope, invitation(address("d")), byUser, stamp()))
            .status,
        ).toBe("issued");
      });

      it("issues no more than the user's limit when issues run at once, recording only those", async () => {
        const { invitationStore } = harness();
        const first = await newTeam();
        const second = await newTeam(first.admin);
        const byUser = { ...NO_LIMIT, since: NOW - DAY, perUser: 2 };
        const results = await settle(
          [first, second, first, second].map((team) =>
            invitationStore.issue(team.scope, invitation(address("u")), byUser, stamp()),
          ),
        );
        const issued = expectLimited(results, 4, 2, { status: "rate_limited", limit: "user" });
        expect([
          ...(await invitationStore.list(first.scope)),
          ...(await invitationStore.list(second.scope)),
        ]).toHaveLength(issued);
        const recorded = [
          ...(await changesOf(first.project)),
          ...(await changesOf(second.project)),
        ].filter((c) => c.kind === "invitation_issued");
        expect(recorded).toHaveLength(issued);
      });

      it("issues no more than the address's limit when issues run at once, recording only those", async () => {
        const { invitationStore } = harness();
        const team = await newTeam();
        const email = address("target");
        const byAddress = { ...NO_LIMIT, since: NOW - DAY, perAddress: 2 };
        const results = await settle(
          [0, 1, 2, 3].map(() =>
            invitationStore.issue(team.scope, invitation(email), byAddress, stamp()),
          ),
        );
        const issued = expectLimited(results, 4, 2, { status: "rate_limited", limit: "address" });
        // Each issue after the first re-issues the one pending invitation.
        expect(await invitationStore.list(team.scope)).toEqual([
          expect.objectContaining({ email }),
        ]);
        expect(
          (await changesOf(team.project)).filter((c) => c.kind === "invitation_issued"),
        ).toHaveLength(issued);
      });

      it("limits how often one workspace invites one address, other workspaces aside", async () => {
        const { invitationStore, closeWorkspace } = harness();
        const email = address("target");
        const byAddress = { ...NO_LIMIT, since: NOW - DAY, perAddress: 2 };
        const [team, other] = [await newTeam(), await newTeam()];
        for (let i = 0; i < 2; i++) {
          expect(
            (await invitationStore.issue(team.scope, invitation(email), byAddress, stamp())).status,
          ).toBe("issued");
        }
        const before = await changesOf(team.project);
        expect(
          await invitationStore.issue(team.scope, invitation(email), byAddress, stamp()),
        ).toEqual({ status: "rate_limited", limit: "address" });
        expect(await changesOf(team.project)).toEqual(before);
        // Revoking and inviting again does not reset the count.
        const pending = (await invitationStore.list(team.scope)).find((i) => i.email === email)!;
        await invitationStore.revoke(team.scope, pending.id, NOW, stamp());
        expect(
          await invitationStore.issue(team.scope, invitation(email), byAddress, stamp()),
        ).toEqual({ status: "rate_limited", limit: "address" });
        // Another address, and another workspace, have their own counts.
        expect(
          (await invitationStore.issue(team.scope, invitation(address("x")), byAddress, stamp()))
            .status,
        ).toBe("issued");
        expect(
          (await invitationStore.issue(other.scope, invitation(email), byAddress, stamp())).status,
        ).toBe("issued");
        // Issues before the window no longer count.
        expect(
          (
            await invitationStore.issue(
              team.scope,
              invitation(email, "member", NOW + 2 * DAY),
              { ...byAddress, since: NOW + DAY },
              stamp(NOW + 2 * DAY),
            )
          ).status,
        ).toBe("issued");
        // A closed workspace issues nothing: its admin answers as no longer one.
        await closeWorkspace(other.workspaceId);
        expect(
          (await invitationStore.issue(other.scope, invitation(address("y")), NO_LIMIT, stamp()))
            .status,
        ).toBe("actor_not_admin");
      });
    });

    describe("revoking", () => {
      it("revokes a pending invitation once, by an admin of its workspace only", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const [team, other] = [await newTeam(), await newTeam()];
        const memberEmail = address("mia");
        const mia = await seedUser(memberEmail);
        await workspaceStore.addMember(
          team.scope,
          { email: memberEmail, role: "member", createdAt: 2 },
          stamp(),
        );
        const sent = invitation(address("bob"));
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        expect((await invitationStore.revoke(team.as(mia), sent.id, NOW, stamp())).status).toBe(
          "actor_not_admin",
        );
        expect((await invitationStore.revoke(other.scope, sent.id, NOW, stamp())).status).toBe(
          "not_found",
        );
        const change = stamp(NOW + 1);
        expect((await invitationStore.revoke(team.scope, sent.id, NOW + 1, change)).status).toBe(
          "revoked",
        );
        expect((await invitationStore.revoke(team.scope, sent.id, NOW + 2, stamp())).status).toBe(
          "not_found",
        );
        expect(await invitationStore.list(team.scope)).toEqual([]);
        const changes = await changesOf(team.project);
        expect(changes[0]).toEqual({
          id: change.id,
          createdAt: change.createdAt,
          kind: "invitation_revoked",
          invitationId: sent.id,
          by: { kind: "user", id: team.admin },
        });
        expect(changes.filter((c) => c.kind === "invitation_revoked")).toHaveLength(1);
        // A revoked invitation is not found by its token's owner either, but says it was revoked.
        const bob = await seedUser(sent.email);
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(bob),
              sent.tokenHash,
              NOW + 3,
              stamp(),
              null,
            )
          ).status,
        ).toBe("revoked");
      });

      it("does not revoke an accepted invitation", async () => {
        const { invitationStore, seedUser } = harness();
        const team = await newTeam();
        const sent = invitation(address("bob"));
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const bob = await seedUser(sent.email);
        await invitationStore.accept(
          actorScopeForTest(bob),
          sent.tokenHash,
          NOW + 1,
          stamp(),
          null,
        );
        expect((await invitationStore.revoke(team.scope, sent.id, NOW + 2, stamp())).status).toBe(
          "not_found",
        );
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(bob),
              sent.tokenHash,
              NOW + 3,
              stamp(),
              null,
            )
          ).status,
        ).toBe("accepted");
      });

      it("revokes a pending invitation to a member's address when the member is removed", async () => {
        const { invitationStore, workspaceStore, seedUser, seedMembership } = harness();
        const team = await newTeam();
        const email = address("bob");
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        // A member while the invitation is pending, as an installation admin's sign-in makes one.
        const bob = await seedUser(email);
        await seedMembership(team.workspaceId, bob, "member");
        const other = await newTeam();
        const elsewhere = invitation(email);
        await invitationStore.issue(other.scope, elsewhere, LIMIT, stamp());
        expect((await workspaceStore.removeMember(team.scope, bob, [], stamp())).status).toBe(
          "removed",
        );
        expect(await invitationStore.list(team.scope)).toEqual([]);
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(bob),
              sent.tokenHash,
              NOW + 1,
              stamp(),
              null,
            )
          ).status,
        ).toBe("revoked");
        // Another workspace's invitation to the address is its own.
        expect(await invitationStore.list(other.scope)).toHaveLength(1);
      });

      it("changes no invitation when a removal is refused", async () => {
        const { invitationStore, workspaceStore, seedUser, seedMembership } = harness();
        const team = await newTeam();
        const listed = [(await workspaceStore.listMembers(team.scope))[0]!.email];
        // A pending invitation to a member, and an invitee who joined by an invitation.
        const dan = address("dan");
        const toDan = invitation(dan);
        await invitationStore.issue(team.scope, toDan, LIMIT, stamp());
        const danId = await seedUser(dan);
        await seedMembership(team.workspaceId, danId, "member");
        const carol = invitation(address("carol"));
        await invitationStore.issue(team.scope, carol, LIMIT, stamp());
        const carolId = await seedUser(carol.email);
        await invitationStore.accept(
          actorScopeForTest(carolId),
          carol.tokenHash,
          NOW,
          stamp(),
          listed,
        );
        const miaEmail = address("mia");
        const mia = await seedUser(miaEmail);
        await seedMembership(team.workspaceId, mia, "member");
        // Refused: by a member who is not an admin.
        for (const userId of [danId, carolId]) {
          expect(
            (await workspaceStore.removeMember(team.as(mia), userId, [], stamp())).status,
          ).toBe("actor_not_admin");
        }
        expect((await invitationStore.list(team.scope)).map((i) => i.id)).toEqual([toDan.id]);
        expect(await invitationStore.admitsUnlisted(carol.email, listed, NOW)).toBe(true);
      });

      it("revokes a pending invitation to the address members.add adds, as part of the add", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const email = address("bob");
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const other = await newTeam();
        await invitationStore.issue(other.scope, invitation(email), LIMIT, stamp());
        const bob = await seedUser(email);
        const before = await changesOf(team.project);
        const add = stamp();
        expect(
          (await workspaceStore.addMember(team.scope, { email, role: "member", createdAt: 2 }, add))
            .status,
        ).toBe("member");
        expect(await invitationStore.list(team.scope)).toEqual([]);
        // The add records only itself.
        expect((await changesOf(team.project)).filter((c) => c.id !== add.id)).toEqual(before);
        expect(
          (await invitationStore.accept(actorScopeForTest(bob), sent.tokenHash, NOW, stamp(), null))
            .status,
        ).toBe("revoked");
        expect(await invitationStore.list(other.scope)).toHaveLength(1);
        // An add refused, by a member who is not an admin, revokes nothing.
        const carol = address("carol");
        await invitationStore.issue(team.scope, invitation(carol), LIMIT, stamp());
        await seedUser(carol);
        expect(
          (
            await workspaceStore.addMember(
              team.as(bob),
              { email: carol, role: "member", createdAt: 3 },
              stamp(),
            )
          ).status,
        ).toBe("actor_not_admin");
        expect(await invitationStore.list(team.scope)).toHaveLength(1);
      });
    });

    describe("accepting", () => {
      it("makes the invited address a member with the invited role, once, and records it by them", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const email = address("bob");
        const sent = invitation(email, "admin");
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const bob = await seedUser(email);
        const change = stamp(NOW + 5);
        const accepted = await invitationStore.accept(
          actorScopeForTest(bob),
          sent.tokenHash,
          NOW + 5,
          change,
          null,
        );
        expect(accepted).toEqual({
          status: "accepted",
          workspace: expect.objectContaining({ id: team.workspaceId, name: "Team", role: "admin" }),
        });
        expect(
          (await workspaceStore.listMembers(team.scope)).find((m) => m.userId === bob),
        ).toEqual(expect.objectContaining({ role: "admin", createdAt: NOW + 5 }));
        expect(await invitationStore.list(team.scope)).toEqual([]);
        // Again: the same answer, nothing more recorded.
        expect(
          await invitationStore.accept(
            actorScopeForTest(bob),
            sent.tokenHash,
            NOW + 6,
            stamp(),
            null,
          ),
        ).toEqual(accepted);
        const accepts = (await changesOf(team.project)).filter(
          (c) => c.kind === "invitation_accepted",
        );
        expect(accepts).toEqual([
          {
            id: change.id,
            createdAt: change.createdAt,
            kind: "invitation_accepted",
            invitationId: sent.id,
            userId: bob,
            role: "admin",
            by: { kind: "user", id: bob },
          },
        ]);
        // Once Bob is removed, the removal forgets the used invitation: its link is unknown.
        await workspaceStore.removeMember(team.scope, bob, [], stamp());
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(bob),
              sent.tokenHash,
              NOW + 7,
              stamp(),
              null,
            )
          ).status,
        ).toBe("not_found");
      });

      it("keeps a member's role, and still marks the invitation accepted", async () => {
        const { invitationStore, seedUser, seedMembership } = harness();
        const team = await newTeam();
        const email = address("mia");
        const mia = await seedUser(email);
        const sent = invitation(email, "admin");
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        await seedMembership(team.workspaceId, mia, "member");
        const result = await invitationStore.accept(
          actorScopeForTest(mia),
          sent.tokenHash,
          NOW + 1,
          stamp(NOW + 1),
          null,
        );
        expect(result).toEqual({
          status: "accepted",
          workspace: expect.objectContaining({ id: team.workspaceId, role: "member" }),
        });
        expect(await invitationStore.list(team.scope)).toEqual([]);
        expect((await changesOf(team.project))[0]).toEqual(
          expect.objectContaining({ kind: "invitation_accepted", userId: mia, role: "member" }),
        );
      });

      it("refuses another address, an unverified one, and in any case, case aside", async () => {
        const { invitationStore, seedUser } = harness();
        const team = await newTeam();
        const email = address("bob");
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const eve = await seedUser(address("eve"));
        const unverified = await seedUser(address("unv"), false);
        for (const user of [eve, unverified]) {
          expect(
            (
              await invitationStore.accept(
                actorScopeForTest(user),
                sent.tokenHash,
                NOW,
                stamp(),
                null,
              )
            ).status,
          ).toBe("wrong_address");
        }
        // An expired invitation answers another address so: it learns nothing more.
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(eve),
              sent.tokenHash,
              NOW + WEEK,
              stamp(),
              null,
            )
          ).status,
        ).toBe("wrong_address");
        expect(await invitationStore.list(team.scope)).toHaveLength(1);
      });

      it("answers another address wrong_address whatever the invitation's state", async () => {
        const { invitationStore, seedUser, closeWorkspace } = harness();
        const eve = actorScopeForTest(await seedUser(address("eve")));
        const team = await newTeam();
        const [revoked, accepted, closed] = [
          invitation(address("r")),
          invitation(address("a")),
          invitation(address("c")),
        ];
        for (const sent of [revoked, accepted]) {
          await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        }
        await invitationStore.revoke(team.scope, revoked.id, NOW, stamp());
        const owner = await seedUser(accepted.email);
        await invitationStore.accept(
          actorScopeForTest(owner),
          accepted.tokenHash,
          NOW,
          stamp(),
          null,
        );
        const closing = await newTeam();
        await invitationStore.issue(closing.scope, closed, LIMIT, stamp());
        await closeWorkspace(closing.workspaceId);
        for (const sent of [revoked, accepted, closed]) {
          expect(
            (await invitationStore.accept(eve, sent.tokenHash, NOW + 1, stamp(), null)).status,
          ).toBe("wrong_address");
        }
      });

      it("refuses an invitation whose inviter is no longer an admin, and accepts once they are again", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const coEmail = address("co");
        const co = await seedUser(coEmail);
        await workspaceStore.addMember(
          team.scope,
          { email: coEmail, role: "admin", createdAt: 2 },
          stamp(),
        );
        const sent = invitation(address("bob"));
        await invitationStore.issue(team.as(co), sent, LIMIT, stamp());
        const bob = actorScopeForTest(await seedUser(sent.email));
        await workspaceStore.setMemberRole(team.scope, co, "member", [], stamp());
        const before = await changesOf(team.project);
        expect(
          (await invitationStore.accept(bob, sent.tokenHash, NOW + 1, stamp(), null)).status,
        ).toBe("inviter_not_admin");
        expect(await changesOf(team.project)).toEqual(before);
        expect(
          (await workspaceStore.listMembers(team.scope)).some((m) => m.userId === bob.userId),
        ).toBe(false);
        await workspaceStore.setMemberRole(team.scope, co, "admin", [], stamp());
        expect(
          (await invitationStore.accept(bob, sent.tokenHash, NOW + 2, stamp(), null)).status,
        ).toBe("accepted");
        // Removed, the inviter's invitations end too.
        const later = invitation(address("dee"));
        await invitationStore.issue(team.as(co), later, LIMIT, stamp());
        await workspaceStore.removeMember(team.scope, co, [], stamp());
        const dee = actorScopeForTest(await seedUser(later.email));
        expect(
          (await invitationStore.accept(dee, later.tokenHash, NOW + 3, stamp(), null)).status,
        ).toBe("inviter_not_admin");
      });

      it("refuses an unknown token, an expired invitation, and a closed workspace's", async () => {
        const { invitationStore, seedUser, closeWorkspace } = harness();
        const team = await newTeam();
        const email = address("bob");
        const bob = await seedUser(email);
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        expect(
          (await invitationStore.accept(actorScopeForTest(bob), "hash_unknown", NOW, stamp(), null))
            .status,
        ).toBe("not_found");
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(bob),
              sent.tokenHash,
              sent.expiresAt,
              stamp(),
              null,
            )
          ).status,
        ).toBe("expired");
        await closeWorkspace(team.workspaceId);
        expect(
          (await invitationStore.accept(actorScopeForTest(bob), sent.tokenHash, NOW, stamp(), null))
            .status,
        ).toBe("not_found");
      });

      it("accepts once when two accepts run at once", async () => {
        const { invitationStore, seedUser } = harness();
        const team = await newTeam();
        const email = address("bob");
        const bob = await seedUser(email);
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const results = await settle([
          invitationStore.accept(
            actorScopeForTest(bob),
            sent.tokenHash,
            NOW + 1,
            stamp(NOW + 1),
            null,
          ),
          invitationStore.accept(
            actorScopeForTest(bob),
            sent.tokenHash,
            NOW + 2,
            stamp(NOW + 2),
            null,
          ),
        ]);
        expect(results.map((r) => r.status)).toEqual(results.map(() => "accepted"));
        const accepts = (await changesOf(team.project)).filter(
          (c) => c.kind === "invitation_accepted",
        );
        // A failed accept wrote nothing; one that answered was recorded once.
        expect(accepts).toHaveLength(Math.min(1, results.length));
      });
    });

    describe("accepting while a list restricts sign-in", () => {
      it("accepts only an invitation whose inviter the list names", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const adminEmail = (await workspaceStore.listMembers(team.scope))[0]!.email;
        const sent = invitation(address("bob"));
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const bob = actorScopeForTest(await seedUser(sent.email));
        const before = await changesOf(team.project);
        expect(
          (await invitationStore.accept(bob, sent.tokenHash, NOW, stamp(), ["other@example.test"]))
            .status,
        ).toBe("inviter_not_admin");
        expect(await changesOf(team.project)).toEqual(before);
        expect(
          (await invitationStore.accept(bob, sent.tokenHash, NOW, stamp(), [adminEmail])).status,
        ).toBe("accepted");
      });

      it("forgets a removed member's accepted invitation, so a later membership lets no one in", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const adminEmail = (await workspaceStore.listMembers(team.scope))[0]!.email;
        const listed = [adminEmail];
        const sent = invitation(address("bob"));
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const bob = await seedUser(sent.email);
        await invitationStore.accept(actorScopeForTest(bob), sent.tokenHash, NOW, stamp(), listed);
        expect(await invitationStore.admitsUnlisted(sent.email, [adminEmail], NOW)).toBe(true);
        await workspaceStore.removeMember(team.scope, bob, [], stamp());
        await workspaceStore.addMember(
          team.scope,
          { email: sent.email, role: "member", createdAt: 5 },
          stamp(),
        );
        expect(await invitationStore.admitsUnlisted(sent.email, [adminEmail], NOW)).toBe(false);
      });
    });

    describe("letting an address off the list sign in", () => {
      it("admits a live pending invitation from a listed inviter who is still an admin", async () => {
        const { invitationStore, workspaceStore, seedUser, closeWorkspace } = harness();
        const team = await newTeam();
        const adminEmail = (await workspaceStore.listMembers(team.scope))[0]!.email;
        const listed = [adminEmail];
        const email = address("bob");
        expect(await invitationStore.admitsUnlisted(email, listed, NOW)).toBe(false);
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        expect(await invitationStore.admitsUnlisted(email, listed, NOW)).toBe(true);
        // Not once expired, nor from an inviter the list does not name.
        expect(await invitationStore.admitsUnlisted(email, listed, sent.expiresAt)).toBe(false);
        expect(await invitationStore.admitsUnlisted(email, [], NOW)).toBe(false);
        // Not once revoked.
        await invitationStore.revoke(team.scope, sent.id, NOW, stamp());
        expect(await invitationStore.admitsUnlisted(email, listed, NOW)).toBe(false);
        // Not from an inviter who is no longer an admin.
        const coEmail = address("co");
        const co = await seedUser(coEmail);
        await workspaceStore.addMember(
          team.scope,
          { email: coEmail, role: "admin", createdAt: 2 },
          stamp(),
        );
        const fromCo = invitation(address("dee"));
        await invitationStore.issue(team.as(co), fromCo, LIMIT, stamp());
        expect(await invitationStore.admitsUnlisted(fromCo.email, [coEmail], NOW)).toBe(true);
        await workspaceStore.setMemberRole(team.scope, co, "member", [], stamp());
        expect(await invitationStore.admitsUnlisted(fromCo.email, [coEmail], NOW)).toBe(false);
        // Not to a closed workspace.
        const carol = invitation(address("carol"));
        await invitationStore.issue(team.scope, carol, LIMIT, stamp());
        expect(await invitationStore.admitsUnlisted(carol.email, listed, NOW)).toBe(true);
        await closeWorkspace(team.workspaceId);
        expect(await invitationStore.admitsUnlisted(carol.email, listed, NOW)).toBe(false);
      });

      it("admits by an invitation only when its accept let the address in", async () => {
        const { invitationStore, workspaceStore, seedUser, seedMembership } = harness();
        const team = await newTeam();
        const adminEmail = (await workspaceStore.listMembers(team.scope))[0]!.email;
        const listed = [adminEmail];
        const accepts = async (email: string, list: string[] | null, member = false) => {
          const sent = invitation(email);
          await invitationStore.issue(team.scope, sent, NO_LIMIT, stamp());
          const userId = await seedUser(email);
          if (member) await seedMembership(team.workspaceId, userId, "member");
          return invitationStore.accept(
            actorScopeForTest(userId),
            sent.tokenHash,
            NOW,
            stamp(),
            list,
          );
        };
        // An address off the list that the accept let in.
        const unlisted = address("unlisted");
        expect((await accepts(unlisted, listed)).status).toBe("accepted");
        expect(await invitationStore.admitsUnlisted(unlisted, listed, NOW)).toBe(true);
        // Listed when it accepted, then taken off the list.
        const wasListed = address("listed");
        expect((await accepts(wasListed, [...listed, wasListed])).status).toBe("accepted");
        expect(await invitationStore.admitsUnlisted(wasListed, listed, NOW)).toBe(false);
        // Already a member, and off the list, when it accepted a stale invitation.
        const member = address("member");
        expect((await accepts(member, listed, true)).status).toBe("accepted");
        expect(await invitationStore.admitsUnlisted(member, listed, NOW)).toBe(false);
        // Accepted while anyone could sign in.
        const open = address("open");
        expect((await accepts(open, null)).status).toBe("accepted");
        expect(await invitationStore.admitsUnlisted(open, listed, NOW)).toBe(false);
      });

      it("lets an invitee added directly no longer accept, nor be let in by the invitation", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const adminEmail = (await workspaceStore.listMembers(team.scope))[0]!.email;
        const email = address("bob");
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const bob = await seedUser(email);
        // Listed when added (members.add adds only a listed address), then off the list.
        await workspaceStore.addMember(
          team.scope,
          { email, role: "member", createdAt: 2 },
          stamp(),
        );
        expect(
          (
            await invitationStore.accept(actorScopeForTest(bob), sent.tokenHash, NOW, stamp(), [
              adminEmail,
            ])
          ).status,
        ).toBe("revoked");
        expect(await invitationStore.admitsUnlisted(email, [adminEmail], NOW)).toBe(false);
      });

      it("needs a verified inviter, and a listed admin who is verified and an admin", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const adminEmail = (await workspaceStore.listMembers(team.scope))[0]!.email;
        const addAs = async (role: WorkspaceRole, verified: boolean) => {
          const email = address(role);
          const id = await seedUser(email, verified);
          await workspaceStore.addMember(team.scope, { email, role, createdAt: 2 }, stamp());
          return { email, id };
        };
        // A pending invitation from an admin whose address is not verified lets no one in.
        const { email: unverifiedAdmin, id: unverifiedId } = await addAs("admin", false);
        const fromUnverified = invitation(address("dee"));
        await invitationStore.issue(team.as(unverifiedId), fromUnverified, LIMIT, stamp());
        expect(
          await invitationStore.admitsUnlisted(fromUnverified.email, [unverifiedAdmin], NOW),
        ).toBe(false);
        // An invitee who joined stays only while a listed admin is verified and still an admin.
        const sent = invitation(address("bob"));
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const bob = await seedUser(sent.email);
        await invitationStore.accept(actorScopeForTest(bob), sent.tokenHash, NOW, stamp(), [
          adminEmail,
        ]);
        expect(await invitationStore.admitsUnlisted(sent.email, [adminEmail], NOW)).toBe(true);
        expect(await invitationStore.admitsUnlisted(sent.email, [unverifiedAdmin], NOW)).toBe(
          false,
        );
        const { email: listedMember } = await addAs("member", true);
        expect(await invitationStore.admitsUnlisted(sent.email, [listedMember], NOW)).toBe(false);
      });

      it("admits a member who joined by an invitation while a listed admin remains, and no other member", async () => {
        const { invitationStore, workspaceStore, seedUser, closeWorkspace } = harness();
        const team = await newTeam();
        const adminEmail = (await workspaceStore.listMembers(team.scope))[0]!.email;
        const listed = [adminEmail];
        const email = address("bob");
        const sent = invitation(email);
        await invitationStore.issue(team.scope, sent, LIMIT, stamp());
        const bob = await seedUser(email);
        await invitationStore.accept(actorScopeForTest(bob), sent.tokenHash, NOW, stamp(), listed);
        // A member long after the link expired.
        expect(await invitationStore.admitsUnlisted(email, listed, sent.expiresAt + WEEK)).toBe(
          true,
        );
        // Not once the workspace has no listed admin.
        expect(await invitationStore.admitsUnlisted(email, [], NOW)).toBe(false);
        // A creator, or a member added directly, is no invitee: being a member lets them in nowhere.
        expect(await invitationStore.admitsUnlisted(adminEmail, listed, NOW)).toBe(false);
        const added = address("added");
        await seedUser(added);
        await workspaceStore.addMember(
          team.scope,
          { email: added, role: "member", createdAt: 3 },
          stamp(),
        );
        expect(await invitationStore.admitsUnlisted(added, listed, NOW)).toBe(false);
        // Not once removed, nor once the workspace is closed.
        await workspaceStore.removeMember(team.scope, bob, [], stamp());
        expect(await invitationStore.admitsUnlisted(email, listed, NOW)).toBe(false);
        const carol = invitation(address("carol"));
        await invitationStore.issue(team.scope, carol, LIMIT, stamp());
        const carolId = await seedUser(carol.email);
        await invitationStore.accept(
          actorScopeForTest(carolId),
          carol.tokenHash,
          NOW,
          stamp(),
          listed,
        );
        expect(await invitationStore.admitsUnlisted(carol.email, listed, NOW)).toBe(true);
        await closeWorkspace(team.workspaceId);
        expect(await invitationStore.admitsUnlisted(carol.email, listed, NOW)).toBe(false);
      });
    });

    describe("deleting ended invitations", () => {
      it("deletes revoked and expired ones ended before the time, and accepted ones of former members", async () => {
        const { invitationStore, workspaceStore, seedUser } = harness();
        const team = await newTeam();
        const [kept, expired, revoked, recent] = [
          invitation(address("kept")),
          invitation(address("exp"), "member", NOW - 2 * WEEK),
          invitation(address("rev")),
          invitation(address("rec"), "member", NOW - WEEK),
        ];
        for (const sent of [kept, expired, revoked, recent]) {
          await invitationStore.issue(team.scope, sent, NO_LIMIT, stamp());
        }
        await invitationStore.revoke(team.scope, revoked.id, NOW - 2 * DAY, stamp());
        const [stays, goes] = [invitation(address("mem")), invitation(address("former"))];
        await invitationStore.issue(team.scope, stays, NO_LIMIT, stamp());
        await invitationStore.issue(team.scope, goes, NO_LIMIT, stamp());
        const [member, former] = [await seedUser(stays.email), await seedUser(goes.email)];
        await invitationStore.accept(
          actorScopeForTest(member),
          stays.tokenHash,
          NOW - WEEK,
          stamp(),
          null,
        );
        await invitationStore.accept(actorScopeForTest(former), goes.tokenHash, NOW, stamp(), null);
        await workspaceStore.removeMember(team.scope, former, [], stamp());

        await invitationStore.deleteEnded(NOW - DAY);

        // Pending ones stay, one that expired after the time included; the rest go.
        expect((await invitationStore.list(team.scope)).map((i) => i.id).sort()).toEqual(
          [kept.id, recent.id].sort(),
        );
        // An accepted one stays while its user is a member, however old; a former member's goes.
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(member),
              stays.tokenHash,
              NOW,
              stamp(),
              null,
            )
          ).status,
        ).toBe("accepted");
        expect(
          (
            await invitationStore.accept(
              actorScopeForTest(former),
              goes.tokenHash,
              NOW,
              stamp(),
              null,
            )
          ).status,
        ).toBe("not_found");
      });
    });
  });
}
