// SPDX-License-Identifier: AGPL-3.0-only
import {
  parentDomainsOf,
  type OperatorRecordedSendingDomainStatus,
  type SenderSetupStore,
  type SendingDomainStatus,
} from "@customer-lite/core";
import { beforeEach, describe, expect, it } from "vitest";

// The SenderSetupStore contract (ADR 0009, ADR 0035). Every control-plane
// adapter runs this suite: each write and the increment of its workspace's
// version commit together, only verified domains are in the replica, a
// tenant is written with its Region (ADR 0037), and the operator's writes of a
// domain leave a workspace's runtime row of it as it is (ADR 0039).

export interface SenderSetupStoreHarness {
  store: SenderSetupStore;
  /** Inserts a new workspace with these projects, as project creation or SQL would, and returns its ID. */
  seedWorkspace(projectIds: string[]): Promise<string>;
  /** Records that the workspace's purge started, as the purge does before its first step (ADR 0064). */
  startPurge(workspaceId: string, at: number): Promise<void>;
  /**
   * Inserts a runtime row of the domain in this status, as the runner will (ADR 0039), without a
   * version increment.
   */
  seedRuntimeDomain(
    workspaceId: string,
    domain: string,
    status: SendingDomainStatus,
  ): Promise<void>;
}

const unique = () => Math.random().toString(36).slice(2, 10);

/** An operator write of the domain, with a new ID, at a fixed time. */
const put = (
  store: SenderSetupStore,
  workspaceId: string,
  domain: string,
  status: OperatorRecordedSendingDomainStatus,
  defaultRegion: string | null,
) =>
  store.putOperatorSendingDomain(
    workspaceId,
    domain,
    { id: `sdm_${unique()}${unique()}`, status, at: 1_000, parents: parentDomainsOf(domain) },
    defaultRegion,
  );

