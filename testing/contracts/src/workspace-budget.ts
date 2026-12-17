// SPDX-License-Identifier: AGPL-3.0-only
import {
  type AllowancePush,
  type LeaseGrant,
  type LeaseTerms,
  type ProjectRef,
  type ProjectScope,
  type WorkspaceBudget,
  type WorkspaceBudgetControl,
} from "@customer-lite/core";
import { scopeForTest, type ManualClock } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";

// The WorkspaceBudget contract (ADR 0013, ADR 0063, ADR 0064, ADR 0068). Every implementation runs
// it: one budget per organization, shared by its workspaces; the allowance lends only inside the
// allowance period it was pushed with, and a count is kept per period (source and start), never
// reset by a push that goes back; leases draw from one source each, the allowance before the
// organization's credits (ADR 0068, amendment of 2026-11-29), by earliest expiry, for the projects
// of every workspace in it; requests and reports are idempotent; an expired lease's unused units
// come back once, and only to a source that still lends; waiting projects are woken when units
// come; a purged workspace keeps only its tombstone, and the organization its credits. A cap on a
// credit grant, from a refund or dispute that voided units of it (ADR 0063, amendment of
// 2026-12-09), only ever lowers what it lends in all, and reclaims no unit already lent.

export interface WorkspaceBudgetHarness {
  budget: WorkspaceBudget & WorkspaceBudgetControl;
  /** The clock the budget reads; each test sets it. */
  clock: ManualClock;
  leaseTerms: LeaseTerms;
  /** Makes `workspaceId` a workspace of `organizationId`, as the control plane's link does. */
  link(workspaceId: string, organizationId: string): void;
  /** Every project store the budget woke, in order. */
  wakes(): Promise<ProjectRef[]>;
  /**
   * Makes the next `count` wakes of the workspace's projects throw, as an unreachable project store
   * would. Kept per workspace, as `duringNextWake` is: a platform can run another organization's
   * wake at any time (a Durable Object's alarm), and that wake must not take it.
   */
  failWakes(workspaceId: string, count: number): void;
  /** Runs the organization budget's pending wake now, whatever its time; false if none is pending. */
  fireWake(organizationId: string): Promise<boolean>;
  /** When the organization budget's pending wake is due, or null if none is pending. */
  scheduledWake(organizationId: string): Promise<number | null>;
  /** Runs `action` inside the next wake of a project of the workspace, before that wake returns. */
  duringNextWake(workspaceId: string, action: () => Promise<void>): void;
  /** How long a failed wake waits before it is tried again. */
  wakeRetryMs: number;
}

const unique = () => Math.random().toString(36).slice(2, 10);

// Far enough ahead of the real time that a platform timer set from this clock never fires by itself.
const NOV_1 = Date.UTC(2031, 10, 1);
const NOV_10 = Date.UTC(2031, 10, 10);
const DEC_1 = Date.UTC(2031, 11, 1);
const JAN_1 = Date.UTC(2032, 0, 1);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The operator's allowance of November 2031, unless changed. */
const allowance = (change: Partial<AllowancePush> = {}): AllowancePush => ({
  source: "operator",
  emails: 100,
  start: NOV_1,
  end: DEC_1,
  version: 1,
  ...change,
});
const applied = { outcome: "applied" };

