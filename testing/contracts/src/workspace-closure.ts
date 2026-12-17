// SPDX-License-Identifier: AGPL-3.0-only
import { hashApiKey } from "@customer-lite/core";
import { actorScopeForTest, scopeForTest } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import type { ControlStoreHarness } from "./control-store-harness";

// A closed workspace in the control plane (ADR 0064), part of the ControlStore suite: the lookups
// `core/auth` resolves a credential or a selection through find nothing of a closed workspace, as
// if it did not exist, while the lookup of the paths that only stop mail still finds its project;
// a reopen restores every one. The workspace suite checks the same for the workspace list.

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;

export function describeClosedWorkspaceLookups(
  name: string,
  harness: () => ControlStoreHarness,
): void {
  describe(`closed workspace lookups contract: ${name}`, () => {
    async function seedWorkspace() {
      const h = harness();
      const admin = await h.seedUser();
      const member = await h.seedUser();
      const workspaceId = `wsp_contract_${unique()}`;
      const projectId = `prj_contract_${unique()}`;
      await h.seedWorkspace(admin, {
        id: workspaceId,
        name: "Acme",
        createdAt: 1_700_000_000_000,
        idempotencyKey: null,
        projectId,
        organization: { kind: "new" as const, id: `org_${workspaceId}` },
      });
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
      const keyHash = hashApiKey(`cl_sk_contract_${unique()}_abcd`);
      const key = await h.apiKeyStore.create(
        scopeForTest(workspaceId, projectId),
        admin,
        {
          id: `key_${unique()}`,
          name: "Web server",
          keyHash,
          prefix: "cl_sk_",
          last4: "abcd",
          createdAt: 1_700_000_000_000,
          idempotencyKey: null,
        },
        { id: `chg_contract_${unique()}`, createdAt: 1_700_000_000_000 },
      );
      expect(key.status).toBe("created");
      return { h, admin, member, workspaceId, projectId, keyHash };
    }

    it("finds nothing of a closed workspace through the lookups of credentials and selections", async () => {
      const { h, admin, workspaceId, projectId, keyHash } = await seedWorkspace();
      const actor = actorScopeForTest(admin);
      expect(await h.controlStore.findApiKey(keyHash)).not.toBeNull();
      await h.closeWorkspace(workspaceId, 1_700_000_000_001);
      expect(await h.controlStore.findApiKey(keyHash)).toBeNull();
      expect(await h.controlStore.findMembershipRole(workspaceId, admin)).toBeNull();
      expect(await h.controlStore.findProjectRole(projectId, admin)).toBeNull();
      expect(await h.controlStore.findOpenProject(projectId)).toBeNull();
      expect(await h.controlStore.listMemberGrants(actor, 1_700_000_000_002)).toEqual([]);
      // Unsubscribe links and provider events still reach the project, whose store decides.
      expect(await h.controlStore.findProject(projectId)).toEqual({ workspaceId, projectId });
    });

    it("finds all of it again after a reopen, as before the closure", async () => {
      const { h, admin, workspaceId, projectId, keyHash } = await seedWorkspace();
      const actor = actorScopeForTest(admin);
      await h.closeWorkspace(workspaceId, 1_700_000_000_001);
      await h.reopenWorkspace(workspaceId);
      expect(await h.controlStore.findApiKey(keyHash)).toMatchObject({
        project: { workspaceId, projectId },
      });
      expect(await h.controlStore.findMembershipRole(workspaceId, admin)).toBe("admin");
      expect(await h.controlStore.findProjectRole(projectId, admin)).toEqual({
        project: { workspaceId, projectId },
        role: "admin",
      });
      expect(await h.controlStore.findOpenProject(projectId)).toEqual({ workspaceId, projectId });
      expect(await h.controlStore.listMemberGrants(actor, 1_700_000_000_002)).toHaveLength(1);
    });

    it("leaves another workspace of the same user open", async () => {
      const closed = await seedWorkspace();
      const other = `wsp_contract_${unique()}`;
      await closed.h.seedWorkspace(closed.admin, {
        id: other,
        name: "Other",
        createdAt: 1_700_000_000_000,
        idempotencyKey: null,
        projectId: `prj_contract_${unique()}`,
        organization: { kind: "new" as const, id: `org_${other}` },
      });
      await closed.h.closeWorkspace(closed.workspaceId, 1_700_000_000_001);
      expect(await closed.h.controlStore.findMembershipRole(other, closed.admin)).toBe("admin");
    });

    it("lists the verified addresses of a workspace's admins, not its members'", async () => {
      const { h, admin, member, workspaceId } = await seedWorkspace();
      await h.addMember(workspaceId, member, "member");
      expect(await h.controlStore.adminAddressesOf(workspaceId)).toEqual([
        (await h.controlStore.findUser(admin))!.email,
      ]);
      expect(await h.controlStore.adminAddressesOf(`wsp_unknown_${unique()}`)).toEqual([]);
    });
  });
}