/** Placeholder Regions, not an operator's. */
const regions = { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1", "ap-southeast-2"] };
const laterDefault = { ...regions, defaultRegion: "ap-southeast-2" };

export function describeSenderSetupStore(
  name: string,
  harness: () => SenderSetupStoreHarness,
): void {
  describe(`SenderSetupStore contract: ${name}`, () => {
    // Each test's domains are under a zone of its own: a store may keep every test's rows, and an
    // operator row of one test's domain would be held elsewhere for the next (ADR 0039's claim check).
    let zone = "";
    beforeEach(() => {
      zone = `${unique()}.example.test`;
    });

    it("reads a new workspace at version 0, with no tenant, no Region, and no domain", async () => {
      const { store, seedWorkspace } = harness();
      const workspaceId = await seedWorkspace([]);
      expect(await store.replicaOf(workspaceId)).toEqual({
        version: 0,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
    });

    it("increments the version with every write, and replicates verified domains only", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      expect(await put(store, ws, `b.${zone}`, "verified", null)).toBe("written");
      expect(await put(store, ws, `a.${zone}`, "verified", null)).toBe("written");
      expect(await put(store, ws, `pending.${zone}`, "pending_dns", null)).toBe("written");
      expect(await store.replicaOf(ws)).toEqual({
        version: 3,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [`a.${zone}`, `b.${zone}`],
        workspaceState: "open",
      });
      expect(await store.setProviderTenant(ws, "tenant-a", "eu-west-1", regions)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({
        version: 4,
        providerTenant: "tenant-a",
        providerRegion: "eu-west-1",
      });
      expect(await put(store, ws, `b.${zone}`, "pending_dns", null)).toBe("written");
      expect(await store.deleteOperatorSendingDomain(ws, `a.${zone}`, null)).toBe(true);
      expect(await store.replicaOf(ws)).toEqual({
        version: 6,
        providerTenant: "tenant-a",
        providerRegion: "eu-west-1",
        verifiedDomains: [],
        workspaceState: "open",
      });
      expect(await store.setProviderTenant(ws, null, null, null)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({
        version: 7,
        providerTenant: null,
        providerRegion: "eu-west-1",
      });
    });

    // ADR 0037: every write records the default Region for a workspace without one,
    // so a later change of the default does not move it.
    it("records the default Region with a workspace's first write, and keeps it through later defaults", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      await put(store, ws, zone, "verified", "eu-west-1");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 1, providerRegion: "eu-west-1" });
      await store.deleteOperatorSendingDomain(ws, zone, "ap-southeast-2");
      await put(store, ws, zone, "verified", "ap-southeast-2");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 3, providerRegion: "eu-west-1" });
      expect(await store.setProviderTenant(ws, "tenant-a", null, laterDefault)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({
        version: 4,
        providerTenant: "tenant-a",
        providerRegion: "eu-west-1",
      });
    });

    it("writes the tenant with the requested Region, else the recorded one, else the default", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      expect(await store.setProviderTenant(ws, "tenant-a", null, regions)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({ providerRegion: "eu-west-1" });
      expect(await store.setProviderTenant(ws, "tenant-b", "ap-southeast-2", regions)).toBe(
        "written",
      );
      expect(await store.setProviderTenant(ws, "tenant-c", null, regions)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({
        version: 3,
        providerTenant: "tenant-c",
        providerRegion: "ap-southeast-2",
      });
    });

    it("writes nothing when the Region it would record is not allowed", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      await store.setProviderTenant(ws, "tenant-a", "ap-southeast-2", regions);
      const narrowed = { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] };
      expect(await store.setProviderTenant(ws, "tenant-b", null, narrowed)).toBe(
        "region_not_allowed",
      );
      expect(await store.setProviderTenant(ws, "tenant-b", "us-west-2", narrowed)).toBe(
        "region_not_allowed",
      );
      expect(await store.replicaOf(ws)).toMatchObject({
        version: 1,
        providerTenant: "tenant-a",
        providerRegion: "ap-southeast-2",
      });
      // Naming an allowed Region moves it.
      expect(await store.setProviderTenant(ws, "tenant-b", "eu-west-1", narrowed)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 2, providerRegion: "eu-west-1" });
    });

    // ADR 0064: the workspace's state travels in the replica, so each close and reopen is a write.
    it("closes a workspace as a versioned write that keeps the first closing time", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      expect(await store.closeWorkspace(ws, 1_000)).toEqual({ closedAt: 1_000, name: "" });
      expect(await store.replicaOf(ws)).toMatchObject({ version: 1, workspaceState: "closed" });
      // A repeat replicates again and keeps the time the closure began.
      expect(await store.closeWorkspace(ws, 2_000)).toEqual({ closedAt: 1_000, name: "" });
      expect(await store.replicaOf(ws)).toMatchObject({ version: 2, workspaceState: "closed" });
      expect(await store.closeWorkspace(`wsp_unknown_${unique()}`, 1_000)).toBeNull();
    });

    it("reopens a closed workspace, and a later close starts a new closing time", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      await store.closeWorkspace(ws, 1_000);
      expect(await store.reopenWorkspace(ws)).toBe("reopened");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 2, workspaceState: "open" });
      expect(await store.reopenWorkspace(ws)).toBe("reopened");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 3, workspaceState: "open" });
      expect(await store.closeWorkspace(ws, 5_000)).toMatchObject({ closedAt: 5_000 });
      expect(await store.reopenWorkspace(`wsp_unknown_${unique()}`)).toBe("not_found");
    });

    it("claims a closure's admin mail once, for a closed workspace only, and again after a reopen", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      expect(await store.claimClosureMail(ws)).toBe(false);
      await store.closeWorkspace(ws, 1_000);
      expect(await store.claimClosureMail(ws)).toBe(true);
      expect(await store.claimClosureMail(ws)).toBe(false);
      await store.closeWorkspace(ws, 2_000);
      expect(await store.claimClosureMail(ws)).toBe(false);
      // A mail that failed releases the claim of its closure, so the next close mails again.
      await store.releaseClosureMail(ws, 1_000);
      expect(await store.claimClosureMail(ws)).toBe(true);
      await store.reopenWorkspace(ws);
      await store.releaseClosureMail(ws, 1_000);
      expect(await store.claimClosureMail(ws)).toBe(false);
      await store.closeWorkspace(ws, 3_000);
      expect(await store.claimClosureMail(ws)).toBe(true);
      // A late release from the earlier closure leaves this one's claim.
      await store.releaseClosureMail(ws, 1_000);
      expect(await store.claimClosureMail(ws)).toBe(false);
      expect(await store.claimClosureMail(`wsp_unknown_${unique()}`)).toBe(false);
    });

    it("refuses to reopen once the purge has started, and writes nothing", async () => {
      const { store, seedWorkspace, startPurge } = harness();
      const ws = await seedWorkspace([]);
      await store.closeWorkspace(ws, 1_000);
      await startPurge(ws, 2_000);
      expect(await store.reopenWorkspace(ws)).toBe("purge_started");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 1, workspaceState: "closed" });
    });

    it("takes domain and tenant writes for a closed workspace until its purge starts", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      await store.closeWorkspace(ws, 1_000);
      expect(await put(store, ws, `a.${zone}`, "verified", null)).toBe("written");
      expect(await store.setProviderTenant(ws, "tenant-a", "eu-west-1", regions)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({
        providerTenant: "tenant-a",
        verifiedDomains: [`a.${zone}`],
        workspaceState: "closed",
      });
    });

    it("once the purge has started, only removes a domain or clears the tenant", async () => {
      const { store, seedWorkspace, startPurge } = harness();
      const ws = await seedWorkspace([]);
      await put(store, ws, `a.${zone}`, "verified", null);
      await store.setProviderTenant(ws, "tenant-a", "eu-west-1", regions);
      await store.closeWorkspace(ws, 1_000);
      await startPurge(ws, 2_000);

      // A refusal writes nothing, not even the version.
      const before = await store.replicaOf(ws);
      expect(before).toMatchObject({
        providerTenant: "tenant-a",
        verifiedDomains: [`a.${zone}`],
      });
      expect(await put(store, ws, `b.${zone}`, "verified", "ap-southeast-2")).toBe("purge_started");
      expect(await put(store, ws, `a.${zone}`, "pending_dns", null)).toBe("purge_started");
      expect(await store.setProviderTenant(ws, "tenant-b", null, regions)).toBe("purge_started");
      expect(await store.replicaOf(ws)).toEqual(before);
      // A repeat close keeps the closing time, as before the purge.
      expect(await store.closeWorkspace(ws, 3_000)).toMatchObject({ closedAt: 1_000 });

      expect(await store.deleteOperatorSendingDomain(ws, `a.${zone}`, null)).toBe(true);
      // Clearing is not refused for a Region the allowlist no longer holds.
      const narrowed = { defaultRegion: "ap-southeast-2", allowedRegions: ["ap-southeast-2"] };
      expect(await store.setProviderTenant(ws, null, null, narrowed)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({
        providerTenant: null,
        verifiedDomains: [],
      });
    });

    it("assigns a Region only to a workspace without one, as a versioned write", async () => {
      const { store, seedWorkspace } = harness();
      const without = await seedWorkspace([]);
      const withRegion = await seedWorkspace([]);
      await store.setProviderTenant(withRegion, "tenant-w", "ap-southeast-2", regions);
      await store.assignProviderRegion(without, "eu-west-1");
      await store.assignProviderRegion(withRegion, "eu-west-1");
      expect(await store.replicaOf(without)).toEqual({
        version: 1,
        providerTenant: null,
        providerRegion: "eu-west-1",
        verifiedDomains: [],
        workspaceState: "open",
      });
      expect(await store.replicaOf(withRegion)).toMatchObject({
        version: 1,
        providerRegion: "ap-southeast-2",
      });
      // Repeating it changes nothing.
      await store.assignProviderRegion(without, "ap-southeast-2");
      expect(await store.replicaOf(without)).toMatchObject({
        version: 1,
        providerRegion: "eu-west-1",
      });
    });

    it("refuses every write to an unknown workspace and leaves the others unchanged", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace([]);
      const unknown = `wsp_unknown_${unique()}`;
      expect(await put(store, unknown, zone, "verified", "eu-west-1")).toBe("not_found");
      expect(await store.deleteOperatorSendingDomain(unknown, zone, "eu-west-1")).toBe(false);
      expect(await store.setProviderTenant(unknown, "tenant-x", "eu-west-1", regions)).toBe(
        "not_found",
      );
      await store.assignProviderRegion(unknown, "eu-west-1");
      expect(await store.replicaOf(unknown)).toBeNull();
      expect(await store.listWorkspaceIds()).not.toContain(unknown);
      expect(await store.replicaOf(ws)).toMatchObject({ version: 0 });
    });

    it("keeps workspaces apart: one's writes change neither the other's domains nor its version", async () => {
      const { store, seedWorkspace } = harness();
      const mine = await seedWorkspace([`prj_m_${unique()}`]);
      const other = await seedWorkspace([`prj_o_${unique()}`]);
      await put(store, mine, zone, "verified", "eu-west-1");
      await store.setProviderTenant(mine, "tenant-a", "ap-southeast-2", regions);
      await store.assignProviderRegion(mine, "eu-west-1");
      expect(await store.replicaOf(other)).toEqual({
        version: 0,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
    });

    it("lists a workspace's own projects, and every workspace", async () => {
      const { store, seedWorkspace } = harness();
      const projects = [`prj_a_${unique()}`, `prj_b_${unique()}`].sort();
      const ws = await seedWorkspace(projects);
      const other = await seedWorkspace([`prj_c_${unique()}`]);
      expect(await store.listProjects(ws)).toEqual(
        projects.map((projectId) => ({ workspaceId: ws, projectId })),
      );
      expect(await store.listWorkspaceIds()).toEqual(expect.arrayContaining([ws, other]));
    });

    // ADR 0039: only the runner changes a runtime row; the operator's PUT of one is refused and
    // its DELETE leaves it, for the runner's removal (`startSendingDomainRemoval`) to end.
    it("refuses a PUT of a domain the workspace has a runtime row of, and leaves the row as it is", async () => {
      const { store, seedWorkspace, seedRuntimeDomain } = harness();
      const ws = await seedWorkspace([]);
      const pending = `pending-${unique()}.${zone}`;
      const verified = `verified-${unique()}.${zone}`;
      const failed = `failed-${unique()}.${zone}`;
      await seedRuntimeDomain(ws, pending, "pending_dns");
      await seedRuntimeDomain(ws, verified, "verified");
      // A row that holds no claim is the runtime's too, until its removal deletes it.
      await seedRuntimeDomain(ws, failed, "failed");
      // A runtime domain SES verified is in the replica, as an operator one is.
      expect(await store.replicaOf(ws)).toMatchObject({ version: 0, verifiedDomains: [verified] });
      expect(await put(store, ws, pending, "verified", null)).toBe("conflict");
      expect(await put(store, ws, verified, "pending_dns", null)).toBe("conflict");
      expect(await put(store, ws, failed, "verified", null)).toBe("conflict");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 0, verifiedDomains: [verified] });
      await store.deleteOperatorSendingDomain(ws, verified, null);
      expect(await store.replicaOf(ws)).toMatchObject({ verifiedDomains: [verified] });
    });

    // ADR 0039: the claim check's rule, so the operator cannot take a claim from another workspace.
    it("refuses a PUT of a domain another workspace's runtime claim holds, writing nothing, and only then", async () => {
      const { store, seedWorkspace, seedRuntimeDomain } = harness();
      const [holder, ws] = [await seedWorkspace([]), await seedWorkspace([])];
      const name = (label: string) => `${label}-${unique()}.${zone}`;
      const [claimed, operatorRow, verifiedParent, unverifiedParent] = [
        name("claimed"),
        name("operator"),
        name("parent"),
        name("unverified"),
      ];
      const [notClaimed, withSubdomain] = [name("failed"), name("sub")];
      await seedRuntimeDomain(holder, claimed, "pending_dns");
      expect(await put(store, holder, operatorRow, "pending_dns", null)).toBe("written");
      await seedRuntimeDomain(holder, verifiedParent, "verified");
      await seedRuntimeDomain(holder, unverifiedParent, "provisioning");
      await seedRuntimeDomain(holder, notClaimed, "failed");
      await seedRuntimeDomain(holder, `a.${withSubdomain}`, "verified");

      expect(await put(store, ws, claimed, "verified", null)).toBe("conflict");
      // The holder's runtime rows have MAIL FROM `bounce.<domain>` (the harness's seed).
      expect(await put(store, ws, `bounce.${claimed}`, "verified", null)).toBe("conflict");
      expect(await put(store, ws, `x.${verifiedParent}`, "verified", null)).toBe("conflict");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 0, verifiedDomains: [] });

      // No claim, an operator row (the operator's own domain, recorded for several of its
      // workspaces), an unverified parent, and a subdomain held elsewhere do not refuse it.
      expect(await put(store, ws, notClaimed, "verified", null)).toBe("written");
      expect(await put(store, ws, operatorRow, "verified", null)).toBe("written");
      expect(await put(store, ws, `x.${unverifiedParent}`, "verified", null)).toBe("written");
      expect(await put(store, ws, withSubdomain, "verified", null)).toBe("written");
      expect(await store.replicaOf(ws)).toMatchObject({ version: 4 });
    });
  });
}
