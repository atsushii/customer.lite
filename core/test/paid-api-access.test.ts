// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import {
  checkApiAccess,
  checkOrganizationApiAccess,
  hasPaidAllowanceAt,
  unrestrictedApiAccess,
  paidSubscriptionEntitlement,
  type AllowanceInvoice,
  type ApiAccessEntitlement,
  type OrganizationAllowanceSources,
  type SubscriptionAllowanceFacts,
} from "../src/index";

// ADR 0076: on the managed service a project API key or an OAuth grant reaches a workspace only
// while its organization is in a paid period: the paid allowance of ADR 0068 is in effect, with the
// lending of a renewal awaiting payment, and never the operator's allowance or credits. The same
// paid period lets an organization buy credit packs (amendment of 2026-12-06).

const DAY = 86_400_000;
const at = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h);
const monthly = { emailsPerMonth: 20_000, interval: "month" as const };
const jan = { start: at(2027, 1, 20, 9), end: at(2027, 2, 20, 9) };
const feb = { start: jan.end, end: at(2027, 3, 20, 9) };

function invoice(change: Partial<AllowanceInvoice> & { id: string }): AllowanceInvoice {
  const { id, ...rest } = change;
  return {
    invoiceId: id,
    paidAt: rest.subscriptionLine?.start ?? 0,
    failedAt: null,
    reversedAt: null,
    lendingWindowEnd: null,
    haltedAt: null,
    plan: monthly,
    subscriptionLine: null,
    upgrade: null,
    ...rest,
  };
}

const facts = (
  invoices: AllowanceInvoice[],
  endedAt: number | null = null,
): SubscriptionAllowanceFacts => ({ billingCycleAnchor: jan.start, endedAt, invoices });

const paidJan = invoice({ id: "in_1", subscriptionLine: jan });

describe("hasPaidAllowanceAt", () => {
  it("holds in a period whose creation or renewal invoice is paid", () => {
    expect(hasPaidAllowanceAt(facts([paidJan]), jan.start)).toBe(true);
    expect(hasPaidAllowanceAt(facts([paidJan]), jan.end - 1)).toBe(true);
  });

  it("does not hold while the first invoice awaits payment, or after it failed", () => {
    const pending = invoice({ id: "in_1", subscriptionLine: jan, paidAt: null });
    expect(hasPaidAllowanceAt(facts([pending]), jan.start + DAY)).toBe(false);
    const failed = { ...pending, failedAt: jan.start + DAY };
    expect(hasPaidAllowanceAt(facts([failed]), jan.start + 2 * DAY)).toBe(false);
    // Paid later, it holds from its payment.
    const paidLate = { ...pending, paidAt: jan.start + 3 * DAY };
    expect(hasPaidAllowanceAt(facts([paidLate]), jan.start + 2 * DAY)).toBe(false);
    expect(hasPaidAllowanceAt(facts([paidLate]), jan.start + 3 * DAY)).toBe(true);
  });

  it("holds until the end of a period cancelled to end at renewal, and not from then", () => {
    const ended = facts([paidJan], jan.end);
    expect(hasPaidAllowanceAt(ended, jan.end - 1)).toBe(true);
    expect(hasPaidAllowanceAt(ended, jan.end)).toBe(false);
    // Read before the end is recorded: no invoice covers the next period, so none holds either.
    expect(hasPaidAllowanceAt(facts([paidJan]), jan.end)).toBe(false);
  });

  it("does not hold once the subscription ended at once", () => {
    const endedAt = jan.start + 5 * DAY;
    expect(hasPaidAllowanceAt(facts([paidJan], endedAt), endedAt - 1)).toBe(true);
    expect(hasPaidAllowanceAt(facts([paidJan], endedAt), endedAt)).toBe(false);
  });

  it("does not hold from a refund or dispute of the period's invoice", () => {
    const reversedAt = jan.start + 4 * DAY;
    const refunded = facts([{ ...paidJan, reversedAt }]);
    expect(hasPaidAllowanceAt(refunded, reversedAt - 1)).toBe(true);
    expect(hasPaidAllowanceAt(refunded, reversedAt)).toBe(false);
  });

  describe("a renewal awaiting payment after a paid period", () => {
    const lendingWindowEnd = feb.start + 10 * DAY;
    const renewal = invoice({ id: "in_2", subscriptionLine: feb, paidAt: null, lendingWindowEnd });

    it("holds while it lends, within its lending window", () => {
      expect(hasPaidAllowanceAt(facts([paidJan, renewal]), feb.start)).toBe(true);
      expect(hasPaidAllowanceAt(facts([paidJan, renewal]), lendingWindowEnd - 1)).toBe(true);
      expect(hasPaidAllowanceAt(facts([paidJan, renewal]), lendingWindowEnd)).toBe(false);
    });

    it("stops when it is marked uncollectible, or the subscription is read as halted", () => {
      const failedAt = feb.start + 2 * DAY;
      expect(hasPaidAllowanceAt(facts([paidJan, { ...renewal, failedAt }]), failedAt)).toBe(false);
      const haltedAt = feb.start + 3 * DAY;
      expect(hasPaidAllowanceAt(facts([paidJan, { ...renewal, haltedAt }]), haltedAt)).toBe(false);
    });

    it("does not lend after a period that was refunded", () => {
      const refundedJan = { ...paidJan, reversedAt: jan.start + DAY };
      expect(hasPaidAllowanceAt(facts([refundedJan, renewal]), feb.start + DAY)).toBe(false);
    });
  });
});

