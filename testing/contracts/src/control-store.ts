// SPDX-License-Identifier: AGPL-3.0-only
import { hashApiKey } from "@customer-lite/core";
import { actorScopeForTest, scopeForTest } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import type { ControlStoreHarness } from "./control-store-harness";
import { describeGrantStore } from "./grant-store";
import { describeClosedWorkspaceLookups } from "./workspace-closure";

// The ControlStore contract (ADR 0009): the control plane's cross-project lookups that `core/auth`
// resolves every credential and selection through, a key's and a grant's conditional last use
// (ADR 0026, ADR 0051), the users and organization admins system mail reaches (ADR 0068), and the
// closed and purged workspaces these lookups find nothing of (ADR 0064). Every control-plane
// adapter runs this suite. It seeds workspaces through its harness, not through `WorkspaceStore` or
// `SenderSetupStore`, so a target runs it before it has those stores. The workspace suites also
// check these reads against the writes of `WorkspaceStore`.

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;
/** The ID and time of the change a write may record (ADR 0057). */
const stamp = () => ({ id: `chg_contract_${unique()}`, createdAt: 1_700_000_000_000 + counter });
const newWorkspace = (name = "Acme") => ({
  id: `wsp_contract_${unique()}`,
  name,
  createdAt: 1_700_000_000_000 + counter,
  idempotencyKey: null,
  projectId: `prj_contract_${unique()}`,
  organization: { kind: "new" as const, id: `org_contract_${unique()}` },
});

