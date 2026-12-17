// SPDX-License-Identifier: AGPL-3.0-only
import { creditGrantIdOf, type BudgetSourceStore, type CreditGrant } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The BudgetSourceStore contract (ADR 0009, ADR 0063, ADR 0064, ADR 0068). Every control plane
// with a send budget runs this suite: a credit grant is the organization's (ADR 0068, amendment of
// 2026-11-29) and is recorded once per idempotency key, the same key with another organization or
// amount conflicts, a new grant to an organization that does not exist or has no open workspace
// records nothing while a key it already holds still answers by that key, a workspace's purge
// keeps the organization's grants, the operator's allowance is set and read by its organization
// whatever the state of its workspaces, every allowance change increments the version and is
// kept, and the allowance is shared by the organization's workspaces and kept when one of them is
// purged. A purchase's grant is found by its processor and payment, and its voided units only ever
// grow (ADR 0063, amendment of 2026-12-09).

export interface BudgetSourceStoreHarness {
  store: BudgetSourceStore;
  /** Inserts a new organization with no workspace, and returns its ID. */
  seedOrganization(): Promise<string>;
  /**
   * Inserts a new workspace, in its own new organization as workspace creation makes it, or in
   * `organizationId` as SQL can until a workspace can be added to one (ADR 0068), and returns its ID.
   */
  seedWorkspace(organizationId?: string): Promise<string>;
  /** Deletes the workspace's rows as ADR 0064's purge does; its organization's stay. */
  purgeWorkspace(workspaceId: string): Promise<void>;
  /** Closes the workspace, as the operator's close does (ADR 0064). */
  closeWorkspace(workspaceId: string): Promise<void>;
  /** Reopens a closed workspace, as the operator's reopen does. */
  reopenWorkspace(workspaceId: string): Promise<void>;
  /** Marks a closed workspace's purge as started, before any of its rows are deleted (ADR 0064). */
  startPurge(workspaceId: string): Promise<void>;
}

const unique = () => Math.random().toString(36).slice(2, 10);
const DAY = 86_400_000;

/** A grant as core records it: its ID derived from its organization and key. */
function grant(organizationId: string, change: Omit<Partial<CreditGrant>, "id"> = {}): CreditGrant {
  const fields = {
    organizationId,
    amount: 10_000,
    grantedAt: 1_700_000_000_000,
    expiresAt: 1_700_000_000_000 + 180 * DAY,
    source: "purchase" as const,
    paymentReference: "pi_test_placeholder",
    idempotencyKey: `purchase:test:cs_${unique()}`,
    voided: 0,
    ...change,
  };
  return { id: creditGrantIdOf(fields.organizationId, fields.idempotencyKey), ...fields };
}

/** The organization of a workspace the harness seeded. */
async function organizationOfSeeded(store: BudgetSourceStore, workspaceId: string) {
  const organizationId = await store.organizationOf(workspaceId);
  if (organizationId === null) throw new Error("the seeded workspace has no organization");
  return organizationId;
}

const unavailable = { outcome: "organization_unavailable" };