describe("paidSubscriptionEntitlement", () => {
  const sourcesByOrganization = new Map<string, OrganizationAllowanceSources>([
    ["org_paid", { operatorAllowance: null, subscription: facts([paidJan]) }],
    ["org_unpaid", { operatorAllowance: null, subscription: null }],
    // An operator's allowance, which may come with credits, grants no OAuth.
    ["org_operator", { operatorAllowance: 5_000, subscription: null }],
    [
      "org_pending",
      {
        operatorAllowance: null,
        subscription: facts([invoice({ id: "in_p", subscriptionLine: jan, paidAt: null })]),
      },
    ],
    [
      "org_refunded",
      {
        operatorAllowance: null,
        subscription: facts([{ ...paidJan, reversedAt: jan.start + 2 * DAY }]),
      },
    ],
    ["org_ended", { operatorAllowance: null, subscription: facts([paidJan], jan.start + DAY) }],
    [
      "org_renewing",
      {
        operatorAllowance: null,
        subscription: facts([
          paidJan,
          invoice({
            id: "in_r",
            subscriptionLine: feb,
            paidAt: null,
            lendingWindowEnd: feb.start + 10 * DAY,
          }),
        ]),
      },
    ],
  ]);
  const organizationOfWorkspace = new Map([
    ["wsp_paid", "org_paid"],
    ["wsp_unpaid", "org_unpaid"],
    ["wsp_operator", "org_operator"],
    ["wsp_pending", "org_pending"],
  ]);
  const entitlement = paidSubscriptionEntitlement({
    organizationOf: async (workspaceId) => organizationOfWorkspace.get(workspaceId) ?? null,
    allowanceSourcesOf: async (organizationId) => sourcesByOrganization.get(organizationId) ?? null,
  });
  const now = jan.start + DAY;

  it("entitles a workspace of an organization in a paid period", async () => {
    expect(await entitlement.check("wsp_paid", now)).toEqual({ outcome: "entitled" });
  });

  it.each([
    ["no subscription", "wsp_unpaid", "org_unpaid"],
    ["only the operator's allowance", "wsp_operator", "org_operator"],
    ["its first payment pending", "wsp_pending", "org_pending"],
  ])("requires a subscription of an organization with %s", async (_, workspaceId, org) => {
    expect(await entitlement.check(workspaceId, now)).toEqual({
      outcome: "subscription_required",
      organizationId: org,
    });
  });

  it("requires one of a workspace with no organization, naming none", async () => {
    expect(await entitlement.check("wsp_unknown", now)).toEqual({
      outcome: "subscription_required",
      organizationId: null,
    });
  });

  it("decides by the time it is given: not once the paid period is over", async () => {
    expect(await entitlement.check("wsp_paid", jan.end)).toMatchObject({
      outcome: "subscription_required",
    });
  });

  describe("of an organization, for credits.checkout", () => {
    const later = jan.start + 3 * DAY;

    it("entitles an organization in a paid period", async () => {
      expect(await entitlement.checkOrganization("org_paid", later)).toEqual({
        outcome: "entitled",
      });
    });

    it("entitles one whose renewal awaits payment within its lending window, and not after it", async () => {
      expect(await entitlement.checkOrganization("org_renewing", feb.start + DAY)).toEqual({
        outcome: "entitled",
      });
      expect(await entitlement.checkOrganization("org_renewing", feb.start + 10 * DAY)).toEqual({
        outcome: "subscription_required",
      });
    });

    it.each([
      ["no subscription", "org_unpaid"],
      ["only the operator's allowance", "org_operator"],
      ["its first payment pending", "org_pending"],
      ["its period's invoice refunded or disputed", "org_refunded"],
      ["its subscription ended", "org_ended"],
      ["no record at all", "org_unknown"],
    ])("requires a subscription of an organization with %s", async (_, organizationId) => {
      expect(await entitlement.checkOrganization(organizationId, later)).toEqual({
        outcome: "subscription_required",
      });
    });
  });
});

describe("checkApiAccess", () => {
  it("answers the entitlement's check", async () => {
    expect(await checkApiAccess(unrestrictedApiAccess, "wsp_any", 0)).toEqual({
      outcome: "entitled",
    });
  });

  it("refuses as unavailable when the check throws: it fails closed", async () => {
    const broken: ApiAccessEntitlement = {
      checkOrganization: async () => {
        throw new Error("no organization is checked here");
      },
      check: async () => {
        throw new Error("the control plane is unreachable");
      },
    };
    expect(await checkApiAccess(broken, "wsp_any", 0)).toEqual({ outcome: "unavailable" });
  });
});

describe("checkOrganizationApiAccess", () => {
  it("answers the entitlement's check of the organization", async () => {
    expect(await checkOrganizationApiAccess(unrestrictedApiAccess, "org_any", 0)).toEqual({
      outcome: "entitled",
    });
  });

  it("refuses as unavailable when the check throws, and logs the organization: it fails closed", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: ApiAccessEntitlement = {
      check: async () => {
        throw new Error("no workspace is checked here");
      },
      checkOrganization: async () => {
        throw new Error("the control plane is unreachable");
      },
    };
    expect(await checkOrganizationApiAccess(broken, "org_any", 0)).toEqual({
      outcome: "unavailable",
    });
    expect(JSON.stringify(logged.mock.calls)).toContain("org_any");
    logged.mockRestore();
  });
});
