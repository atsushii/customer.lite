// SPDX-License-Identifier: AGPL-3.0-only
import {
  creditGrantIdOf,
  type CreditGrant,
  type CreditGrantStore,
  type NewCreditGrant,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The CreditGrantStore contract (ADR 0063, ADR 0064, ADR 0068), run over a control plane and a
// budget together: a grant is the organization's; it answers `granted` or `duplicate` only once it
// is recorded and pushed; its ID is derived from its organization and idempotency key, so a
// request resent after a control-plane restore lost the grant carries the same ID and the budget
// counts it once, keeping what it counted first; a grant the budget would refuse throws before
// anything is recorded; a failed push throws and a resend completes it; a conflict or an
// organization with no open workspace pushes nothing; a workspace's purge keeps the grant. A
// purchase's grant is found by its processor and payment; voiding its units (ADR 0063, amendment
// of 2026-12-09) is recorded, never lowered, and capped in its own organization's budget only.

export interface CreditGrantStoreHarness {
  grants: CreditGrantStore;
  /** Inserts a new organization with one open workspace into the control plane. */
  seedOrganization(): Promise<{ organizationId: string; workspaceId: string }>;
  /** Purges the workspace as ADR 0064 does: its control-plane rows and its share of the budget. */
  purgeWorkspace(workspaceId: string): Promise<void>;
  /** The organization's grants the control plane holds, unexpired at `now`. */
  recorded(organizationId: string): Promise<CreditGrant[]>;
  /** The credits the organization's budget holds. */
  creditsLeft(organizationId: string): Promise<number>;
  /** Deletes the organization's recorded grants, keys and all, as a restore of the control plane to a point before them does; the budget keeps them. */
  loseRecordedGrants(organizationId: string): Promise<void>;
  /** Makes the next push to the budget, of a grant or a cap, fail. */
  failNextPush(): void;
  /** The budget's current time, in milliseconds since the Unix epoch. */
  now: number;
}

const unique = () => Math.random().toString(36).slice(2, 10);
const DAY = 86_400_000;

export function describeCreditGrantStore(
  name: string,
  harness: () => CreditGrantStoreHarness,
): void {
  describe(`CreditGrantStore contract: ${name}`, () => {
    const purchase = (
      h: CreditGrantStoreHarness,
      organizationId: string,
      change: Partial<NewCreditGrant> = {},
    ): NewCreditGrant => ({
      organizationId,
      amount: 10_000,
      grantedAt: h.now,
      expiresAt: h.now + 180 * DAY,
      source: "purchase",
      paymentReference: "pi_test_placeholder",
      idempotencyKey: `purchase:test:cs_${unique()}`,
      ...change,
    });
    /** The grant as the store records it, under its derived ID. */
    const recordedAs = (g: NewCreditGrant, voided = 0): CreditGrant => ({
      ...g,
      id: creditGrantIdOf(g.organizationId, g.idempotencyKey),
      voided,
    });

    it("answers granted once the grant is recorded and in the budget", async () => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      const g = purchase(h, org);
      expect(await h.grants.grant(g)).toBe("granted");
      expect(await h.recorded(org)).toEqual([recordedAs(g)]);
      expect(await h.creditsLeft(org)).toBe(10_000);
    });

    it("pushes the recorded grant for a resent request, so the budget counts it once", async () => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      const g = purchase(h, org);
      await h.grants.grant(g);
      expect(await h.grants.grant({ ...g, grantedAt: h.now + 1 })).toBe("duplicate");
      expect(await h.recorded(org)).toEqual([recordedAs(g)]);
      expect(await h.creditsLeft(org)).toBe(10_000);
    });

    it("counts a request once when a restore lost its grant and it is sent again", async () => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      const g = purchase(h, org);
      await h.grants.grant(g);
      await h.loseRecordedGrants(org);
      expect(await h.grants.grant({ ...g, grantedAt: h.now + 1 })).toBe("granted");
      expect((await h.recorded(org)).map((r) => r.id)).toEqual([recordedAs(g).id]);
      expect(await h.creditsLeft(org)).toBe(10_000);
    });

    it("keeps what the budget counted first when a request lost to a restore comes back changed", async () => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      const g = purchase(h, org);
      await h.grants.grant(g);
      await h.loseRecordedGrants(org);
      expect(await h.grants.grant({ ...g, amount: 1 })).toBe("granted");
      expect(await h.recorded(org)).toEqual([recordedAs({ ...g, amount: 1 })]);
      expect(await h.creditsLeft(org)).toBe(10_000);
    });

    it("gives a key reused for another organization after a restore another grant ID, in that organization's budget", async () => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      const { organizationId: other } = await h.seedOrganization();
      const g = purchase(h, org);
      await h.grants.grant(g);
      const [first] = await h.recorded(org);
      await h.loseRecordedGrants(org);
      expect(await h.grants.grant({ ...g, organizationId: other })).toBe("granted");
      const [elsewhere] = await h.recorded(other);
      expect(elsewhere?.id).not.toBe(first?.id);
      expect(await h.creditsLeft(other)).toBe(10_000);
      expect(await h.creditsLeft(org)).toBe(10_000);
    });

    it("throws when the push fails, keeping the record, and a resend completes it", async () => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      const g = purchase(h, org);
      h.failNextPush();
      await expect(h.grants.grant(g)).rejects.toThrow();
      expect(await h.recorded(org)).toEqual([recordedAs(g)]);
      expect(await h.creditsLeft(org)).toBe(0);
      expect(await h.grants.grant(g)).toBe("duplicate");
      expect(await h.creditsLeft(org)).toBe(10_000);
    });

    it.each<[string, Partial<NewCreditGrant>]>([
      ["an amount of 0", { amount: 0 }],
      ["a negative amount", { amount: -1 }],
      ["a fractional amount", { amount: 1.5 }],
      ["an amount that is not a number", { amount: Number.NaN }],
      ["an amount beyond a safe integer", { amount: Number.MAX_SAFE_INTEGER + 1 }],
      ["a fractional expiry", { expiresAt: 1.5 }],
      ["an expiry that is not a number", { expiresAt: Number.NaN }],
    ])("throws before recording a grant the budget would refuse: %s", async (_, change) => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      await expect(h.grants.grant(purchase(h, org, change))).rejects.toThrow();
      expect(await h.recorded(org)).toEqual([]);
      expect(await h.creditsLeft(org)).toBe(0);
    });

    it("pushes nothing for a conflict or an organization that never existed", async () => {
      const h = harness();
      const { organizationId: org } = await h.seedOrganization();
      const g = purchase(h, org);
      await h.grants.grant(g);
      expect(await h.grants.grant({ ...g, amount: 1 })).toBe("conflict");
      expect(await h.creditsLeft(org)).toBe(10_000);
      expect(await h.grants.grant(purchase(h, `org_missing_${unique()}`))).toBe(
        "organization_unavailable",
      );
    });

    it("keeps the grant through the purge of the organization's last workspace, and refuses a new one then (ADR 0068)", async () => {
      const h = harness();
      const { organizationId: org, workspaceId } = await h.seedOrganization();
      const g = purchase(h, org);
      await h.grants.grant(g);
      await h.purgeWorkspace(workspaceId);
      expect(await h.recorded(org)).toEqual([recordedAs(g)]);
      expect(await h.creditsLeft(org)).toBe(10_000);
      // An event resent after the purge finds its grant, and pushes it again, which counts nothing.
      expect(await h.grants.grant(g)).toBe("duplicate");
      expect(await h.creditsLeft(org)).toBe(10_000);
      expect(await h.grants.grant(purchase(h, org))).toBe("organization_unavailable");
      expect(await h.creditsLeft(org)).toBe(10_000);
    });

    describe("voiding a purchase's credits on a refund or dispute (ADR 0063, amendment of 2026-12-09)", () => {
      /** A purchase of `org` granted through `processor`, paid as `payment`. */
      async function granted(
        h: CreditGrantStoreHarness,
        org: string,
        payment = `pi_test_${unique()}`,
        processor = "test",
      ): Promise<CreditGrant> {
        const g = purchase(h, org, {
          paymentReference: payment,
          idempotencyKey: `purchase:${processor}:cs_${unique()}`,
        });
        await h.grants.grant(g);
        return recordedAs(g);
      }

      it("finds a purchase's grant by its processor and payment, in whichever organization recorded it", async () => {
        const h = harness();
        const { organizationId: org } = await h.seedOrganization();
        const g = await granted(h, org, "pi_test_found");
        expect(await h.grants.purchaseGrantOf("test", "pi_test_found")).toEqual(g);
        expect(await h.grants.purchaseGrantOf("other", "pi_test_found")).toBeNull();
        expect(await h.grants.purchaseGrantOf("test", `pi_test_${unique()}`)).toBeNull();
      });

      it("records the voided units and lowers what the budget lends of the grant", async () => {
        const h = harness();
        const { organizationId: org } = await h.seedOrganization();
        const g = await granted(h, org);
        expect(await h.grants.raiseVoidedUnits(g, 4_000)).toEqual({
          voided: 4_000,
          grew: true,
          capped: true,
          withdrawn: 4_000,
        });
        expect(await h.recorded(org)).toEqual([{ ...g, voided: 4_000 }]);
        expect(await h.creditsLeft(org)).toBe(6_000);
        expect(await h.grants.raiseVoidedUnits(g, 10_000)).toEqual({
          voided: 10_000,
          grew: true,
          capped: true,
          withdrawn: 6_000,
        });
        expect(await h.creditsLeft(org)).toBe(0);
      });

      it("never lowers the voided units, so a repeated or older void changes nothing", async () => {
        const h = harness();
        const { organizationId: org } = await h.seedOrganization();
        const g = await granted(h, org);
        await h.grants.raiseVoidedUnits(g, 4_000);
        expect(await h.grants.raiseVoidedUnits(g, 4_000)).toEqual({
          voided: 4_000,
          grew: false,
          capped: true,
          withdrawn: 0,
        });
        expect(await h.grants.raiseVoidedUnits(g, 0)).toEqual({
          voided: 4_000,
          grew: false,
          capped: true,
          withdrawn: 0,
        });
        expect(await h.recorded(org)).toEqual([{ ...g, voided: 4_000 }]);
        expect(await h.creditsLeft(org)).toBe(6_000);
      });

      it("voids in the grant's organization only, never another's", async () => {
        const h = harness();
        const { organizationId: org } = await h.seedOrganization();
        const { organizationId: other } = await h.seedOrganization();
        const g = await granted(h, org);
        await granted(h, other);
        await h.grants.raiseVoidedUnits(g, 10_000);
        expect(await h.creditsLeft(org)).toBe(0);
        expect(await h.creditsLeft(other)).toBe(10_000);
        expect((await h.recorded(other)).map((r) => r.voided)).toEqual([0]);
      });

      it("says when the cap was not pushed, keeping the record and that it grew, and a resent void completes it", async () => {
        const h = harness();
        const { organizationId: org } = await h.seedOrganization();
        const g = await granted(h, org);
        h.failNextPush();
        expect(await h.grants.raiseVoidedUnits(g, 10_000)).toEqual({
          voided: 10_000,
          grew: true,
          capped: false,
          withdrawn: 0,
        });
        expect(await h.recorded(org)).toEqual([{ ...g, voided: 10_000 }]);
        expect(await h.creditsLeft(org)).toBe(10_000);
        expect(await h.grants.raiseVoidedUnits(g, 10_000)).toEqual({
          voided: 10_000,
          grew: false,
          capped: true,
          withdrawn: 10_000,
        });
        expect(await h.creditsLeft(org)).toBe(0);
      });

      it("pushes a resent purchase of a voided grant as what is left of it, so nothing voided comes back", async () => {
        const h = harness();
        const { organizationId: org } = await h.seedOrganization();
        const g = purchase(h, org);
        h.failNextPush();
        await expect(h.grants.grant(g)).rejects.toThrow();
        // Voided while the budget never counted the grant: the resent purchase pushes what is left.
        await h.grants.raiseVoidedUnits(recordedAs(g), 4_000);
        expect(await h.grants.grant(g)).toBe("duplicate");
        expect(await h.creditsLeft(org)).toBe(6_000);
      });

      it.each([
        ["more units than it holds", 10_001],
        ["negative units", -1],
        ["part of a unit", 0.5],
      ])("throws before recording a void of %s", async (_label, voided) => {
        const h = harness();
        const { organizationId: org } = await h.seedOrganization();
        const g = await granted(h, org);
        await expect(h.grants.raiseVoidedUnits(g, voided)).rejects.toThrow();
        expect(await h.recorded(org)).toEqual([g]);
        expect(await h.creditsLeft(org)).toBe(10_000);
      });
    });
  });
}
