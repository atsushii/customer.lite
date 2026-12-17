// SPDX-License-Identifier: AGPL-3.0-only
import type { GrantRecord } from "@customer-lite/core";
import { actorScopeForTest } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import type { ControlStoreHarness } from "./control-store-harness";

// The grants of MCP OAuth (ADR 0051), which core owns behind `ControlStore`: part of the
// ControlStore suite.

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;

export function describeGrantStore(name: string, harness: () => ControlStoreHarness): void {
  describe(`grant store contract: ${name}`, () => {
    async function grantOf(overrides: Partial<GrantRecord> = {}): Promise<GrantRecord> {
      const { seedWorkspace, seedUser } = harness();
      const userId = await seedUser();
      const workspaceId = `wsp_contract_${unique()}`;
      const projectId = `prj_contract_${unique()}`;
      await seedWorkspace(userId, {
        id: workspaceId,
        name: "Acme",
        createdAt: 1_700_000_000_000,
        idempotencyKey: null,
        projectId,
        organization: { kind: "new" as const, id: `org_${workspaceId}` },
      });
      return {
        id: `grt_contract_${unique()}`,
        userId,
        clientId: "https://client.test/oauth/metadata.json",
        workspaceId,
        projectId,
        apiScopes: ["read", "write", "admin"],
        createdAt: 1_700_000_000_000,
        expiresAt: 1_707_776_000_000,
        revokedAt: null,
        lastUsedAt: null,
        ...overrides,
      };
    }

    it("reads back a grant as it was written, and null for an unknown one", async () => {
      const { controlStore } = harness();
      const grant = await grantOf();
      await controlStore.insertGrant(grant);
      expect(await controlStore.findGrant(grant.id)).toEqual(grant);
      expect(await controlStore.findGrant(`grt_unknown_${unique()}`)).toBeNull();
    });

    it("keeps several grants of one user and one client apart", async () => {
      const { controlStore } = harness();
      const first = await grantOf({ apiScopes: ["read"] });
      const second = { ...first, id: `grt_contract_${unique()}`, apiScopes: ["send" as const] };
      await controlStore.insertGrant(first);
      await controlStore.insertGrant(second);
      expect(await controlStore.findGrant(first.id)).toEqual(first);
      expect(await controlStore.findGrant(second.id)).toEqual(second);
    });

    it("finds the known grants among many IDs, past one statement's parameters", async () => {
      const { controlStore } = harness();
      const known = await grantOf();
      await controlStore.insertGrant(known);
      const ids = [...Array.from({ length: 150 }, () => `grt_unknown_${unique()}`), known.id];
      expect(await controlStore.findGrants(ids)).toEqual([known]);
      expect(await controlStore.findGrants([])).toEqual([]);
    });

    it("ends a grant once: a later end keeps the first time, and an unknown ID is nothing", async () => {
      const { controlStore } = harness();
      const grant = await grantOf();
      const other = await grantOf();
      await controlStore.insertGrant(grant);
      await controlStore.insertGrant(other);
      await controlStore.endGrant(grant.id, 1_700_000_100_000);
      await controlStore.endGrant(grant.id, 1_700_000_200_000);
      await controlStore.endGrant(`grt_unknown_${unique()}`, 1_700_000_100_000);
      expect(await controlStore.findGrant(grant.id)).toEqual({
        ...grant,
        revokedAt: 1_700_000_100_000,
      });
      expect(await controlStore.findGrant(other.id)).toEqual(other);
    });

    it("refuses a second grant with the same ID", async () => {
      const { controlStore } = harness();
      const grant = await grantOf();
      await controlStore.insertGrant(grant);
      await expect(controlStore.insertGrant({ ...grant, apiScopes: ["admin"] })).rejects.toThrow();
      expect(await controlStore.findGrant(grant.id)).toEqual(grant);
    });

    it("lists a member's standing grants newest first, with the workspace's name", async () => {
      const { controlStore } = harness();
      const older = await grantOf({ createdAt: 1_700_000_000_000 });
      const newer = {
        ...older,
        id: `grt_contract_${unique()}`,
        createdAt: 1_700_000_500_000,
        lastUsedAt: 1_700_000_550_000,
      };
      const revoked = { ...older, id: `grt_contract_${unique()}`, revokedAt: 1_700_000_600_000 };
      const expired = { ...older, id: `grt_contract_${unique()}`, expiresAt: 1_700_000_700_000 };
      for (const grant of [older, newer, revoked, expired]) await controlStore.insertGrant(grant);
      const at = 1_700_000_700_000;
      expect(await controlStore.listMemberGrants(actorScopeForTest(older.userId), at)).toEqual([
        { ...newer, workspaceName: "Acme" },
        { ...older, workspaceName: "Acme" },
      ]);
      // Just before its end, the expired one still stands.
      expect(
        (await controlStore.listMemberGrants(actorScopeForTest(older.userId), at - 1)).map(
          (g) => g.id,
        ),
      ).toContain(expired.id);
    });

    it("lists no grant of another user, nor one on a workspace the user is not a member of", async () => {
      const { controlStore, seedUser } = harness();
      const own = await grantOf();
      const outsider = await seedUser();
      await controlStore.insertGrant(own);
      await controlStore.insertGrant({ ...own, id: `grt_contract_${unique()}`, userId: outsider });
      expect(await controlStore.listMemberGrants(actorScopeForTest(outsider), 0)).toEqual([]);
      expect(
        (await controlStore.listMemberGrants(actorScopeForTest(own.userId), 0)).map((g) => g.id),
      ).toEqual([own.id]);
    });

    it("records a use only when none is recorded at or after the given time", async () => {
      const { controlStore } = harness();
      const grant = await grantOf();
      await controlStore.insertGrant(grant);
      await controlStore.recordGrantUse(grant.id, 1_700_000_300_000, 1_700_000_000_000);
      expect((await controlStore.findGrant(grant.id))?.lastUsedAt).toBe(1_700_000_300_000);
      // Within the window of the recorded use: nothing written.
      await controlStore.recordGrantUse(grant.id, 1_700_000_400_000, 1_700_000_300_000);
      expect((await controlStore.findGrant(grant.id))?.lastUsedAt).toBe(1_700_000_300_000);
      await controlStore.recordGrantUse(grant.id, 1_700_000_900_000, 1_700_000_300_001);
      expect((await controlStore.findGrant(grant.id))?.lastUsedAt).toBe(1_700_000_900_000);
      await controlStore.recordGrantUse(`grt_unknown_${unique()}`, 1_700_000_900_000, 0);
    });
  });
}