export function describeBudgetSourceStore(
  name: string,
  harness: () => BudgetSourceStoreHarness,
): void {
  describe(`BudgetSourceStore contract: ${name}`, () => {
    /** An organization with one open workspace. */
    async function openOrganization(h: BudgetSourceStoreHarness) {
      const organizationId = await h.seedOrganization();
      const workspaceId = await h.seedWorkspace(organizationId);
      return { organizationId, workspaceId };
    }

    it("records a credit grant to an organization, and reads it back among its unexpired ones", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const first = grant(organizationId);
      expect(await h.store.recordCreditGrant(first)).toEqual({ outcome: "granted", grant: first });
      expect(await h.store.creditGrantsOf(organizationId, first.grantedAt)).toEqual([first]);
      expect((await h.store.emailAllowanceOf(organizationId))?.current).toEqual({
        version: 0,
        allowance: null,
      });
    });

    it("answers a repeated key with the grant recorded first, and records nothing more", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const first = grant(organizationId);
      await h.store.recordCreditGrant(first);
      const again = { ...first, grantedAt: first.grantedAt + 1000 };
      expect(await h.store.recordCreditGrant(again)).toEqual({
        outcome: "duplicate",
        grant: first,
      });
      expect(await h.store.creditGrantsOf(organizationId, 0)).toEqual([first]);
    });

    it("answers a key taken by another organization or amount with conflict, recording nothing", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const other = (await openOrganization(h)).organizationId;
      const first = grant(organizationId);
      await h.store.recordCreditGrant(first);
      const sameKey = { idempotencyKey: first.idempotencyKey };
      expect(await h.store.recordCreditGrant(grant(other, sameKey))).toEqual({
        outcome: "conflict",
      });
      expect(
        await h.store.recordCreditGrant(grant(organizationId, { ...sameKey, amount: 1 })),
      ).toEqual({ outcome: "conflict" });
      expect(await h.store.creditGrantsOf(other, 0)).toEqual([]);
      expect(await h.store.creditGrantsOf(organizationId, 0)).toEqual([first]);
    });

    it("refuses a grant to an organization that does not exist, or by a workspace's ID", async () => {
      const h = harness();
      const { workspaceId } = await openOrganization(h);
      expect(await h.store.recordCreditGrant(grant(`org_missing_${unique()}`))).toEqual(
        unavailable,
      );
      expect(await h.store.recordCreditGrant(grant(workspaceId))).toEqual(unavailable);
    });

    it("refuses a grant to an organization with no workspace, or whose workspaces are all closed or being purged", async () => {
      const h = harness();
      const empty = await h.seedOrganization();
      expect(await h.store.recordCreditGrant(grant(empty))).toEqual(unavailable);
      const org = await h.seedOrganization();
      const closed = await h.seedWorkspace(org);
      const purging = await h.seedWorkspace(org);
      const purged = await h.seedWorkspace(org);
      for (const ws of [closed, purging]) await h.closeWorkspace(ws);
      await h.startPurge(purging);
      await h.purgeWorkspace(purged);
      expect(await h.store.recordCreditGrant(grant(org))).toEqual(unavailable);
      expect(await h.store.creditGrantsOf(org, 0)).toEqual([]);
    });

    it("takes a grant while one workspace of the organization is open, and again once a closed one reopens", async () => {
      const h = harness();
      const org = await h.seedOrganization();
      const closed = await h.seedWorkspace(org);
      const open = await h.seedWorkspace(org);
      await h.closeWorkspace(closed);
      const first = grant(org);
      expect(await h.store.recordCreditGrant(first)).toEqual({ outcome: "granted", grant: first });
      await h.closeWorkspace(open);
      const second = grant(org);
      expect(await h.store.recordCreditGrant(second)).toEqual(unavailable);
      await h.reopenWorkspace(closed);
      expect(await h.store.recordCreditGrant(second)).toEqual({
        outcome: "granted",
        grant: second,
      });
    });

    it("takes a grant once a new workspace opens in an organization whose workspaces were all closed", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await openOrganization(h);
      await h.closeWorkspace(workspaceId);
      const refused = grant(organizationId);
      expect(await h.store.recordCreditGrant(refused)).toEqual(unavailable);
      await h.seedWorkspace(organizationId);
      expect(await h.store.recordCreditGrant(refused)).toEqual({
        outcome: "granted",
        grant: refused,
      });
    });

    it("refuses a key another organization holds to an organization with no open workspace, and conflicts once one reopens", async () => {
      const h = harness();
      const holder = (await openOrganization(h)).organizationId;
      const { organizationId: closedOrg, workspaceId: closed } = await openOrganization(h);
      const first = grant(holder);
      await h.store.recordCreditGrant(first);
      const sameKey = { idempotencyKey: first.idempotencyKey };
      await h.closeWorkspace(closed);
      expect(await h.store.recordCreditGrant(grant(closedOrg, sameKey))).toEqual(unavailable);
      await h.reopenWorkspace(closed);
      expect(await h.store.recordCreditGrant(grant(closedOrg, sameKey))).toEqual({
        outcome: "conflict",
      });
    });

    it("answers a key recorded before the close by that key, while closed, once the purge has started, and after it", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await openOrganization(h);
      const first = grant(organizationId);
      await h.store.recordCreditGrant(first);
      const resent = { ...first, grantedAt: first.grantedAt + 1000 };
      const otherAmount = grant(organizationId, {
        idempotencyKey: first.idempotencyKey,
        amount: 1,
      });
      await h.closeWorkspace(workspaceId);
      expect(await h.store.recordCreditGrant(resent)).toEqual({
        outcome: "duplicate",
        grant: first,
      });
      expect(await h.store.recordCreditGrant(otherAmount)).toEqual({ outcome: "conflict" });
      await h.startPurge(workspaceId);
      expect(await h.store.recordCreditGrant(resent)).toEqual({
        outcome: "duplicate",
        grant: first,
      });
      await h.purgeWorkspace(workspaceId);
      expect(await h.store.recordCreditGrant(resent)).toEqual({
        outcome: "duplicate",
        grant: first,
      });
      expect(await h.store.recordCreditGrant(otherAmount)).toEqual({ outcome: "conflict" });
      expect(await h.store.creditGrantsOf(organizationId, 0)).toEqual([first]);
    });

    it("keeps the organization's grants when its workspaces are purged, the last one included (ADR 0068)", async () => {
      const h = harness();
      const org = await h.seedOrganization();
      const purged = await h.seedWorkspace(org);
      const kept = await h.seedWorkspace(org);
      const before = grant(org);
      await h.store.recordCreditGrant(before);
      await h.closeWorkspace(purged);
      await h.startPurge(purged);
      await h.purgeWorkspace(purged);
      // The other workspace is open, so the organization takes a new grant.
      const after = grant(org, { expiresAt: before.expiresAt + 1 });
      expect(await h.store.recordCreditGrant(after)).toEqual({ outcome: "granted", grant: after });
      await h.purgeWorkspace(kept);
      expect(await h.store.creditGrantsOf(org, 0)).toEqual([before, after]);
    });

    it("changes an organization's allowance whatever the state of its workspaces", async () => {
      const { store, seedOrganization, seedWorkspace, closeWorkspace, startPurge, purgeWorkspace } =
        harness();
      const org = await seedOrganization();
      const ws = await seedWorkspace(org);
      await closeWorkspace(ws);
      expect(await store.setEmailAllowance(org, 1000, 100)).toEqual({
        version: 1,
        allowance: 1000,
      });
      await startPurge(ws);
      expect(await store.setEmailAllowance(org, 500, 200)).toEqual({ version: 2, allowance: 500 });
      await purgeWorkspace(ws);
      expect(await store.setEmailAllowance(org, 2000, 300)).toEqual({
        version: 3,
        allowance: 2000,
      });
      expect(await store.emailAllowanceOf(org)).toEqual({
        current: { version: 3, allowance: 2000 },
        changes: [
          { version: 1, allowance: 1000, changedAt: 100 },
          { version: 2, allowance: 500, changedAt: 200 },
          { version: 3, allowance: 2000, changedAt: 300 },
        ],
        workspaceIds: [],
      });
    });

    it("records one grant for one key sent twice at once", async () => {
      const h = harness();
      const { store } = h;
      const { organizationId } = await openOrganization(h);
      const first = grant(organizationId);
      const second = { ...first, grantedAt: first.grantedAt + 1 };
      const outcomes = await Promise.all([
        store.recordCreditGrant(first),
        store.recordCreditGrant(second),
      ]);
      expect(outcomes.map((o) => o.outcome).sort()).toEqual(["duplicate", "granted"]);
      const recorded = (await store.creditGrantsOf(organizationId, 0)) ?? [];
      expect(recorded).toHaveLength(1);
      for (const o of outcomes) {
        if (o.outcome === "granted" || o.outcome === "duplicate")
          expect(o.grant).toEqual(recorded[0]);
      }
    });

    it("gives allowances set at once versions without a gap, each change kept", async () => {
      const { store, seedOrganization } = harness();
      const org = await seedOrganization();
      const written = await Promise.all(
        [100, 200, 300].map((value, i) => store.setEmailAllowance(org, value, i)),
      );
      expect(written.map((w) => w?.version).sort()).toEqual([1, 2, 3]);
      const read = await store.emailAllowanceOf(org);
      expect(read?.changes.map((c) => c.version)).toEqual([1, 2, 3]);
      const last = read?.changes.at(-1);
      expect(read?.current).toEqual({ version: 3, allowance: last?.allowance });
      for (const w of written) {
        expect(read?.changes).toContainEqual(expect.objectContaining(w));
      }
    });

    it("lists only the grants not expired at the time asked, those expiring first first", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const late = grant(organizationId, { expiresAt: 3000 });
      const early = grant(organizationId, { expiresAt: 2000 });
      const expired = grant(organizationId, { expiresAt: 1000 });
      for (const g of [late, early, expired]) await h.store.recordCreditGrant(g);
      expect(await h.store.creditGrantsOf(organizationId, 1000)).toEqual([early, late]);
    });

    it("keeps an operator grant's origin and no payment reference", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const byHand = grant(organizationId, {
        source: "operator",
        paymentReference: null,
        idempotencyKey: `operator:${unique()}`,
      });
      await h.store.recordCreditGrant(byHand);
      expect(await h.store.creditGrantsOf(organizationId, 0)).toEqual([byHand]);
    });

    it("finds a purchase's grant by its processor and payment, whatever its organization or the state of its workspaces", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await openOrganization(h);
      const payment = `pi_test_${unique()}`;
      const paid = grant(organizationId, { paymentReference: payment });
      await h.store.recordCreditGrant(paid);
      await h.closeWorkspace(workspaceId);
      expect(await h.store.purchaseGrantOf("test", payment)).toEqual(paid);
      // Another processor's payment, or a key that only starts like this processor's name.
      expect(await h.store.purchaseGrantOf("other", payment)).toBeNull();
      expect(await h.store.purchaseGrantOf("tes", payment)).toBeNull();
      expect(await h.store.purchaseGrantOf("test", `pi_test_${unique()}`)).toBeNull();
    });

    it("finds no operator grant by a payment", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const payment = `pi_test_${unique()}`;
      await h.store.recordCreditGrant(
        grant(organizationId, {
          source: "operator",
          paymentReference: payment,
          idempotencyKey: `operator:${unique()}`,
        }),
      );
      expect(await h.store.purchaseGrantOf("test", payment)).toBeNull();
    });

    it("raises a grant's voided units, never lowers them, and reads them back with the grant", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const g = grant(organizationId, { paymentReference: `pi_test_${unique()}` });
      await h.store.recordCreditGrant(g);
      expect(await h.store.raiseCreditGrantVoided(g.id, 4_000, 5)).toEqual({
        voided: 4_000,
        grew: true,
      });
      expect(await h.store.raiseCreditGrantVoided(g.id, 4_000, 6)).toEqual({
        voided: 4_000,
        grew: false,
      });
      expect(await h.store.raiseCreditGrantVoided(g.id, 1_000, 7)).toEqual({
        voided: 4_000,
        grew: false,
      });
      expect(await h.store.creditGrantsOf(organizationId, 0)).toEqual([{ ...g, voided: 4_000 }]);
      expect(await h.store.raiseCreditGrantVoided(g.id, 10_000, 8)).toEqual({
        voided: 10_000,
        grew: true,
      });
      expect(await h.store.purchaseGrantOf("test", g.paymentReference!)).toEqual({
        ...g,
        voided: 10_000,
      });
      // A grant recorded again under its key answers with its voided units.
      expect(await h.store.recordCreditGrant(g)).toEqual({
        outcome: "duplicate",
        grant: { ...g, voided: 10_000 },
      });
    });

    it("voids only the grant named, and nothing for an unknown one", async () => {
      const h = harness();
      const { organizationId } = await openOrganization(h);
      const other = await openOrganization(h);
      const g = grant(organizationId);
      const kept = grant(other.organizationId);
      await h.store.recordCreditGrant(g);
      await h.store.recordCreditGrant(kept);
      await h.store.raiseCreditGrantVoided(g.id, 10_000, 5);
      expect(await h.store.raiseCreditGrantVoided(`crg_missing_${unique()}`, 1, 5)).toBeNull();
      expect(await h.store.creditGrantsOf(other.organizationId, 0)).toEqual([kept]);
    });

    it("increments the allowance's version with each change, and keeps every change", async () => {
      const { store, seedOrganization } = harness();
      const org = await seedOrganization();
      expect(await store.emailAllowanceOf(org)).toEqual({
        current: { version: 0, allowance: null },
        changes: [],
        workspaceIds: [],
      });
      expect(await store.setEmailAllowance(org, 10_000, 100)).toEqual({
        version: 1,
        allowance: 10_000,
      });
      expect(await store.setEmailAllowance(org, 20_000, 200)).toEqual({
        version: 2,
        allowance: 20_000,
      });
      expect(await store.setEmailAllowance(org, null, 300)).toEqual({
        version: 3,
        allowance: null,
      });
      expect(await store.emailAllowanceOf(org)).toEqual({
        current: { version: 3, allowance: null },
        changes: [
          { version: 1, allowance: 10_000, changedAt: 100 },
          { version: 2, allowance: 20_000, changedAt: 200 },
          { version: 3, allowance: null, changedAt: 300 },
        ],
        workspaceIds: [],
      });
      expect((await store.emailAllowanceOf(org))?.current).toEqual({ version: 3, allowance: null });
    });

    it("changes nothing, and records no change, when the allowance is set to its current value", async () => {
      const { store, seedOrganization } = harness();
      const org = await seedOrganization();
      await store.setEmailAllowance(org, 5000, 100);
      expect(await store.setEmailAllowance(org, 5000, 200)).toEqual({
        version: 1,
        allowance: 5000,
      });
      expect(await store.setEmailAllowance(org, null, 300)).toEqual({
        version: 2,
        allowance: null,
      });
      expect(await store.setEmailAllowance(org, null, 400)).toEqual({
        version: 2,
        allowance: null,
      });
      expect((await store.emailAllowanceOf(org))?.changes.map((c) => c.changedAt)).toEqual([
        100, 300,
      ]);
    });

    it("sets and reads no allowance for an organization that does not exist, nor by a workspace's ID", async () => {
      const { store, seedWorkspace } = harness();
      const ws = await seedWorkspace();
      for (const missing of [`org_missing_${unique()}`, ws]) {
        expect(await store.setEmailAllowance(missing, 1000, 0)).toBeNull();
        expect(await store.emailAllowanceOf(missing)).toBeNull();
      }
      expect(
        (await store.emailAllowanceOf(await organizationOfSeeded(store, ws)))?.current,
      ).toEqual({ version: 0, allowance: null });
    });

    it("lists an organization's workspaces, closed or being purged among them, not purged ones", async () => {
      const { store, seedOrganization, seedWorkspace, closeWorkspace, startPurge, purgeWorkspace } =
        harness();
      const org = await seedOrganization();
      expect((await store.emailAllowanceOf(org))?.workspaceIds).toEqual([]);
      const ids = [await seedWorkspace(org), await seedWorkspace(org), await seedWorkspace(org)];
      const [open, purging, purged] = ids as [string, string, string];
      const other = await seedWorkspace();
      await closeWorkspace(purging);
      await startPurge(purging);
      await purgeWorkspace(purged);
      expect((await store.emailAllowanceOf(org))?.workspaceIds).toEqual([open, purging].sort());
      expect(
        (await store.emailAllowanceOf(await organizationOfSeeded(store, other)))?.workspaceIds,
      ).toEqual([other]);
    });

    it("shares the operator's allowance and the credit grants among an organization's workspaces", async () => {
      const { store, seedOrganization, seedWorkspace } = harness();
      const org = await seedOrganization();
      const a = await seedWorkspace(org);
      const b = await seedWorkspace(org);
      expect(await store.setEmailAllowance(org, 1000, 100)).toEqual({
        version: 1,
        allowance: 1000,
      });
      expect(await store.setEmailAllowance(org, 2000, 200)).toEqual({
        version: 2,
        allowance: 2000,
      });
      const g = grant(org);
      await store.recordCreditGrant(g);
      expect((await store.emailAllowanceOf(org))?.workspaceIds).toEqual([a, b].sort());
      expect(await store.creditGrantsOf(org, 0)).toEqual([g]);
      expect((await store.emailAllowanceOf(org))?.changes).toEqual([
        { version: 1, allowance: 1000, changedAt: 100 },
        { version: 2, allowance: 2000, changedAt: 200 },
      ]);
      expect(await store.allowanceSourcesOf(org)).toEqual({
        operatorAllowance: 2000,
        subscription: null,
      });
    });

    it("keeps the organization's allowance when one of its workspaces is purged", async () => {
      const { store, seedOrganization, seedWorkspace, purgeWorkspace } = harness();
      const org = await seedOrganization();
      const purged = await seedWorkspace(org);
      const kept = await seedWorkspace(org);
      await store.setEmailAllowance(org, 1000, 100);
      await purgeWorkspace(purged);
      expect(await store.emailAllowanceOf(org)).toEqual({
        current: { version: 1, allowance: 1000 },
        changes: [{ version: 1, allowance: 1000, changedAt: 100 }],
        workspaceIds: [kept],
      });
      await purgeWorkspace(kept);
      expect((await store.emailAllowanceOf(org))?.workspaceIds).toEqual([]);
      // An organization outlives its last workspace (ADR 0068).
      expect(await store.allowanceSourcesOf(org)).toEqual({
        operatorAllowance: 1000,
        subscription: null,
      });
    });

    it("reads no allowance sources for an organization that does not exist", async () => {
      const { store, seedOrganization } = harness();
      expect(await store.allowanceSourcesOf(await seedOrganization())).toEqual({
        operatorAllowance: null,
        subscription: null,
      });
      expect(await store.allowanceSourcesOf(`org_missing_${unique()}`)).toBeNull();
    });

    it("keeps each organization's allowance and grants apart", async () => {
      const { store, seedWorkspace } = harness();
      const a = await seedWorkspace();
      const b = await seedWorkspace();
      const orgA = await organizationOfSeeded(store, a);
      const orgB = await organizationOfSeeded(store, b);
      await store.setEmailAllowance(orgA, 1000, 0);
      const g = grant(orgA);
      await store.recordCreditGrant(g);
      expect((await store.emailAllowanceOf(orgB))?.current).toEqual({
        version: 0,
        allowance: null,
      });
      expect(await store.creditGrantsOf(orgB, 0)).toEqual([]);
      expect(await store.creditGrantsOf(orgA, 0)).toEqual([g]);
      expect(await store.listWorkspaceIds()).toEqual(expect.arrayContaining([a, b]));
    });

    it("moves an organization's push version to the time, or one past the last when the time is behind", async () => {
      const { store, seedOrganization } = harness();
      const org = await seedOrganization();
      const other = await seedOrganization();
      expect(await store.advanceAllowanceVersion(org, 5_000)).toBe(5_000);
      // A clock behind the last version, as after a restore or a skew, still moves it forward.
      expect(await store.advanceAllowanceVersion(org, 4_000)).toBe(5_001);
      expect(await store.advanceAllowanceVersion(org, 5_001)).toBe(5_002);
      expect(await store.advanceAllowanceVersion(org, 9_000)).toBe(9_000);
      expect(await store.advanceAllowanceVersion(other, 1)).toBe(1);
      expect(await store.advanceAllowanceVersion(`org_missing_${unique()}`, 1)).toBeNull();
    });

    it("gives versions advanced at once distinct values", async () => {
      const { store, seedOrganization } = harness();
      const org = await seedOrganization();
      const versions = await Promise.all(
        Array.from({ length: 5 }, () => store.advanceAllowanceVersion(org, 100)),
      );
      expect(new Set(versions).size).toBe(5);
      expect(Math.max(...(versions as number[]))).toBe(104);
    });

    it("finds each workspace's organization, and none for a workspace without one", async () => {
      const { store, seedOrganization, seedWorkspace, purgeWorkspace } = harness();
      const org = await seedOrganization();
      const ws = await seedWorkspace(org);
      expect(await store.organizationOf(ws)).toBe(org);
      await purgeWorkspace(ws);
      expect(await store.organizationOf(ws)).toBeNull();
      expect(await store.organizationOf(`wsp_missing_${unique()}`)).toBeNull();
    });

    it("lists every organization, also one with no workspace", async () => {
      const { store, seedOrganization, seedWorkspace, purgeWorkspace } = harness();
      const empty = await seedOrganization();
      const lastPurged = await seedOrganization();
      await purgeWorkspace(await seedWorkspace(lastPurged));
      expect(await store.listOrganizationIds()).toEqual(
        expect.arrayContaining([empty, lastPurged]),
      );
    });

    it("reads an organization's unexpired grants whatever the state of its workspaces, those expiring first first", async () => {
      const { store, seedOrganization, seedWorkspace, closeWorkspace } = harness();
      const org = await seedOrganization();
      const a = await seedWorkspace(org);
      const outside = await organizationOfSeeded(store, await seedWorkspace());
      const late = grant(org, { expiresAt: 3000 });
      const early = grant(org, { expiresAt: 2000 });
      const expired = grant(org, { expiresAt: 1000 });
      for (const g of [late, early, expired, grant(outside)]) await store.recordCreditGrant(g);
      // Credits stay with the organization when its workspaces close, so a resync pushes them.
      await closeWorkspace(a);
      expect(await store.creditGrantsOf(org, 1000)).toEqual([early, late]);
      expect(await store.creditGrantsOf(await seedOrganization(), 0)).toEqual([]);
      expect(await store.creditGrantsOf(`org_missing_${unique()}`, 0)).toBeNull();
    });

    it("marks a push due when its version advances, and records the next one only for the latest version", async () => {
      const { store, seedOrganization } = harness();
      const org = await seedOrganization();
      const first = (await store.advanceAllowanceVersion(org, 5_000))!;
      expect(await store.dueAllowancePushes(5_000, 100)).toContain(org);
      const second = (await store.advanceAllowanceVersion(org, 5_000))!;
      // The earlier version's push finished last: it records nothing, so the push stays due.
      await store.recordAllowancePushed(org, first, 9_000);
      expect(await store.dueAllowancePushes(5_001, 100)).toContain(org);
      await store.recordAllowancePushed(org, second, 9_000);
      expect(await store.dueAllowancePushes(8_999, 100)).not.toContain(org);
      expect(await store.dueAllowancePushes(9_000, 100)).toContain(org);
      await store.recordAllowancePushed(org, second, null);
      expect(await store.dueAllowancePushes(Number.MAX_SAFE_INTEGER, 100)).not.toContain(org);
    });

    it("lists the pushes due, the longest due first, at most as many as asked", async () => {
      const { store, seedOrganization } = harness();
      const orgs = [await seedOrganization(), await seedOrganization(), await seedOrganization()];
      for (const [i, org] of orgs.entries()) {
        const version = (await store.advanceAllowanceVersion(org, 1))!;
        await store.recordAllowancePushed(org, version, 2_000_000_000_000 - i);
      }
      const due = await store.dueAllowancePushes(2_000_000_000_000, 10_000);
      const ours = due.filter((id) => orgs.includes(id));
      expect(ours).toEqual([orgs[2], orgs[1], orgs[0]]);
      expect(await store.dueAllowancePushes(2_000_000_000_000, 1)).toHaveLength(1);
    });
  });
}
