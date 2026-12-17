// SPDX-License-Identifier: AGPL-3.0-only
import {
  hashApiKey,
  type ApiKeyStore,
  type ControlStore,
  type WorkspaceStore,
} from "@customer-lite/core";
import {
  actorScopeForTest,
  scopeForTest,
  workspaceScopeForTest,
} from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";

// A project's API keys in the control plane (ADR 0026, ADR 0041). Every
// control-plane adapter runs this suite: `ApiKeyStore` creates, lists, and
// revokes a project's keys for its workspace's admins, and
// `ControlStore.findApiKey` is the lookup that authenticates every key request.
// The ControlStore suite holds the key's recorded use.

export interface ApiKeyStoreHarness {
  apiKeyStore: ApiKeyStore;
  workspaceStore: WorkspaceStore;
  controlStore: ControlStore;
  /** Inserts a new user, as sign-in would, with this address (in normal form) or a unique one, and returns its ID. */
  seedUser(email?: string): Promise<string>;
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;
/** The ID and time of the change a write may record (ADR 0057). */
const stamp = () => ({ id: `chg_contract_${unique()}`, createdAt: 1_700_000_000_000 + counter });

/** A key as `apiKeys.create` would store it, and its plaintext, which the store never sees. */
function newKey(idempotencyKey: string | null = null, name: string | null = "Web server") {
  const secret = `cl_sk_contract_${unique()}_abcd`;
  return {
    secret,
    key: {
      id: `key_${unique()}`,
      name,
      keyHash: hashApiKey(secret),
      prefix: "cl_sk_",
      last4: secret.slice(-4),
      createdAt: 1_700_000_000_000 + counter,
      idempotencyKey,
    },
  };
}

export function describeApiKeyStore(name: string, harness: () => ApiKeyStoreHarness): void {
  describe(`ApiKeyStore contract: ${name}`, () => {
    /** A workspace whose creator is its only admin, a member, and one project. */
    async function newTeam() {
      const { workspaceStore, seedUser } = harness();
      const admin = await seedUser();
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
      const memberEmail = `member-${unique()}@example.test`;
      const member = await seedUser(memberEmail);
      const added = await workspaceStore.addMember(
        workspaceScopeForTest(workspaceId, admin),
        {
          email: memberEmail,
          role: "member",
          createdAt: 2,
        },
        stamp(),
      );
      expect(added.status).toBe("member");
      return { admin, member, workspaceId, projectId, scope: scopeForTest(workspaceId, projectId) };
    }

    const viewOf = (key: ReturnType<typeof newKey>["key"], createdBy: string) => ({
      id: key.id,
      name: key.name,
      prefix: "cl_sk_",
      last4: key.last4,
      createdAt: key.createdAt,
      createdBy,
      revokedAt: null,
      lastUsedAt: null,
    });

    it("stores an admin's key, which then authenticates for its project by its ID", async () => {
      const { apiKeyStore, controlStore } = harness();
      const team = await newTeam();
      const { key } = newKey();
      expect(await apiKeyStore.create(team.scope, team.admin, key, stamp())).toEqual({
        status: "created",
        key: viewOf(key, team.admin),
      });
      expect(await controlStore.findApiKey(key.keyHash)).toEqual({
        keyId: key.id,
        project: { workspaceId: team.workspaceId, projectId: team.projectId },
        lastUsedAt: null,
      });
      expect(await apiKeyStore.list(team.scope)).toEqual([viewOf(key, team.admin)]);
    });

    it("stores a key without a name as null, and names are not unique", async () => {
      const { apiKeyStore } = harness();
      const team = await newTeam();
      const unnamed = newKey(null, null).key;
      const [first, second] = [newKey().key, newKey().key];
      for (const key of [unnamed, first, second]) {
        await apiKeyStore.create(team.scope, team.admin, key, stamp());
      }
      expect((await apiKeyStore.list(team.scope)).map((k) => k.name)).toEqual([
        null,
        "Web server",
        "Web server",
      ]);
    });

    it("refuses a member, and a user of no membership, with actor_not_admin, and stores nothing", async () => {
      const { apiKeyStore, controlStore, seedUser } = harness();
      const team = await newTeam();
      const stranger = await seedUser();
      for (const actor of [team.member, stranger]) {
        const { key } = newKey();
        expect(await apiKeyStore.create(team.scope, actor, key, stamp())).toEqual({
          status: "actor_not_admin",
        });
        expect(await controlStore.findApiKey(key.keyHash)).toBeNull();
      }
      expect(await apiKeyStore.list(team.scope)).toEqual([]);
    });

    it("refuses the admin of another workspace, even for a project of theirs named in the scope", async () => {
      const { apiKeyStore, controlStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      const { key } = newKey();
      // A scope that pairs their project with our workspace, as no core/auth path mints one.
      const crossed = scopeForTest(ours.workspaceId, theirs.projectId);
      expect(await apiKeyStore.create(crossed, ours.admin, key, stamp())).toEqual({
        status: "actor_not_admin",
      });
      expect(await controlStore.findApiKey(key.keyHash)).toBeNull();
    });

    it("writes only to a project of the scope's own workspace, even for an admin of both", async () => {
      const { apiKeyStore, workspaceStore, controlStore, seedUser } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      // Our admin is made an admin of their workspace too, so only the scope's pairing refuses.
      const email = `both-${unique()}@example.test`;
      const both = await seedUser(email);
      for (const team of [ours, theirs]) {
        const added = await workspaceStore.addMember(
          workspaceScopeForTest(team.workspaceId, team.admin),
          { email, role: "admin", createdAt: 3 },
          stamp(),
        );
        expect(added.status).toBe("member");
      }
      const theirKey = newKey().key;
      await apiKeyStore.create(theirs.scope, theirs.admin, theirKey, stamp());
      const crossed = scopeForTest(ours.workspaceId, theirs.projectId);
      const { key } = newKey();
      expect(await apiKeyStore.create(crossed, both, key, stamp())).toEqual({
        status: "actor_not_admin",
      });
      expect(await controlStore.findApiKey(key.keyHash)).toBeNull();
      expect(await apiKeyStore.revoke(crossed, both, theirKey.id, 5_000, stamp())).toEqual({
        status: "actor_not_admin",
      });
      expect(await controlStore.findApiKey(theirKey.keyHash)).not.toBeNull();
    });

    it("returns the key a repeated idempotency key created, and stores nothing", async () => {
      const { apiKeyStore, controlStore } = harness();
      const team = await newTeam();
      const first = newKey("once").key;
      await apiKeyStore.create(team.scope, team.admin, first, stamp());
      const again = newKey("once").key;
      expect(await apiKeyStore.create(team.scope, team.admin, again, stamp())).toEqual({
        status: "duplicate",
        key: viewOf(first, team.admin),
      });
      expect(await controlStore.findApiKey(again.keyHash)).toBeNull();
    });

    it("never matches an idempotency key across projects", async () => {
      const { apiKeyStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      await apiKeyStore.create(theirs.scope, theirs.admin, newKey("shared").key, stamp());
      const ourKey = newKey("shared").key;
      expect(await apiKeyStore.create(ours.scope, ours.admin, ourKey, stamp())).toEqual({
        status: "created",
        key: viewOf(ourKey, ours.admin),
      });
    });

    it("gives concurrent creates with one idempotency key one created and duplicates of it", async () => {
      const { apiKeyStore } = harness();
      const team = await newTeam();
      const results = await Promise.all(
        [1, 2].map(() => apiKeyStore.create(team.scope, team.admin, newKey("same").key, stamp())),
      );
      const created = results.filter((r) => r.status === "created");
      expect(created).toHaveLength(1);
      expect(results.filter((r) => r.status === "duplicate")).toEqual([
        { status: "duplicate", key: (created[0] as { key: unknown }).key },
      ]);
      // The duplicate wrote no key of its own.
      expect(await apiKeyStore.list(team.scope)).toEqual([(created[0] as { key: unknown }).key]);
    });

    it("lists only the scope's project's keys, oldest first", async () => {
      const { apiKeyStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      await apiKeyStore.create(theirs.scope, theirs.admin, newKey().key, stamp());
      const [a, b] = [newKey().key, newKey().key];
      await apiKeyStore.create(ours.scope, ours.admin, b, stamp());
      await apiKeyStore.create(ours.scope, ours.admin, a, stamp());
      const listed = await apiKeyStore.list(ours.scope);
      expect(listed.map((k) => k.id)).toEqual([a, b].map((k) => k.id));
      // The record carries no hash or secret, under any name.
      expect(JSON.stringify(listed)).not.toContain(a.keyHash);
    });

    it("revokes a key at once, and revoking it again gives it unchanged", async () => {
      const { apiKeyStore, controlStore } = harness();
      const team = await newTeam();
      const { key } = newKey();
      await apiKeyStore.create(team.scope, team.admin, key, stamp());
      const revoked = { ...viewOf(key, team.admin), revokedAt: 5_000 };
      expect(await apiKeyStore.revoke(team.scope, team.admin, key.id, 5_000, stamp())).toEqual({
        status: "revoked",
        key: revoked,
      });
      expect(await controlStore.findApiKey(key.keyHash)).toBeNull();
      expect(await apiKeyStore.revoke(team.scope, team.admin, key.id, 9_000, stamp())).toEqual({
        status: "revoked",
        key: revoked,
      });
      expect(await apiKeyStore.list(team.scope)).toEqual([revoked]);
    });

    it("refuses a member's revoke with actor_not_admin, and the key keeps authenticating", async () => {
      const { apiKeyStore, controlStore } = harness();
      const team = await newTeam();
      const { key } = newKey();
      await apiKeyStore.create(team.scope, team.admin, key, stamp());
      expect(await apiKeyStore.revoke(team.scope, team.member, key.id, 5_000, stamp())).toEqual({
        status: "actor_not_admin",
      });
      expect(await controlStore.findApiKey(key.keyHash)).not.toBeNull();
    });

    it("answers not_found for another project's key, which keeps authenticating", async () => {
      const { apiKeyStore, controlStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      const { key } = newKey();
      await apiKeyStore.create(theirs.scope, theirs.admin, key, stamp());
      expect(await apiKeyStore.revoke(ours.scope, ours.admin, key.id, 5_000, stamp())).toEqual({
        status: "not_found",
      });
      expect(
        await apiKeyStore.revoke(ours.scope, ours.admin, "key_unknown", 5_000, stamp()),
      ).toEqual({
        status: "not_found",
      });
      expect(await controlStore.findApiKey(key.keyHash)).not.toBeNull();
    });
  });
}
