// SPDX-License-Identifier: AGPL-3.0-only
import {
  hashApiKey,
  type ApiKeyStore,
  type ProjectScope,
  type WorkspaceChangeStore,
  type WorkspaceStore,
} from "@customer-lite/core";
import {
  actorScopeForTest,
  scopeForTest,
  workspaceScopeForTest,
} from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";

// The workspace changes of the control plane (ADR 0057). Every control-plane adapter runs this
// suite: each API key and member write that changes a row records one change, with the acting
// user, in the same batch or transaction; a write that changes nothing, a replay, a refusal, and
// an aborted write record none; the store lists a project's changes and its workspace's of no
// project, newest first, and never another project's or workspace's.

export interface WorkspaceChangesHarness {
  apiKeyStore: ApiKeyStore;
  workspaceStore: WorkspaceStore;
  workspaceChanges: WorkspaceChangeStore;
  /** Inserts a new user, as sign-in would, with this address (in normal form) or a unique one, and returns its ID. */
  seedUser(email?: string): Promise<string>;
  /** Inserts another project of the workspace, as no action does while a workspace has one. */
  seedProject(workspaceId: string): Promise<string>;
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;

/** The ID and time of the next change: each later than the one before. */
const stamp = () => ({ id: `chg_contract_${unique()}`, createdAt: 1_800_000_000_000 + counter });

function newKey(idempotencyKey: string | null = null) {
  const secret = `cl_sk_contract_${unique()}_wxyz`;
  return {
    secret,
    key: {
      id: `key_${unique()}`,
      name: "Deploy key",
      keyHash: hashApiKey(secret),
      prefix: "cl_sk_",
      last4: secret.slice(-4),
      createdAt: 1_700_000_000_000 + counter,
      idempotencyKey,
    },
  };
}

const all = { limit: 100, after: null };

export function describeWorkspaceChanges(
  name: string,
  harness: () => WorkspaceChangesHarness,
): void {
  describe(`workspace changes contract: ${name}`, () => {
    /** A workspace whose creator is its only admin, with its one project. */
    async function newTeam() {
      const { workspaceStore, seedUser } = harness();
      const adminEmail = `admin-${unique()}@example.test`;
      const admin = await seedUser(adminEmail);
      const workspaceId = `wsp_contract_${unique()}`;
      const projectId = `prj_contract_${unique()}`;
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
      const scope: ProjectScope = scopeForTest(workspaceId, projectId);
      return { admin, adminEmail, workspaceId, projectId, scope, as };
    }

    /** A new user with a known address, added to `team` by its admin with `role`. */
    async function addUser(team: Awaited<ReturnType<typeof newTeam>>, role: "admin" | "member") {
      const { workspaceStore, seedUser } = harness();
      const email = `user-${unique()}@example.test`;
      const userId = await seedUser(email);
      const added = await workspaceStore.addMember(
        team.as(team.admin),
        { email, role, createdAt: 1 },
        stamp(),
      );
      expect(added.status).toBe("member");
      return { userId, email };
    }

    const changesOf = async (scope: ProjectScope) =>
      (await harness().workspaceChanges.list(scope, all)).rows;

    it("records a key's creation once, by the admin who made it, at the change's time", async () => {
      const { apiKeyStore } = harness();
      const team = await newTeam();
      const { key } = newKey("once");
      const change = stamp();
      expect((await apiKeyStore.create(team.scope, team.admin, key, change)).status).toBe(
        "created",
      );
      expect(await changesOf(team.scope)).toEqual([
        {
          id: change.id,
          createdAt: change.createdAt,
          kind: "api_key_created",
          apiKeyId: key.id,
          prefix: "cl_sk_",
          last4: key.last4,
          by: { kind: "user", id: team.admin },
        },
      ]);
    });

    it("records nothing for a replayed create, a refused one, or one whose write aborts", async () => {
      const { apiKeyStore } = harness();
      const team = await newTeam();
      const member = await addUser(team, "member");
      const first = newKey("same").key;
      await apiKeyStore.create(team.scope, team.admin, first, stamp());
      const before = await changesOf(team.scope);
      // A replay of the idempotency key, and a member's create.
      expect(
        (await apiKeyStore.create(team.scope, team.admin, newKey("same").key, stamp())).status,
      ).toBe("duplicate");
      expect(
        (await apiKeyStore.create(team.scope, member.userId, newKey().key, stamp())).status,
      ).toBe("actor_not_admin");
      // A key whose hash is already stored: the insert fails, and its batch with it.
      const clash = { ...newKey().key, keyHash: first.keyHash };
      await expect(apiKeyStore.create(team.scope, team.admin, clash, stamp())).rejects.toThrow();
      expect(await changesOf(team.scope)).toEqual(before);
    });

    it("records a key's revocation once; a revoked key, another project's, and a refusal record none", async () => {
      const { apiKeyStore } = harness();
      const [team, other] = [await newTeam(), await newTeam()];
      const member = await addUser(team, "member");
      const { key } = newKey();
      await apiKeyStore.create(team.scope, team.admin, key, stamp());
      const theirs = newKey().key;
      await apiKeyStore.create(other.scope, other.admin, theirs, stamp());
      // A member's revoke, then the admin's, then the admin's again.
      expect((await apiKeyStore.revoke(team.scope, member.userId, key.id, 5, stamp())).status).toBe(
        "actor_not_admin",
      );
      const change = stamp();
      expect((await apiKeyStore.revoke(team.scope, team.admin, key.id, 6, change)).status).toBe(
        "revoked",
      );
      expect((await apiKeyStore.revoke(team.scope, team.admin, key.id, 7, stamp())).status).toBe(
        "revoked",
      );
      expect((await apiKeyStore.revoke(team.scope, team.admin, theirs.id, 8, stamp())).status).toBe(
        "not_found",
      );
      const changes = await changesOf(team.scope);
      expect(changes.map((c) => c.kind)).toEqual([
        "api_key_revoked",
        "api_key_created",
        "member_added",
      ]);
      expect(changes[0]).toEqual({
        id: change.id,
        createdAt: change.createdAt,
        kind: "api_key_revoked",
        apiKeyId: key.id,
        prefix: "cl_sk_",
        last4: key.last4,
        by: { kind: "user", id: team.admin },
      });
      expect((await changesOf(other.scope)).map((c) => c.kind)).toEqual(["api_key_created"]);
    });

    // A backend that runs writes at once must still record each change once (ADR 0057: on Postgres,
    // a lock on the workspace's row or serializable isolation).
    it("records one change for two revokes of a key, or two adds of a member, at once", async () => {
      const { apiKeyStore, workspaceStore, seedUser } = harness();
      const team = await newTeam();
      const { key } = newKey();
      await apiKeyStore.create(team.scope, team.admin, key, stamp());
      const email = `dana-${unique()}@example.test`;
      await seedUser(email);
      const before = (await changesOf(team.scope)).length;
      const statuses = await Promise.all([
        apiKeyStore.revoke(team.scope, team.admin, key.id, 6, stamp()),
        apiKeyStore.revoke(team.scope, team.admin, key.id, 7, stamp()),
        workspaceStore.addMember(
          team.as(team.admin),
          { email, role: "member", createdAt: 8 },
          stamp(),
        ),
        workspaceStore.addMember(
          team.as(team.admin),
          { email, role: "admin", createdAt: 9 },
          stamp(),
        ),
      ]).then((results) => results.map((r) => r.status));
      // Both revokes answer the key revoked, and both adds the member, as they do one after another.
      expect(statuses).toEqual(["revoked", "revoked", "member", "member"]);
      const changes = await changesOf(team.scope);
      expect(changes).toHaveLength(before + 2);
      expect(changes.filter((c) => c.kind === "api_key_revoked")).toHaveLength(1);
      const added = changes.filter((c) => c.kind === "member_added");
      expect(added).toHaveLength(1);
      // The change names the role of the add that inserted the membership, not of the other.
      const member = (await workspaceStore.listMembers(team.as(team.admin))).find(
        (m) => m.email === email,
      );
      expect(added[0]).toMatchObject({ userId: member?.userId, role: member?.role });
    });

    it("records a member added, a role changed, and a member removed, each once", async () => {
      const { workspaceStore, seedUser } = harness();
      const team = await newTeam();
      const email = `bob-${unique()}@example.test`;
      const bob = await seedUser(email);
      const us = team.as(team.admin);
      const [added, changed, removed] = [stamp(), stamp(), stamp()];
      await workspaceStore.addMember(us, { email, role: "member", createdAt: 1 }, added);
      expect((await workspaceStore.setMemberRole(us, bob, "admin", [], changed)).status).toBe(
        "updated",
      );
      expect((await workspaceStore.removeMember(us, bob, [], removed)).status).toBe("removed");
      const by = { kind: "user", id: team.admin };
      expect(await changesOf(team.scope)).toEqual([
        { ...removed, kind: "member_removed", userId: bob, by },
        { ...changed, kind: "member_role_changed", userId: bob, role: "admin", by },
        { ...added, kind: "member_added", userId: bob, role: "member", by },
      ]);
    });

    it("records each change of the send approval setting once, and none for setting the current value", async () => {
      const { workspaceStore } = harness();
      const [team, other] = [await newTeam(), await newTeam()];
      const us = team.as(team.admin);
      const [on, again, off] = [stamp(), stamp(), stamp()];
      await workspaceStore.setSendApprovalRequired(us, true, on);
      await workspaceStore.setSendApprovalRequired(us, true, again);
      await workspaceStore.setSendApprovalRequired(us, false, off);
      // Off by default: setting off in another workspace records nothing.
      await workspaceStore.setSendApprovalRequired(other.as(other.admin), false, stamp());
      const by = { kind: "user", id: team.admin };
      expect(await changesOf(team.scope)).toEqual([
        { ...off, kind: "send_approval_setting_changed", required: false, by },
        { ...on, kind: "send_approval_setting_changed", required: true, by },
      ]);
      expect(await changesOf(other.scope)).toEqual([]);
    });

    /**
     * Two workspaces, each with a key; ours has a member, an installation admin, and an admin of
     * both workspaces; theirs a member.
     */
    async function refusalFixture() {
      const { apiKeyStore, workspaceStore, seedUser } = harness();
      const [team, other] = [await newTeam(), await newTeam()];
      const bob = await addUser(team, "member");
      const root = await addUser(team, "admin");
      const x = await addUser(other, "member");
      const bothEmail = `both-${unique()}@example.test`;
      const both = await seedUser(bothEmail);
      for (const t of [team, other]) {
        const added = await workspaceStore.addMember(
          t.as(t.admin),
          { email: bothEmail, role: "admin", createdAt: 1 },
          stamp(),
        );
        expect(added.status).toBe("member");
      }
      const [ourKey, theirKey] = [newKey().key, newKey().key];
      await apiKeyStore.create(team.scope, team.admin, ourKey, stamp());
      await apiKeyStore.create(other.scope, other.admin, theirKey, stamp());
      return { team, other, bob, root, x, both, theirKey };
    }
    type RefusalFixture = Awaited<ReturnType<typeof refusalFixture>>;

    // Each write that changes nothing, or that a guard refuses, with what it answers (ADR 0057).
    const refusals: Array<[string, (f: RefusalFixture) => Promise<unknown>, string]> = [
      [
        "adding a member already added, with their role",
        (f) =>
          harness().workspaceStore.addMember(
            f.team.as(f.team.admin),
            { email: f.bob.email, role: "member", createdAt: 9 },
            stamp(),
          ),
        "member",
      ],
      [
        "adding a member already added, with another role",
        (f) =>
          harness().workspaceStore.addMember(
            f.team.as(f.team.admin),
            { email: f.bob.email, role: "admin", createdAt: 9 },
            stamp(),
          ),
        "member",
      ],
      [
        "adding an address no user signed in with",
        (f) =>
          harness().workspaceStore.addMember(
            f.team.as(f.team.admin),
            { email: `nobody-${unique()}@example.test`, role: "member", createdAt: 9 },
            stamp(),
          ),
        "user_not_found",
      ],
      [
        "a member adding a member",
        async (f) => {
          const email = `carl-${unique()}@example.test`;
          await harness().seedUser(email);
          return harness().workspaceStore.addMember(
            f.team.as(f.bob.userId),
            { email, role: "member", createdAt: 9 },
            stamp(),
          );
        },
        "actor_not_admin",
      ],
      [
        "setting a member's role to the one they have",
        (f) =>
          harness().workspaceStore.setMemberRole(
            f.team.as(f.team.admin),
            f.bob.userId,
            "member",
            [],
            stamp(),
          ),
        "updated",
      ],
      [
        "demoting the last admin",
        async () => {
          // A workspace whose creator is its only admin.
          const alone = await newTeam();
          return harness().workspaceStore.setMemberRole(
            alone.as(alone.admin),
            alone.admin,
            "member",
            [],
            stamp(),
          );
        },
        "last_admin",
      ],
      [
        "removing the last admin",
        async () => {
          const alone = await newTeam();
          return harness().workspaceStore.removeMember(
            alone.as(alone.admin),
            alone.admin,
            [],
            stamp(),
          );
        },
        "last_admin",
      ],
      [
        "demoting an installation admin",
        (f) =>
          harness().workspaceStore.setMemberRole(
            f.team.as(f.team.admin),
            f.root.userId,
            "member",
            [f.root.email],
            stamp(),
          ),
        "installation_admin",
      ],
      [
        "removing an installation admin",
        (f) =>
          harness().workspaceStore.removeMember(
            f.team.as(f.team.admin),
            f.root.userId,
            [f.root.email],
            stamp(),
          ),
        "installation_admin",
      ],
      [
        "setting the role of another workspace's member",
        (f) =>
          harness().workspaceStore.setMemberRole(
            f.team.as(f.team.admin),
            f.x.userId,
            "admin",
            [],
            stamp(),
          ),
        "not_found",
      ],
      [
        "removing another workspace's member",
        (f) =>
          harness().workspaceStore.removeMember(f.team.as(f.team.admin), f.x.userId, [], stamp()),
        "not_found",
      ],
      [
        "removing a user who is no member",
        (f) =>
          harness().workspaceStore.removeMember(
            f.team.as(f.team.admin),
            `usr_unknown_${unique()}`,
            [],
            stamp(),
          ),
        "not_found",
      ],
      [
        "a member setting a role",
        (f) =>
          harness().workspaceStore.setMemberRole(
            f.team.as(f.bob.userId),
            f.bob.userId,
            "admin",
            [],
            stamp(),
          ),
        "actor_not_admin",
      ],
      [
        "a member removing a member",
        (f) =>
          harness().workspaceStore.removeMember(
            f.team.as(f.bob.userId),
            f.root.userId,
            [],
            stamp(),
          ),
        "actor_not_admin",
      ],
      [
        "creating a key in a scope that pairs our workspace with their project, as an admin of both",
        (f) =>
          harness().apiKeyStore.create(
            scopeForTest(f.team.workspaceId, f.other.projectId),
            f.both,
            newKey().key,
            stamp(),
          ),
        "actor_not_admin",
      ],
      [
        "revoking their key in that scope, as an admin of both",
        (f) =>
          harness().apiKeyStore.revoke(
            scopeForTest(f.team.workspaceId, f.other.projectId),
            f.both,
            f.theirKey.id,
            9,
            stamp(),
          ),
        "actor_not_admin",
      ],
      [
        "revoking another project's key in our scope",
        (f) => harness().apiKeyStore.revoke(f.team.scope, f.team.admin, f.theirKey.id, 9, stamp()),
        "not_found",
      ],
      [
        "a member creating a key",
        (f) => harness().apiKeyStore.create(f.team.scope, f.bob.userId, newKey().key, stamp()),
        "actor_not_admin",
      ],
      [
        "setting send approval to the value it has",
        (f) =>
          harness().workspaceStore.setSendApprovalRequired(f.team.as(f.team.admin), false, stamp()),
        "updated",
      ],
      [
        "a member turning send approval on",
        (f) =>
          harness().workspaceStore.setSendApprovalRequired(f.team.as(f.bob.userId), true, stamp()),
        "actor_not_admin",
      ],
      [
        "an admin of the other workspace turning ours on",
        (f) =>
          harness().workspaceStore.setSendApprovalRequired(f.team.as(f.other.admin), true, stamp()),
        "actor_not_admin",
      ],
    ];

    it.each(refusals)("records nothing for %s", async (_name, write, status) => {
      const f = await refusalFixture();
      const before = [await changesOf(f.team.scope), await changesOf(f.other.scope)];
      expect(await write(f)).toMatchObject({ status });
      expect([await changesOf(f.team.scope), await changesOf(f.other.scope)]).toEqual(before);
    });

    // Not a call that chose them (ADR 0057): an installation admin's sign-in follows ADMIN_EMAILS.
    it("records nothing for an installation admin's sign-in memberships, or their undo", async () => {
      const { workspaceStore } = harness();
      const f = await refusalFixture();
      const before = await changesOf(f.team.scope);
      await workspaceStore.ensureInstallationAdminMemberships(f.bob.userId, [f.bob.email], 9);
      await workspaceStore.removeInstallationAdminMemberships(f.bob.userId, [f.bob.email]);
      expect(await changesOf(f.team.scope)).toEqual(before);
    });

    it("lists a project's key changes and its workspace's member changes, never another project's or workspace's", async () => {
      const { apiKeyStore, seedProject } = harness();
      const [team, other] = [await newTeam(), await newTeam()];
      const second = scopeForTest(team.workspaceId, await seedProject(team.workspaceId));
      const ours = newKey().key;
      await apiKeyStore.create(team.scope, team.admin, ours, stamp());
      await apiKeyStore.create(second, team.admin, newKey().key, stamp());
      await apiKeyStore.create(other.scope, other.admin, newKey().key, stamp());
      const bob = await addUser(team, "member");
      await addUser(other, "member");

      const listed = await changesOf(team.scope);
      expect(
        listed.map((c) => [
          c.kind,
          "apiKeyId" in c
            ? c.apiKeyId
            : "userId" in c
              ? c.userId
              : "required" in c
                ? c.required
                : null,
        ]),
      ).toEqual([
        ["member_added", bob.userId],
        ["api_key_created", ours.id],
      ]);
      // The second project lists its own key and the same member change.
      expect((await changesOf(second)).map((c) => c.kind)).toEqual([
        "member_added",
        "api_key_created",
      ]);
      // A scope that pairs another workspace's project with ours lists only our member change.
      const crossed = scopeForTest(team.workspaceId, other.projectId);
      expect((await changesOf(crossed)).map((c) => c.kind)).toEqual(["member_added"]);
    });

    it("pages newest first after a position, ties by ID, at most the limit", async () => {
      const { workspaceStore, apiKeyStore, seedUser } = harness();
      const team = await newTeam();
      const us = team.as(team.admin);
      const at = 1_900_000_000_000 + counter;
      // A key change and two member changes at one time.
      const ids = ["chg_b", "chg_a", "chg_c"].map((id) => `${id}_${unique()}`);
      await apiKeyStore.create(team.scope, team.admin, newKey().key, {
        id: ids[0]!,
        createdAt: at,
      });
      for (const id of ids.slice(1)) {
        const email = `tie-${unique()}@example.test`;
        await seedUser(email);
        await workspaceStore.addMember(
          us,
          { email, role: "member", createdAt: at },
          {
            id,
            createdAt: at,
          },
        );
      }
      const tied = [...ids].sort().reverse();
      const read = (limit: number, after: { at: number; id: string } | null) =>
        harness().workspaceChanges.list(team.scope, { limit, after });
      const ids2 = async (limit: number, after: { at: number; id: string } | null) =>
        (await read(limit, after)).rows.map((c) => c.id);
      expect(await ids2(2, null)).toEqual(tied.slice(0, 2));
      expect(await ids2(2, { at, id: tied[0]! })).toEqual(tied.slice(1, 3));
      expect(await ids2(10, { at, id: tied[2]! })).toEqual([]);
      expect(await ids2(10, { at: at + 1, id: "" })).toEqual(tied);
      // A read that filled its limit says where it stopped; one that reached the end says none.
      expect((await read(2, null)).stoppedAt).toEqual({ at, id: tied[1]! });
      expect((await read(10, { at: at + 1, id: "" })).stoppedAt).toBeNull();
    });

    it("holds no key, hash, address, or key name", async () => {
      const { apiKeyStore } = harness();
      const team = await newTeam();
      const { key, secret } = newKey();
      await apiKeyStore.create(team.scope, team.admin, key, stamp());
      await apiKeyStore.revoke(team.scope, team.admin, key.id, 5, stamp());
      const bob = await addUser(team, "member");
      const stored = JSON.stringify(await changesOf(team.scope));
      // A key's name is text a person wrote (ADR 0026); its entries name it by ID and redacted form.
      for (const secretValue of [secret, key.keyHash, bob.email, team.adminEmail, key.name]) {
        expect(stored).not.toContain(secretValue);
      }
    });
  });
}