export function describeControlStore(name: string, harness: () => ControlStoreHarness): void {
  describeGrantStore(name, harness);
  describeClosedWorkspaceLookups(name, harness);

  describe(`ControlStore contract: ${name}`, () => {
    /** A workspace made by a new user, its admin, with one project, an API key, and a grant. */
    async function seedTeam() {
      const h = harness();
      const admin = await h.seedUser();
      const workspace = newWorkspace();
      await h.seedWorkspace(admin, workspace);
      const { id: workspaceId, projectId } = workspace;
      const keyHash = hashApiKey(`cl_sk_contract_${unique()}_abcd`);
      const key = {
        id: `key_${unique()}`,
        name: "Web server",
        keyHash,
        prefix: "cl_sk_",
        last4: "abcd",
        createdAt: 1_700_000_000_000,
        idempotencyKey: null,
      };
      const createdKey = await h.apiKeyStore.create(
        scopeForTest(workspaceId, projectId),
        admin,
        key,
        stamp(),
      );
      expect(createdKey.status).toBe("created");
      const grant = {
        id: `grt_contract_${unique()}`,
        userId: admin,
        clientId: "https://client.test/oauth/metadata.json",
        workspaceId,
        projectId,
        apiScopes: ["read" as const],
        createdAt: 1_700_000_000_000,
        expiresAt: 1_707_776_000_000,
        revokedAt: null,
        lastUsedAt: null,
      };
      await h.controlStore.insertGrant(grant);
      return { h, admin, workspaceId, projectId, keyId: key.id, keyHash };
    }

    it("finds a key by its hash with its project and last use, and nothing for an unknown hash", async () => {
      const { h, workspaceId, projectId, keyId, keyHash } = await seedTeam();
      expect(await h.controlStore.findApiKey(keyHash)).toEqual({
        keyId,
        project: { workspaceId, projectId },
        lastUsedAt: null,
      });
      expect(await h.controlStore.findApiKey(hashApiKey(`cl_sk_unknown_${unique()}`))).toBeNull();
    });

    it("records a key's use unless a later one is recorded, which findApiKey and the key list show", async () => {
      const { h, workspaceId, projectId, keyId, keyHash } = await seedTeam();
      const lastUsed = async () => ({
        found: (await h.controlStore.findApiKey(keyHash))?.lastUsedAt,
        listed: (await h.apiKeyStore.list(scopeForTest(workspaceId, projectId)))[0]?.lastUsedAt,
      });
      await h.controlStore.recordApiKeyUse({
        projectId,
        keyId,
        at: 10_000,
        unlessUsedAfter: 9_000,
      });
      expect(await lastUsed()).toEqual({ found: 10_000, listed: 10_000 });
      // A concurrent request that read the key before the first write writes nothing.
      await h.controlStore.recordApiKeyUse({
        projectId,
        keyId,
        at: 10_500,
        unlessUsedAfter: 9_500,
      });
      expect(await lastUsed()).toEqual({ found: 10_000, listed: 10_000 });
      // A recorded use exactly as old as the interval is replaced.
      await h.controlStore.recordApiKeyUse({
        projectId,
        keyId,
        at: 20_000,
        unlessUsedAfter: 10_000,
      });
      expect(await lastUsed()).toEqual({ found: 20_000, listed: 20_000 });
    });

    it("records no use of a key under another project's ID, and none of a revoked key", async () => {
      const [ours, theirs] = [await seedTeam(), await seedTeam()];
      const { controlStore, apiKeyStore } = ours.h;
      await controlStore.recordApiKeyUse({
        projectId: ours.projectId,
        keyId: theirs.keyId,
        at: 10_000,
        unlessUsedAfter: 9_000,
      });
      expect((await controlStore.findApiKey(theirs.keyHash))?.lastUsedAt).toBeNull();
      const scope = scopeForTest(theirs.workspaceId, theirs.projectId);
      await apiKeyStore.revoke(scope, theirs.admin, theirs.keyId, 5_000, stamp());
      await controlStore.recordApiKeyUse({
        projectId: theirs.projectId,
        keyId: theirs.keyId,
        at: 10_000,
        unlessUsedAfter: 9_000,
      });
      expect(await controlStore.findApiKey(theirs.keyHash)).toBeNull();
      expect((await apiKeyStore.list(scope))[0]?.lastUsedAt).toBeNull();
    });

    it("finds an open workspace's project through both lookups, and nothing for an unknown ID", async () => {
      const { h, workspaceId, projectId } = await seedTeam();
      expect(await h.controlStore.findProject(projectId)).toEqual({ workspaceId, projectId });
      expect(await h.controlStore.findOpenProject(projectId)).toEqual({ workspaceId, projectId });
      expect(await h.controlStore.findProject(`prj_unknown_${unique()}`)).toBeNull();
      expect(await h.controlStore.findOpenProject(`prj_unknown_${unique()}`)).toBeNull();
    });

    it("finds a project's role only for a member of its workspace", async () => {
      const [ann, bob] = [await seedTeam(), await seedTeam()];
      expect(await ann.h.controlStore.findProjectRole(ann.projectId, ann.admin)).toEqual({
        project: { workspaceId: ann.workspaceId, projectId: ann.projectId },
        role: "admin",
      });
      expect(await ann.h.controlStore.findProjectRole(bob.projectId, ann.admin)).toBeNull();
      expect(
        await ann.h.controlStore.findProjectRole(`prj_unknown_${unique()}`, ann.admin),
      ).toBeNull();
      expect(await ann.h.controlStore.findMembershipRole(bob.workspaceId, ann.admin)).toBeNull();
    });

    it("finds nothing of a workspace whose purge has started, the late-event lookup included", async () => {
      const { h, admin, workspaceId, projectId, keyHash } = await seedTeam();
      await h.closeWorkspace(workspaceId, 1_700_000_000_001);
      // Closed but not yet purging: unsubscribe links and provider events still reach the store.
      expect(await h.controlStore.findProject(projectId)).toEqual({ workspaceId, projectId });
      await h.startPurge(workspaceId);
      expect(await h.controlStore.findProject(projectId)).toBeNull();
      expect(await h.controlStore.findOpenProject(projectId)).toBeNull();
      expect(await h.controlStore.findApiKey(keyHash)).toBeNull();
      expect(await h.controlStore.findMembershipRole(workspaceId, admin)).toBeNull();
      expect(await h.controlStore.findProjectRole(projectId, admin)).toBeNull();
      expect(
        await h.controlStore.listMemberGrants(actorScopeForTest(admin), 1_700_000_000_002),
      ).toEqual([]);
    });

    it("finds a user as sign-in wrote it, with whether the address is verified", async () => {
      const h = harness();
      const email = `user-${unique()}@example.test`;
      const userId = await h.seedUser(email);
      expect(await h.controlStore.findUser(userId)).toEqual({
        id: userId,
        email,
        emailVerified: true,
      });
      await h.unverifyUser(userId);
      expect(await h.controlStore.findUser(userId)).toEqual({
        id: userId,
        email,
        emailVerified: false,
      });
      expect(await h.controlStore.findUser(`usr_unknown_${unique()}`)).toBeNull();
    });

    it("lists the verified addresses of an organization's own admins only, for its billing mail", async () => {
      const h = harness();
      const email = async (id: string) => (await h.controlStore.findUser(id))!.email;
      const [creator, otherCreator, unverified] = [
        await h.seedUser(),
        await h.seedUser(),
        await h.seedUser(),
      ];
      const [ours, theirs] = [newWorkspace(), newWorkspace()];
      await h.seedWorkspace(creator, ours);
      await h.seedWorkspace(otherCreator, theirs);
      await h.addOrganizationAdmin(ours.organization.id, unverified);
      await h.unverifyUser(unverified);
      expect(await h.controlStore.organizationAdminAddressesOf(ours.organization.id)).toEqual([
        await email(creator),
      ]);
      expect(await h.controlStore.organizationAdminAddressesOf(theirs.organization.id)).toEqual([
        await email(otherCreator),
      ]);
      expect(await h.controlStore.organizationAdminAddressesOf(`org_${unique()}`)).toEqual([]);
    });

    it("names a workspace's verified admins as its approvers, and none of an unknown one", async () => {
      const { h, admin, workspaceId } = await seedTeam();
      const [member, unverifiedAdmin] = [await h.seedUser(), await h.seedUser()];
      await h.addMember(workspaceId, member, "member");
      await h.addMember(workspaceId, unverifiedAdmin, "admin");
      await h.unverifyUser(unverifiedAdmin);
      expect(await h.controlStore.approversOf(workspaceId)).toEqual([
        { id: admin, email: (await h.controlStore.findUser(admin))!.email },
      ]);
      expect(await h.controlStore.approversOf(`wsp_unknown_${unique()}`)).toEqual([]);
    });

    it("reads whether a workspace requires send approval, false for an unknown one", async () => {
      const [ours, theirs] = [await seedTeam(), await seedTeam()];
      expect(await ours.h.controlStore.sendApprovalRequired(ours.workspaceId)).toBe(false);
      await ours.h.requireSendApproval(ours.workspaceId);
      expect(await ours.h.controlStore.sendApprovalRequired(ours.workspaceId)).toBe(true);
      expect(await ours.h.controlStore.sendApprovalRequired(theirs.workspaceId)).toBe(false);
      expect(await ours.h.controlStore.sendApprovalRequired(`wsp_unknown_${unique()}`)).toBe(false);
    });

    it("reads a member's role in the workspace and the project", async () => {
      const { h, workspaceId, projectId } = await seedTeam();
      const member = await h.seedUser();
      await h.addMember(workspaceId, member, "member");
      expect(await h.controlStore.findMembershipRole(workspaceId, member)).toBe("member");
      expect(await h.controlStore.findProjectRole(projectId, member)).toEqual({
        project: { workspaceId, projectId },
        role: "member",
      });
    });

    it("names an organization's admins, not its workspaces' members, with its workspaces oldest first", async () => {
      const { h, creator, first, second, organizationId } = await seedOrganizationOfTwo();
      const [member, outsider] = [await h.seedUser(), await h.seedUser()];
      await h.addMember(first.id, member, "admin");
      await h.closeWorkspace(second.id, 5);
      expect(await h.controlStore.isOrganizationAdmin(organizationId, creator)).toBe(true);
      expect(await h.controlStore.isOrganizationAdmin(organizationId, member)).toBe(false);
      expect(await h.controlStore.isOrganizationAdmin(`org_${unique()}`, creator)).toBe(false);
      expect(await h.controlStore.adminOrganizationsOf(creator)).toEqual([
        {
          id: organizationId,
          name: first.name,
          createdAt: first.createdAt,
          workspaces: [
            { id: first.id, name: first.name, closed: false },
            { id: second.id, name: second.name, closed: true },
          ],
        },
      ]);
      expect(await h.controlStore.adminOrganizationsOf(member)).toEqual([]);
      // An admin of the organization only, in none of its workspaces, sees it too.
      await h.addOrganizationAdmin(organizationId, outsider);
      expect(await h.controlStore.isOrganizationAdmin(organizationId, outsider)).toBe(true);
      expect((await h.controlStore.adminOrganizationsOf(outsider)).map((o) => o.id)).toEqual([
        organizationId,
      ]);
    });

    /** Two workspaces of one organization, as workspaces.create makes a second one in it. */
    async function seedOrganizationOfTwo() {
      const h = harness();
      const creator = await h.seedUser();
      const first = newWorkspace();
      await h.seedWorkspace(creator, first);
      const second = {
        ...newWorkspace("Second"),
        organization: { kind: "existing" as const, id: first.organization.id },
      };
      await h.seedWorkspace(creator, second);
      return { h, creator, first, second, organizationId: first.organization.id };
    }
  });
}
