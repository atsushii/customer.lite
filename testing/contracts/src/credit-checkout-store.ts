// SPDX-License-Identifier: AGPL-3.0-only
import type { CreditCheckoutStore, RecordedCheckout } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The CreditCheckoutStore contract (ADR 0064, amendment of 2026-11-28; ADR 0068, amendment of
// 2026-11-29): the control plane's record of the credit-pack checkouts it opened for
// organizations, until each can no longer be paid. A checkout is recorded only while its
// organization has an open workspace, so the close of its last one either finds it or it was
// refused. The open checkouts of organizations with no open workspace are read by the minute job,
// and, given its workspace, by a close, which reads only that workspace's organization's; neither
// returns a checkout past its expiry, nor another processor's, nor another organization's. The
// payment webhook finds a recorded checkout, with the packs and credits it sold, also once it has
// ended, until the minute job forgets it (ADR 0068, amendment of 2026-12-06).

export interface CreditCheckoutStoreHarness {
  checkouts: CreditCheckoutStore;
  /** Inserts a new organization with no workspace into the control plane and returns its ID. */
  seedOrganization(): Promise<string>;
  /** Inserts a new open workspace of the organization and returns its ID. */
  seedWorkspace(organizationId: string): Promise<string>;
  /** Closes the workspace as ADR 0064's close does. */
  closeWorkspace(workspaceId: string): Promise<void>;
  /** Reopens a closed workspace, as the operator's reopen does. */
  reopenWorkspace(workspaceId: string): Promise<void>;
  /** Marks a closed workspace's purge as started, as ADR 0064's purge does. */
  startPurge(workspaceId: string): Promise<void>;
}

const unique = () => Math.random().toString(36).slice(2, 10);
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

export function describeCreditCheckoutStore(
  name: string,
  harness: () => CreditCheckoutStoreHarness,
): void {
  describe(`CreditCheckoutStore contract: ${name}`, () => {
    const checkout = (
      organizationId: string,
      change: Partial<RecordedCheckout> = {},
    ): RecordedCheckout => ({
      processor: "test",
      checkoutId: `cs_${unique()}`,
      organizationId,
      packs: 2,
      credits: 20_000,
      expiresAt: NOW + HOUR,
      ...change,
    });
    const ids = (rows: RecordedCheckout[]) => rows.map((r) => r.checkoutId).sort();
    /** An organization with one open workspace. */
    async function organization(h: CreditCheckoutStoreHarness) {
      const organizationId = await h.seedOrganization();
      return { organizationId, workspaceId: await h.seedWorkspace(organizationId) };
    }

    it("answers at the close of an organization's last open workspace its open checkouts, and no other organization's", async () => {
      const h = harness();
      const { organizationId: a, workspaceId } = await organization(h);
      const { organizationId: b, workspaceId: other } = await organization(h);
      const open = checkout(a);
      await h.checkouts.record(open);
      await h.checkouts.record(checkout(a, { expiresAt: NOW }));
      await h.checkouts.record(checkout(b));
      await h.checkouts.record(checkout(a, { processor: "another" }));
      for (const ws of [workspaceId, other]) await h.closeWorkspace(ws);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, {
          workspaceId: workspaceId,
        }),
      ).toEqual([open]);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW + HOUR, 100, {
          workspaceId: workspaceId,
        }),
      ).toEqual([]);
    });

    it("answers nothing at a close while another workspace of the organization is open", async () => {
      const h = harness();
      const { organizationId, workspaceId: closed } = await organization(h);
      const open = await h.seedWorkspace(organizationId);
      const kept = checkout(organizationId);
      await h.checkouts.record(kept);
      await h.closeWorkspace(closed);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, {
          workspaceId: closed,
        }),
      ).toEqual([]);
      expect(
        ids(await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 1000)),
      ).not.toContain(kept.checkoutId);
      await h.closeWorkspace(open);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, {
          workspaceId: open,
        }),
      ).toEqual([kept]);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, {
          workspaceId: closed,
        }),
      ).toEqual([kept]);
    });

    it("reads whether an organization has an open workspace: one beside a closed one does, none closed, being purged, or unknown does not", async () => {
      const h = harness();
      const { organizationId, workspaceId: closed } = await organization(h);
      const open = await h.seedWorkspace(organizationId);
      await h.closeWorkspace(closed);
      expect(await h.checkouts.organizationHasOpenWorkspace(organizationId)).toBe(true);
      await h.closeWorkspace(open);
      await h.startPurge(open);
      expect(await h.checkouts.organizationHasOpenWorkspace(organizationId)).toBe(false);
      expect(await h.checkouts.organizationHasOpenWorkspace(await h.seedOrganization())).toBe(
        false,
      );
      expect(await h.checkouts.organizationHasOpenWorkspace(`org_unknown_${unique()}`)).toBe(false);
    });

    it("records a checkout once, however often it is recorded", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await organization(h);
      const once = checkout(organizationId);
      expect(await h.checkouts.record(once)).toBe("recorded");
      expect(await h.checkouts.record(once)).toBe("recorded");
      await h.closeWorkspace(workspaceId);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, {
          workspaceId: workspaceId,
        }),
      ).toEqual([once]);
    });

    it("refuses to record a checkout of an organization with no open workspace, or unknown, recording nothing", async () => {
      const h = harness();
      const { organizationId: closedOrg, workspaceId: closed } = await organization(h);
      const purging = await h.seedWorkspace(closedOrg);
      for (const ws of [closed, purging]) await h.closeWorkspace(ws);
      await h.startPurge(purging);
      const empty = await h.seedOrganization();
      for (const org of [closedOrg, empty, `org_unknown_${unique()}`]) {
        expect(await h.checkouts.record(checkout(org))).toBe("organization_unavailable");
      }
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, {
          workspaceId: closed,
        }),
      ).toEqual([]);
    });

    it("records a checkout while one workspace of the organization is open beside a closed one", async () => {
      const h = harness();
      const { organizationId, workspaceId: closed } = await organization(h);
      await h.seedWorkspace(organizationId);
      await h.closeWorkspace(closed);
      expect(await h.checkouts.record(checkout(organizationId))).toBe("recorded");
    });

    it("records a checkout once a closed workspace reopens, and a close of it then finds the checkout", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await organization(h);
      await h.closeWorkspace(workspaceId);
      await h.reopenWorkspace(workspaceId);
      const reopened = checkout(organizationId);
      expect(await h.checkouts.record(reopened)).toBe("recorded");
      await h.closeWorkspace(workspaceId);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, { workspaceId }),
      ).toEqual([reopened]);
    });

    it("records a checkout once a new workspace opens in an organization whose workspaces were all closed, and the minute job then skips its checkouts", async () => {
      const h = harness();
      const { organizationId, workspaceId: closed } = await organization(h);
      const earlier = checkout(organizationId);
      await h.checkouts.record(earlier);
      await h.closeWorkspace(closed);
      await h.seedWorkspace(organizationId);
      const later = checkout(organizationId);
      expect(await h.checkouts.record(later)).toBe("recorded");
      const found = ids(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 1000),
      );
      expect(found).not.toContain(earlier.checkoutId);
      expect(found).not.toContain(later.checkoutId);
    });

    it("answers an organization's open checkouts at a close up to the limit", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await organization(h);
      await h.checkouts.record(checkout(organizationId));
      await h.checkouts.record(checkout(organizationId));
      await h.closeWorkspace(workspaceId);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 1, {
          workspaceId: workspaceId,
        }),
      ).toHaveLength(1);
    });

    it("answers the open checkouts of organizations with no open workspace only, up to the limit", async () => {
      const h = harness();
      const { organizationId: closedOrg, workspaceId: closed } = await organization(h);
      const { organizationId: openOrg } = await organization(h);
      const first = checkout(closedOrg);
      const second = checkout(closedOrg);
      await h.checkouts.record(first);
      await h.checkouts.record(second);
      await h.checkouts.record(checkout(closedOrg, { expiresAt: NOW }));
      await h.checkouts.record(checkout(openOrg));
      await h.checkouts.record(checkout(closedOrg, { processor: "another" }));
      await h.closeWorkspace(closed);
      const found = await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100);
      const ofClosed = found.filter((r) => r.organizationId === closedOrg);
      expect(ids(ofClosed)).toEqual(ids([first, second]));
      expect(found.some((r) => r.organizationId === openOrg)).toBe(false);
      expect(await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 1)).toHaveLength(
        1,
      );
    });

    it("finds a recorded checkout by its processor and ID, with what it sold, and no other", async () => {
      const h = harness();
      const { organizationId } = await organization(h);
      const recorded = checkout(organizationId, { packs: 3, credits: 30_000 });
      await h.checkouts.record(recorded);
      expect(await h.checkouts.find("test", recorded.checkoutId)).toEqual(recorded);
      expect(await h.checkouts.find("another", recorded.checkoutId)).toBeNull();
      expect(await h.checkouts.find("test", `cs_${unique()}`)).toBeNull();
    });

    it("finds a checkout that has ended or expired, until it is forgotten", async () => {
      const h = harness();
      const { organizationId } = await organization(h);
      const expired = checkout(organizationId, { expiresAt: NOW });
      await h.checkouts.record(expired);
      expect(await h.checkouts.find("test", expired.checkoutId)).toEqual(expired);
      await h.checkouts.removeExpired(NOW - 1);
      expect(await h.checkouts.find("test", expired.checkoutId)).toEqual(expired);
      await h.checkouts.removeExpired(NOW);
      expect(await h.checkouts.find("test", expired.checkoutId)).toBeNull();
    });

    it("marks a checkout ended, so it is no longer open but is still found, never moving its expiry later", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await organization(h);
      const marked = checkout(organizationId);
      const kept = checkout(organizationId, { expiresAt: NOW + 2 * HOUR });
      const early = checkout(organizationId, { expiresAt: NOW + 1 });
      for (const c of [marked, kept, early]) await h.checkouts.record(c);
      await h.checkouts.markEnded("test", marked.checkoutId, NOW);
      await h.checkouts.markEnded("test", early.checkoutId, NOW + HOUR);
      await h.checkouts.markEnded("another", kept.checkoutId, NOW);
      await h.closeWorkspace(workspaceId);
      expect(
        ids(
          await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", NOW, 100, {
            workspaceId,
          }),
        ),
      ).toEqual(ids([kept, early]));
      expect(await h.checkouts.find("test", marked.checkoutId)).toEqual({
        ...marked,
        expiresAt: NOW,
      });
      expect(await h.checkouts.find("test", early.checkoutId)).toEqual(early);
    });

    it("forgets every checkout that ended at or before the time given, and keeps the others", async () => {
      const h = harness();
      const { organizationId, workspaceId } = await organization(h);
      const kept = checkout(organizationId, { expiresAt: NOW + 2 * HOUR });
      const gone = checkout(organizationId, { expiresAt: NOW });
      await h.checkouts.record(kept);
      await h.checkouts.record(gone);
      await h.checkouts.removeExpired(NOW + HOUR);
      await h.closeWorkspace(workspaceId);
      expect(
        await h.checkouts.openOfOrganizationsWithNoOpenWorkspace("test", 0, 100, {
          workspaceId: workspaceId,
        }),
      ).toEqual([kept]);
      expect(await h.checkouts.find("test", gone.checkoutId)).toBeNull();
    });
  });
}
