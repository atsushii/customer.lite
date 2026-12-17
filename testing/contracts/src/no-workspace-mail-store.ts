// SPDX-License-Identifier: AGPL-3.0-only
import type { NoWorkspaceMailStore } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import type { ControlStoreHarness } from "./control-store-harness";

// The NoWorkspaceMailStore contract (ADR 0068): the organization left with no open workspace, and
// the mark that mails its admins once per such closure. Cloud mode's billing mail, so only the
// cloud-mode target runs it (ADR 0079, decision 16). It seeds through the ControlStore harness.

/** The ControlStore harness's database, with the store under test on it. */
export type NoWorkspaceMailStoreHarness = ControlStoreHarness & {
  noWorkspaceMailStore: NoWorkspaceMailStore;
};

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;
const newWorkspace = (name = "Acme") => ({
  id: `wsp_contract_${unique()}`,
  name,
  createdAt: 1_700_000_000_000 + counter,
  idempotencyKey: null,
  projectId: `prj_contract_${unique()}`,
  organization: { kind: "new" as const, id: `org_contract_${unique()}` },
});

export function describeNoWorkspaceMailStore(
  name: string,
  harness: () => NoWorkspaceMailStoreHarness,
): void {
  describe(`NoWorkspaceMailStore contract: ${name}`, () => {
    /** An organization whose creator made two workspaces in it. */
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
      return { h, first, second, organizationId: first.organization.id };
    }

    it("names the organization once none of its workspaces is open", async () => {
      const { h, first, second, organizationId } = await seedOrganizationOfTwo();
      const store = h.noWorkspaceMailStore;
      expect(await store.organizationWithNoOpenWorkspace(first.id)).toBeNull();
      await h.closeWorkspace(first.id, 1);
      expect(await store.organizationWithNoOpenWorkspace(first.id)).toBeNull();
      await h.closeWorkspace(second.id, 2);
      expect(await store.organizationWithNoOpenWorkspace(first.id)).toBe(organizationId);
      expect(await store.organizationWithNoOpenWorkspace(`wsp_${unique()}`)).toBeNull();
    });

    it("marks the no-workspace mail once per closure of its last workspaces, and gives a mark back", async () => {
      const { h, first, second, organizationId: org } = await seedOrganizationOfTwo();
      const store = h.noWorkspaceMailStore;
      await h.closeWorkspace(first.id, 10);
      // One workspace is still open.
      expect(await store.claimNoWorkspaceMail(org)).toBeNull();
      await h.closeWorkspace(second.id, 20);
      // Two closes at once, or a repeated one, mark once.
      const claims = await Promise.all([
        store.claimNoWorkspaceMail(org),
        store.claimNoWorkspaceMail(org),
      ]);
      expect(claims.sort()).toEqual([20, null]);
      expect(await store.claimNoWorkspaceMail(org)).toBeNull();
      // A stale mark is not given back; the mark is.
      await store.releaseNoWorkspaceMail(org, 10);
      expect(await store.claimNoWorkspaceMail(org)).toBeNull();
      await store.releaseNoWorkspaceMail(org, 20);
      expect(await store.claimNoWorkspaceMail(org)).toBe(20);
      // A reopen and a later close mark again.
      await h.reopenWorkspace(second.id);
      await h.closeWorkspace(second.id, 30);
      expect(await store.claimNoWorkspaceMail(org)).toBe(30);
      // Another organization's mark is its own; an unknown one marks nothing.
      const other = newWorkspace();
      await h.seedWorkspace(await h.seedUser(), other);
      await store.releaseNoWorkspaceMail(other.organization.id, 30);
      expect(await store.claimNoWorkspaceMail(org)).toBeNull();
      expect(await store.claimNoWorkspaceMail(other.organization.id)).toBeNull();
      expect(await store.claimNoWorkspaceMail(`org_${unique()}`)).toBeNull();
    });
  });
}