export function describeWorkspaceBudget(name: string, harness: () => WorkspaceBudgetHarness): void {
  describe(`WorkspaceBudget contract: ${name}`, () => {
    function setup() {
      const h = harness();
      h.clock.set(NOV_10);
      const organizationId = `org_budget_${unique()}`;
      const workspaceId = `wsp_budget_${unique()}`;
      const otherWorkspaceId = `${workspaceId}_2`;
      h.link(workspaceId, organizationId);
      h.link(otherWorkspaceId, organizationId);
      const project = scopeForTest(workspaceId, `prj_budget_${unique()}`);
      const sibling = scopeForTest(workspaceId, `${project.projectId}_2`);
      const neighbour = scopeForTest(otherWorkspaceId, `${project.projectId}_3`);
      const push = (change: Partial<AllowancePush> = {}) =>
        h.budget.pushAllowance(organizationId, allowance(change));
      const lease = async (key = unique(), from: ProjectScope = project): Promise<LeaseGrant> => {
        const outcome = await h.budget.requestLease(from, key);
        if (outcome.outcome !== "granted") {
          throw new Error(`expected a grant, got ${outcome.outcome}`);
        }
        return outcome.grant;
      };
      const drain = async (from: ProjectScope = project): Promise<LeaseGrant[]> => {
        const grants: LeaseGrant[] = [];
        for (;;) {
          const outcome = await h.budget.requestLease(from, unique());
          if (outcome.outcome !== "granted") return grants;
          grants.push(outcome.grant);
        }
      };
      /** Reports the grant once it has expired, moving the clock there if it is not yet. */
      const report = async (grant: LeaseGrant, consumed: number, from = project) => {
        h.clock.set(Math.max(h.clock.now(), grant.expiresAt));
        return h.budget.reportLease(from, grant.grantId, consumed);
      };
      const balance = () => h.budget.balance(organizationId);
      const allowanceLeft = async () => (await balance()).allowance?.left ?? 0;
      const credit = (id: string, amount: number, expiresAt = JAN_1, org = organizationId) =>
        h.budget.pushCreditGrant(org, { creditGrantId: id, amount, expiresAt });
      return {
        ...h,
        /** Every project store of this organization's workspaces the budget woke, in order. */
        organizationWakes: async () =>
          (await h.wakes()).filter(
            (woken) => woken.workspaceId === workspaceId || woken.workspaceId === otherWorkspaceId,
          ),
        organizationId,
        workspaceId,
        otherWorkspaceId,
        project,
        sibling,
        neighbour,
        push,
        lease,
        drain,
        report,
        balance,
        allowanceLeft,
        credit,
      };
    }

    it("lends nothing to an organization with neither an allowance nor credits", async () => {
      const { budget, project, balance } = setup();
      expect(await balance()).toEqual({ allowance: null, credits: { left: 0 } });
      expect(await budget.requestLease(project, "k1")).toEqual({ outcome: "exhausted" });
    });

    it("lends the allowance in chunks of at most leaseUnits, the last one smaller, then nothing", async () => {
      const { push, leaseTerms, drain, balance } = setup();
      const emails = leaseTerms.leaseUnits * 2 + 1;
      expect(await push({ emails })).toEqual(applied);
      const grants = await drain();
      expect(grants.map((g) => g.amount)).toEqual([
        leaseTerms.leaseUnits,
        leaseTerms.leaseUnits,
        1,
      ]);
      for (const grant of grants) {
        expect(grant.source).toEqual({ kind: "allowance" });
        expect(grant.expiresAt).toBe(NOV_10 + leaseTerms.leaseTtlMs);
      }
      expect(new Set(grants.map((g) => g.grantId)).size).toBe(3);
      expect(await balance()).toEqual({
        allowance: { ...allowance({ emails }), left: 0 },
        credits: { left: 0 },
      });
    });

    it("returns the same grant for a repeated key, and a new one for another project's same key", async () => {
      const { push, sibling, lease, leaseTerms, allowanceLeft } = setup();
      const units = leaseTerms.leaseUnits;
      await push({ emails: units * 3 });
      const first = await lease("key-1");
      expect(await lease("key-1")).toEqual(first);
      expect(await allowanceLeft()).toBe(units * 2);
      const other = await lease("key-1", sibling);
      expect(other.grantId).not.toBe(first.grantId);
      expect(await allowanceLeft()).toBe(units);
    });

    it("lends only inside the pushed allowance period, and no lease outlives its end", async () => {
      const { budget, project, push, lease, clock } = setup();
      clock.set(NOV_1 - 1);
      await push();
      expect(await budget.requestLease(project, "early")).toEqual({ outcome: "exhausted" });
      clock.set(DEC_1 - 1000);
      expect((await lease()).expiresAt).toBe(DEC_1);
      clock.set(DEC_1);
      // The budget never rolls into the next month by itself: only the next push lends again.
      expect(await budget.requestLease(project, "late")).toEqual({ outcome: "exhausted" });
    });

    it("applies only a newer version; an increase lends at once, a decrease keeps what is lent", async () => {
      const { push, leaseTerms, drain, lease, allowanceLeft } = setup();
      const units = leaseTerms.leaseUnits;
      await push({ emails: units, version: 5 });
      await drain();
      // An older or equal version is answered applied and changes nothing (ADR 0035).
      expect(await push({ emails: units * 9, version: 4 })).toEqual(applied);
      expect(await push({ emails: units * 9, version: 5 })).toEqual(applied);
      expect(await allowanceLeft()).toBe(0);
      expect(await push({ emails: units * 2, version: 6 })).toEqual(applied);
      expect((await lease()).amount).toBe(units);
      expect(await push({ emails: 1, version: 7 })).toEqual(applied);
      expect(await allowanceLeft()).toBe(0);
    });

    it("keeps the count of an allowance period across pushes, and starts a new one for a new period", async () => {
      const { push, leaseTerms, drain, lease, allowanceLeft, clock } = setup();
      await push({ emails: leaseTerms.leaseUnits });
      await drain();
      // An upgrade within the period keeps what was lent.
      await push({ emails: leaseTerms.leaseUnits + 3, version: 2 });
      expect(await allowanceLeft()).toBe(3);
      clock.set(DEC_1);
      expect(await push({ start: DEC_1, end: JAN_1, version: 3 })).toEqual(applied);
      expect(await allowanceLeft()).toBe(100);
      await lease();
      // A late push of November resumes November's count: it cannot reset December's, nor lend
      // November again, as its period has ended.
      expect(await push({ emails: 500, version: 4 })).toEqual(applied);
      expect(await allowanceLeft()).toBe(0);
      expect(await push({ start: DEC_1, end: JAN_1, version: 5 })).toEqual(applied);
      expect(await allowanceLeft()).toBe(100 - leaseTerms.leaseUnits);
    });

    it("refuses a push that would begin a count after its end or earlier than the latest held", async () => {
      const { push, clock } = setup();
      clock.set(DEC_1);
      await push({ start: DEC_1, end: JAN_1 });
      expect(await push({ version: 2 })).toEqual({ outcome: "refused", reason: "ended" });
      expect(await push({ start: NOV_10, end: JAN_1, version: 3 })).toEqual({
        outcome: "refused",
        reason: "earlier_start",
      });
    });

    it("never begins again a count it dropped, and an older read after a refused push changes nothing", async () => {
      const { push, drain, allowanceLeft, clock } = setup();
      await push({ emails: 30 });
      await drain();
      await push({ source: "paid", start: NOV_10, emails: 5, version: 2 });
      clock.set(NOV_10 + 1);
      await push({ source: "paid", start: NOV_10 + 1, emails: 5, version: 3 });
      expect(await allowanceLeft()).toBe(5);
      // The paid count is refunded to operator November, which was dropped from the two counts
      // held: pushing it again lends nothing, nor does the paid count it says no longer applies.
      expect(await push({ emails: 30, version: 10 })).toEqual({
        outcome: "refused",
        reason: "earlier_start",
      });
      expect(await allowanceLeft()).toBe(0);
      // A read older than the refused push, delivered after it, is not newer: it changes nothing.
      expect(await push({ source: "paid", start: NOV_10 + 1, emails: 9, version: 4 })).toEqual(
        applied,
      );
      expect(await allowanceLeft()).toBe(0);
    });

    it("keeps a project's leases to its workspace, even under a project ID another workspace uses", async () => {
      const { budget, push, lease, otherWorkspaceId, project, clock } = setup();
      await push();
      const grant = await lease("shared-key");
      const twin = scopeForTest(otherWorkspaceId, project.projectId);
      await expect(budget.requestLease(twin, "shared-key")).rejects.toThrow();
      clock.set(grant.expiresAt);
      expect(await budget.reportLease(twin, grant.grantId, 0)).toEqual({
        outcome: "refused",
        reason: "unknown_grant",
      });
    });

    it("stops lending the allowance at once when a push ends its period early, while credits still lend", async () => {
      const { budget, project, push, credit, lease, clock } = setup();
      await push({ source: "paid", start: NOV_1, end: DEC_1 });
      await credit("crg_1", 5);
      expect((await lease()).source).toEqual({ kind: "allowance" });
      // A refund recorded now ends the period: the push keeps its source and start.
      expect(await push({ source: "paid", end: NOV_10, version: 2 })).toEqual(applied);
      expect((await lease()).source).toEqual({ kind: "credit", creditGrantId: "crg_1" });
      clock.set(NOV_10 + HOUR);
      expect(await budget.requestLease(project, "after")).toEqual({ outcome: "exhausted" });
    });

    it("lends credits after the allowance, from the grant that expires first, one source per lease", async () => {
      const { push, credit, lease } = setup();
      await push({ emails: 3 });
      await credit("crg_late", 50, JAN_1);
      await credit("crg_early", 2, DEC_1 + DAY);
      const fromAllowance = await lease();
      expect(fromAllowance).toMatchObject({ amount: 3, source: { kind: "allowance" } });
      expect(await lease()).toMatchObject({
        amount: 2,
        source: { kind: "credit", creditGrantId: "crg_early" },
      });
      expect(await lease()).toMatchObject({
        source: { kind: "credit", creditGrantId: "crg_late" },
      });
    });

    it("lends credits after the allowance period too, never from an expired grant, and no lease outlives its grant", async () => {
      const { budget, project, credit, lease, clock, push } = setup();
      await push();
      await credit("crg_1", 10, DEC_1 + HOUR / 2);
      await credit("crg_old", 10, NOV_10);
      clock.set(DEC_1);
      const grant = await lease();
      expect(grant).toMatchObject({ source: { kind: "credit", creditGrantId: "crg_1" } });
      expect(grant.expiresAt).toBe(DEC_1 + HOUR / 2);
      clock.set(DEC_1 + HOUR);
      expect(await budget.requestLease(project, "k")).toEqual({ outcome: "exhausted" });
    });

    it("lends the organization's credits to the projects of every workspace in it, from one pool", async () => {
      const { budget, project, neighbour, credit, lease, balance, leaseTerms } = setup();
      const units = leaseTerms.leaseUnits;
      await credit("crg_1", units + 3);
      expect(await lease("k1", neighbour)).toMatchObject({
        amount: units,
        source: { kind: "credit", creditGrantId: "crg_1" },
      });
      expect((await balance()).credits).toEqual({ left: 3 });
      expect(await lease("k2", project)).toMatchObject({
        amount: 3,
        source: { kind: "credit", creditGrantId: "crg_1" },
      });
      expect(await balance()).toEqual({ allowance: null, credits: { left: 0 } });
      expect(await budget.requestLease(neighbour, "k3")).toEqual({ outcome: "exhausted" });
      expect(await budget.requestLease(project, "k4")).toEqual({ outcome: "exhausted" });
    });

    it("never lends past the organization's credits when its workspaces draw at once", async () => {
      const { project, sibling, neighbour, credit, drain, leaseTerms } = setup();
      const amount = leaseTerms.leaseUnits * 5 + 2;
      await credit("crg_1", amount);
      const all = (await Promise.all([drain(project), drain(sibling), drain(neighbour)])).flat();
      expect(all.reduce((sum, g) => sum + g.amount, 0)).toBe(amount);
    });

    it("keeps each organization's credits to itself", async () => {
      const h = setup();
      const otherOrg = `org_budget_${unique()}`;
      const outsider = scopeForTest(`wsp_budget_${unique()}`, `prj_budget_${unique()}`);
      h.link(outsider.workspaceId, otherOrg);
      await h.credit("crg_theirs", 1, JAN_1, otherOrg);
      expect(await h.budget.requestLease(h.project, "k")).toEqual({ outcome: "exhausted" });
      expect((await h.balance()).credits).toEqual({ left: 0 });
      await h.credit("crg_mine", 2);
      expect((await h.budget.requestLease(outsider, "k")).outcome).toBe("granted");
      expect(await h.budget.balance(otherOrg)).toMatchObject({ credits: { left: 0 } });
      expect((await h.lease()).source).toEqual({ kind: "credit", creditGrantId: "crg_mine" });
    });

    it("adds a credit grant once, whatever its later pushes say", async () => {
      const { credit, balance } = setup();
      expect(await credit("crg_1", 10)).toEqual({ applied: true });
      expect(await credit("crg_1", 999)).toEqual({ applied: false });
      expect((await balance()).credits).toEqual({ left: 10 });
    });

    describe("capping a credit grant whose units a refund or dispute voided (ADR 0063, amendment of 2026-12-09)", () => {
      const cap = (h: ReturnType<typeof setup>, creditGrantId: string, amount: number) =>
        h.budget.capCreditGrant(h.organizationId, { creditGrantId, amount });

      it("lends no more of the grant than the cap, and nothing once capped at 0", async () => {
        const h = setup();
        await h.credit("crg_1", 50);
        expect(await cap(h, "crg_1", 30)).toEqual({ applied: true, withdrawn: 20 });
        expect((await h.balance()).credits).toEqual({ left: 30 });
        expect(await cap(h, "crg_1", 0)).toEqual({ applied: true, withdrawn: 30 });
        expect((await h.balance()).credits).toEqual({ left: 0 });
        expect(await h.budget.requestLease(h.project, "k")).toEqual({ outcome: "exhausted" });
      });

      it("never raises what the grant lends, so a repeated or older cap changes nothing", async () => {
        const h = setup();
        await h.credit("crg_1", 50);
        await cap(h, "crg_1", 20);
        await cap(h, "crg_1", 40);
        await h.credit("crg_1", 50);
        expect((await h.balance()).credits).toEqual({ left: 20 });
      });

      it("reclaims no unit already lent, and lets units given back beyond the cap lapse", async () => {
        const h = setup();
        await h.credit("crg_1", h.leaseTerms.leaseUnits * 2);
        const used = await h.lease();
        const unused = await h.lease();
        // All of it is lent, so the cap withdraws nothing at once.
        expect(await cap(h, "crg_1", 0)).toEqual({ applied: true, withdrawn: 0 });
        expect((await h.balance()).credits).toEqual({ left: 0 });
        expect(await h.report(used, used.amount)).toEqual({ outcome: "recorded" });
        expect(await h.report(unused, 0)).toEqual({ outcome: "recorded" });
        expect((await h.balance()).credits).toEqual({ left: 0 });
        expect(await h.budget.requestLease(h.project, "k")).toEqual({ outcome: "exhausted" });
      });

      it("lends again units given back below a partial cap", async () => {
        const h = setup();
        const units = h.leaseTerms.leaseUnits;
        await h.credit("crg_1", units * 2);
        const unused = await h.lease();
        expect(await cap(h, "crg_1", units + 1)).toEqual({ applied: true, withdrawn: units - 1 });
        expect((await h.balance()).credits).toEqual({ left: 1 });
        await h.report(unused, 0);
        expect((await h.balance()).credits).toEqual({ left: units + 1 });
      });

      it("caps only the grant named, in its own organization, and nothing it does not hold", async () => {
        const h = setup();
        const otherOrg = `org_budget_${unique()}`;
        await h.credit("crg_1", 10);
        await h.credit("crg_2", 10);
        await h.credit("crg_1", 10, JAN_1, otherOrg);
        await cap(h, "crg_1", 0);
        expect((await h.balance()).credits).toEqual({ left: 10 });
        expect(await h.budget.balance(otherOrg)).toMatchObject({ credits: { left: 10 } });
        expect(await cap(h, "crg_missing", 0)).toEqual({ applied: false, withdrawn: 0 });
      });

      it("throws on a cap that is not a whole number of at least 0", async () => {
        const h = setup();
        await h.credit("crg_1", 10);
        await expect(cap(h, "crg_1", -1)).rejects.toThrow();
        await expect(cap(h, "crg_1", 0.5)).rejects.toThrow();
        await expect(cap(h, "", 0)).rejects.toThrow();
        expect((await h.balance()).credits).toEqual({ left: 10 });
      });
    });

    it("shares one allowance among the workspaces of an organization, never lending past it when they draw at once", async () => {
      const { push, project, sibling, neighbour, drain, leaseTerms } = setup();
      const emails = leaseTerms.leaseUnits * 7 + 3;
      await push({ emails });
      const all = (await Promise.all([drain(project), drain(sibling), drain(neighbour)])).flat();
      expect(all.reduce((sum, g) => sum + g.amount, 0)).toBe(emails);
      expect(new Set(all.map((g) => g.grantId)).size).toBe(all.length);
    });

    it("keeps each organization's budget to itself", async () => {
      const h = setup();
      const otherOrg = `org_budget_${unique()}`;
      const outsider = scopeForTest(`wsp_budget_${unique()}`, `prj_budget_${unique()}`);
      h.link(outsider.workspaceId, otherOrg);
      await h.push({ emails: 5 });
      expect(await h.budget.requestLease(outsider, "k")).toEqual({ outcome: "exhausted" });
      expect((await h.budget.balance(otherOrg)).allowance).toBeNull();
      expect((await h.lease()).amount).toBe(5);
    });

    it("takes back an expired lease's unused units once, a lower count's difference later, and never a higher one", async () => {
      const { push, lease, report, allowanceLeft, leaseTerms } = setup();
      await push();
      const grant = await lease();
      expect(await report(grant, 5)).toEqual({ outcome: "recorded" });
      expect(await allowanceLeft()).toBe(100 - 5);
      expect(await report(grant, 5)).toEqual({ outcome: "recorded" });
      expect(await report(grant, 3)).toEqual({ outcome: "recorded" });
      expect(await allowanceLeft()).toBe(100 - 3);
      expect(await report(grant, leaseTerms.leaseUnits)).toEqual({ outcome: "recorded" });
      expect(await allowanceLeft()).toBe(100 - 3);
    });

    it("gives a report's unused units back to its count after that count became the previous one", async () => {
      const { push, lease, report, allowanceLeft } = setup();
      await push();
      const grant = await lease();
      await push({ source: "paid", start: NOV_10, emails: 7, version: 2 });
      expect(await report(grant, 5)).toEqual({ outcome: "recorded" });
      // The paid count, now current, is not given November's units.
      expect(await allowanceLeft()).toBe(7);
      // November, resumed, is.
      await push({ version: 3 });
      expect(await allowanceLeft()).toBe(100 - 5);
      await push({ source: "paid", start: NOV_10, emails: 7, version: 4 });
      expect(await allowanceLeft()).toBe(7);
    });

    it("refuses a report before the lease expires, and takes nothing back", async () => {
      const { budget, project, push, lease, allowanceLeft, leaseTerms } = setup();
      await push();
      const grant = await lease();
      expect(await budget.reportLease(project, grant.grantId, 0)).toEqual({
        outcome: "refused",
        reason: "not_expired",
      });
      expect(await allowanceLeft()).toBe(100 - leaseTerms.leaseUnits);
    });

    it("returns a credit lease's units to its grant while it is unexpired, and lets the rest lapse", async () => {
      const { push, credit, lease, report, balance, clock, allowanceLeft } = setup();
      await credit("crg_1", 10, DEC_1 + DAY);
      await credit("crg_2", 10, NOV_10 + 2 * HOUR);
      const fromSoon = await lease();
      expect(fromSoon.source).toEqual({ kind: "credit", creditGrantId: "crg_2" });
      const fromLater = await lease();
      clock.set(DEC_1 + HOUR);
      await report(fromLater, 4);
      await report(fromSoon, 0);
      expect((await balance()).credits).toEqual({ left: 6 });
      // Units of an allowance period the budget no longer holds lapse too.
      await push({ start: DEC_1, end: JAN_1, emails: 30 });
      const fromDecember = await lease();
      clock.set(JAN_1);
      await push({ start: JAN_1, end: JAN_1 + 31 * DAY, version: 2 });
      await push({ start: JAN_1 + 31 * DAY, end: JAN_1 + 59 * DAY, version: 3 });
      await report(fromDecember, 0);
      clock.set(JAN_1 + 31 * DAY);
      expect(await allowanceLeft()).toBe(100);
    });

    it("refuses a report of another project's lease or an unknown grant, and throws on a count outside the lease", async () => {
      const { budget, sibling, neighbour, push, lease, clock } = setup();
      await push();
      const grant = await lease();
      clock.set(grant.expiresAt);
      const unknown = { outcome: "refused", reason: "unknown_grant" };
      expect(await budget.reportLease(sibling, grant.grantId, 0)).toEqual(unknown);
      expect(await budget.reportLease(neighbour, grant.grantId, 0)).toEqual(unknown);
      expect(await budget.reportLease(sibling, "lea_missing", 0)).toEqual(unknown);
      await expect(budget.reportLease(sibling, grant.grantId, -1)).rejects.toThrow();
    });

    it("throws on a push that is not whole, non-negative numbers of a known source", async () => {
      const { push, budget, organizationId } = setup();
      await expect(push({ version: 0 })).rejects.toThrow();
      await expect(push({ emails: -1 })).rejects.toThrow();
      await expect(push({ source: "free" as "paid" })).rejects.toThrow();
      await expect(
        budget.pushCreditGrant(organizationId, { creditGrantId: "", amount: 1, expiresAt: 1 }),
      ).rejects.toThrow();
    });

    it("answers a replayed key with its old grant, even after its period ended, and lends nothing new", async () => {
      const { budget, project, push, lease, clock, allowanceLeft } = setup();
      await push();
      const grant = await lease("replayed");
      clock.set(DEC_1);
      await push({ start: DEC_1, end: JAN_1, version: 2 });
      expect(await budget.requestLease(project, "replayed")).toEqual({
        outcome: "granted",
        grant,
      });
      expect(await allowanceLeft()).toBe(100);
    });

    it("throws on an empty or overlong key, and for a workspace with no organization", async () => {
      const { budget, project } = setup();
      await expect(budget.requestLease(project, "")).rejects.toThrow();
      await expect(budget.requestLease(project, "k".repeat(129))).rejects.toThrow();
      const unlinked = scopeForTest(`wsp_budget_${unique()}`, `prj_budget_${unique()}`);
      await expect(budget.requestLease(unlinked, "k")).rejects.toThrow();
      // An unlinked workspace has no share of any budget, so purging it is done at once.
      await expect(budget.purge(unlinked.workspaceId)).resolves.toBeUndefined();
    });

    describe("waking waiting projects", () => {
      it("wakes them when an allowance increase lends again, once", async () => {
        const {
          organizationId,
          push,
          project,
          organizationWakes,
          fireWake,
          scheduledWake,
          drain,
          budget,
        } = setup();
        await push({ emails: 2 });
        await drain();
        await budget.registerWaiting(project);
        await budget.registerWaiting(project);
        expect(await scheduledWake(organizationId)).toBeNull();
        const before = (await organizationWakes()).length;
        await push({ emails: 5, version: 2 });
        expect(await scheduledWake(organizationId)).toBe(NOV_10);
        expect(await fireWake(organizationId)).toBe(true);
        expect((await organizationWakes()).slice(before)).toEqual([project]);
        expect(await scheduledWake(organizationId)).toBeNull();
        expect(await fireWake(organizationId)).toBe(false);
      });

      it("waits through the end of a period until the next one is pushed, then wakes every workspace's projects", async () => {
        const h = setup();
        const { organizationId, push, project, neighbour, budget, drain, clock } = h;
        await push({ emails: 1 });
        await drain();
        await budget.registerWaiting(project);
        await budget.registerWaiting(neighbour);
        clock.set(DEC_1 + 30_000);
        // No timer at the boundary: the month's push wakes them (the minute job's).
        expect(await h.scheduledWake(organizationId)).toBeNull();
        const before = (await h.organizationWakes()).length;
        await push({ start: DEC_1, end: JAN_1, version: 2 });
        expect(await h.scheduledWake(organizationId)).toBe(DEC_1 + 30_000);
        expect(await h.fireWake(organizationId)).toBe(true);
        expect((await h.organizationWakes()).slice(before)).toEqual(
          expect.arrayContaining([project, neighbour]),
        );
        expect((await h.organizationWakes()).length).toBe(before + 2);
      });

      it("wakes at a pushed period's start when it lies ahead", async () => {
        const { organizationId, push, project, budget, scheduledWake } = setup();
        await budget.registerWaiting(project);
        await push({ start: NOV_10 + HOUR, end: DEC_1 });
        expect(await scheduledWake(organizationId)).toBe(NOV_10 + HOUR);
      });

      it("keeps them waiting through a push with nothing to lend", async () => {
        const {
          organizationId,
          push,
          project,
          budget,
          scheduledWake,
          organizationWakes,
          fireWake,
        } = setup();
        await budget.registerWaiting(project);
        await push({ emails: 0 });
        expect(await scheduledWake(organizationId)).toBeNull();
        const before = (await organizationWakes()).length;
        expect(await fireWake(organizationId)).toBe(false);
        expect((await organizationWakes()).length).toBe(before);
      });

      it("wakes on units coming back, and on a credit grant the projects of every workspace in the organization", async () => {
        const h = setup();
        const { organizationId, push, project, neighbour, budget, lease, report, credit } = h;
        await push({ emails: 2 });
        const grant = await lease();
        await budget.registerWaiting(project);
        const before = (await h.organizationWakes()).length;
        await report(grant, 1);
        expect(await h.fireWake(organizationId)).toBe(true);
        expect((await h.organizationWakes()).slice(before)).toEqual([project]);

        await lease();
        await budget.registerWaiting(project);
        await budget.registerWaiting(neighbour);
        expect(await h.scheduledWake(organizationId)).toBeNull();
        const beforeCredit = (await h.organizationWakes()).length;
        await credit("crg_1", 1);
        expect(await h.fireWake(organizationId)).toBe(true);
        const woken = (await h.organizationWakes()).slice(beforeCredit);
        expect(woken).toEqual(expect.arrayContaining([project, neighbour]));
        expect(woken).toHaveLength(2);
        expect(await h.scheduledWake(organizationId)).toBeNull();
      });

      it("wakes at once a project that registers while units are there", async () => {
        const { organizationId, push, project, budget, organizationWakes, fireWake } = setup();
        await push({ emails: 1 });
        await budget.registerWaiting(project);
        const before = (await organizationWakes()).length;
        expect(await fireWake(organizationId)).toBe(true);
        expect((await organizationWakes()).slice(before)).toEqual([project]);
      });

      it("tries again only the projects whose wake failed", async () => {
        const h = setup();
        const { organizationId, budget, project, sibling: second, wakeRetryMs, push } = h;
        await budget.registerWaiting(project);
        await budget.registerWaiting(second);
        const before = (await h.organizationWakes()).length;
        await push({ emails: 1 });
        h.failWakes(h.workspaceId, 1);
        expect(await h.fireWake(organizationId)).toBe(true);
        expect((await h.organizationWakes()).slice(before)).toHaveLength(1);
        expect(await h.scheduledWake(organizationId)).toBe(NOV_10 + wakeRetryMs);
        expect(await h.fireWake(organizationId)).toBe(true);
        const all = (await h.organizationWakes()).slice(before);
        expect(all).toEqual(expect.arrayContaining([project, second]));
        expect(all).toHaveLength(2);
        expect(await h.fireWake(organizationId)).toBe(false);
      });

      it("keeps a project that registers again during its own wake", async () => {
        const {
          organizationId,
          workspaceId,
          budget,
          project,
          push,
          organizationWakes,
          fireWake,
          duringNextWake,
        } = setup();
        await push({ emails: 1 });
        await budget.registerWaiting(project);
        duringNextWake(workspaceId, () => budget.registerWaiting(project));
        const before = (await organizationWakes()).length;
        expect(await fireWake(organizationId)).toBe(true);
        expect(await fireWake(organizationId)).toBe(true);
        expect((await organizationWakes()).slice(before)).toEqual([project, project]);
        expect(await fireWake(organizationId)).toBe(false);
      });

      it("wakes only its own organization's projects, and leaves a workspace's wake fault and wake action to its own projects' wakes, whatever other wake runs first", async () => {
        const mine = setup();
        const other = setup();
        for (const { push, budget, project } of [mine, other]) {
          await push({ emails: 1 });
          await budget.registerWaiting(project);
        }
        const before = (await mine.wakes()).length;
        let ran = 0;
        mine.failWakes(mine.workspaceId, 1);
        mine.duringNextWake(mine.workspaceId, async () => {
          ran += 1;
        });
        // A platform alarm can run another organization's wake at any time on a target whose
        // wake is shared, as the Durable Objects of one test isolate share it.
        expect(await other.fireWake(other.organizationId)).toBe(true);
        expect(await other.organizationWakes()).toEqual([other.project]);
        expect(ran).toBe(0);

        expect(await mine.fireWake(mine.organizationId)).toBe(true);
        expect(await mine.organizationWakes()).toEqual([]);
        expect(await mine.fireWake(mine.organizationId)).toBe(true);
        expect(ran).toBe(1);
        expect(await mine.organizationWakes()).toEqual([mine.project]);
        // Unfiltered: neither organization's wake woke a project of the other. No stray platform
        // alarm adds a wake here: the budget's alarms are set from its 2031 clock (NOV_10), and a
        // failed wake is caught inside the alarm, so the platform never retries one.
        expect((await mine.wakes()).slice(before)).toEqual([other.project, mine.project]);
      });

      it("has nothing to wake when no project waits", async () => {
        const { organizationId, push, fireWake } = setup();
        await push({ emails: 1 });
        expect(await fireWake(organizationId)).toBe(false);
      });
    });

    describe("purging a workspace (ADR 0064, ADR 0068)", () => {
      it("refuses its leases, keeps its units counted and the organization's credits, and repeats as a no-op", async () => {
        const h = setup();
        const { budget, workspaceId, project, neighbour, push, lease, credit, clock } = h;
        await push({ emails: 30 });
        await credit("crg_before", 5);
        const grant = await lease("before");
        await budget.registerWaiting(project);

        await budget.purge(workspaceId);
        await budget.purge(workspaceId);

        expect(await budget.requestLease(project, "before")).toEqual({ outcome: "purged" });
        expect(await budget.requestLease(project, "after")).toEqual({ outcome: "purged" });
        expect(await credit("crg_after", 3)).toEqual({ applied: true });
        clock.set(grant.expiresAt);
        expect(await budget.reportLease(project, grant.grantId, 0)).toEqual({
          outcome: "recorded",
        });
        // Its lease was closed as consumed: what it took stays counted for the period. The
        // organization's credits stay, for its other workspaces (ADR 0068).
        expect(await h.balance()).toEqual({
          allowance: { ...allowance({ emails: 30 }), left: 30 - grant.amount },
          credits: { left: 8 },
        });
        await budget.registerWaiting(project);
        expect(await h.fireWake(h.organizationId)).toBe(false);
        expect((await lease("k", neighbour)).source).toEqual({ kind: "allowance" });
        await h.drain(neighbour);
        expect((await h.balance()).credits).toEqual({ left: 0 });
      });

      it("stops a wake that a purge interrupts", async () => {
        const h = setup();
        const { budget, workspaceId, project, sibling, push } = h;
        await push({ emails: 1 });
        await budget.registerWaiting(project);
        await budget.registerWaiting(sibling);
        const before = (await h.organizationWakes()).length;
        h.duringNextWake(workspaceId, () => budget.purge(workspaceId));
        expect(await h.fireWake(h.organizationId)).toBe(true);
        expect((await h.organizationWakes()).length).toBe(before + 1);
        expect(await h.scheduledWake(h.organizationId)).toBeNull();
      });

      it("still throws on an invalid push or count", async () => {
        const { budget, workspaceId, organizationId, project } = setup();
        await budget.purge(workspaceId);
        await expect(
          budget.pushCreditGrant(organizationId, {
            creditGrantId: "crg_1",
            amount: -1,
            expiresAt: 1,
          }),
        ).rejects.toThrow();
        await expect(budget.reportLease(project, "lea_x", -1)).rejects.toThrow();
      });

      it("purges a workspace whose budget was never used", async () => {
        const { budget, workspaceId, project } = setup();
        await budget.purge(workspaceId);
        expect(await budget.requestLease(project, "k")).toEqual({ outcome: "purged" });
      });
    });
  });
}
