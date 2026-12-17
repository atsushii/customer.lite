// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actions,
  API_SCOPES,
  invokeApiAction,
  noOrganizationBilling,
  unrestrictedApiAccess,
  type ActionDeps,
  type ApiAccessEntitlement,
  type ApiAction,
  type ApiCaller,
  type NewCreditGrant,
  type CreditGrant,
  type CreditGrantStore,
  type CreditPackOrder,
  type CreditPurchase,
  type CreditSales,
  type CreditCheckoutStore,
  type ControlPlaneAlert,
  type RecordedCheckout,
  type EndpointAction,
  type PaymentProcessor,
  type PaymentReversal,
  type PaymentWebhook,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// Buying credit packs (ADR 0063) through the payments extension point: only a signed-in admin of
// an organization starts a checkout, for the organization the session selects (ADR 0068,
// amendment of 2026-11-29); the processor's webhook grants a verified purchase once per checkout,
// to the organization its checkout was started for. Without a processor, the default, nothing is
// sold.

const checkout = actions.find((a) => a.name === "credits.checkout") as ApiAction;
const webhook = actions.find((a) => a.name === "paymentEvents.receive") as EndpointAction;

const DAY_MS = 86_400_000;
const PAID_AT = 1_700_000_000_000;

const session = (organization = "org_a"): ApiCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
  selectedOrganizationId: organization,
});
/** Ann's session selecting her workspace `wsp_a` of `org_a`, which she is an admin of. */
const workspaceSession: ApiCaller = {
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: "wsp_a",
  selectedProjectId: undefined,
};
const scope = scopeForTest("wsp_a", "prj_a");
const projectKey: ApiCaller = {
  principal: "project_key",
  credential: "api_key",
  keyId: "key_a",
  scope,
  apiScopes: API_SCOPES,
};
const oauthGrant: ApiCaller = {
  principal: "user",
  credential: "oauth_grant",
  grantId: "grt_a",
  userId: "usr_ann",
  scope,
  apiScopes: API_SCOPES,
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
};

/**
 * A processor that records each order and answers with `checkoutOutcome`, reads each webhook as
 * `read` says, and reads each payment back as `reversal` says, recording which.
 */
function fakeProcessor(read: PaymentWebhook = { kind: "ignored" }) {
  const orders: CreditPackOrder[] = [];
  const webhooks: unknown[] = [];
  const expired: string[] = [];
  const readBack: string[] = [];
  const processor: PaymentProcessor & {
    checkoutFails: boolean;
    reversal: PaymentReversal | null | "throws";
  } = {
    name: "fake",
    checkoutFails: false,
    reversal: { paid: 2_000, refunded: 0, dispute: "none" },
    async createCheckout(order) {
      orders.push(order);
      return processor.checkoutFails
        ? { status: "failed" }
        : {
            status: "created",
            url: "https://pay.example.test/c/1",
            checkoutId: "chk_1",
            expiresAt: 1_000 + 3_600_000,
          };
    },
    async expireCheckout(checkoutId) {
      expired.push(checkoutId);
      return { status: "ended" };
    },
    async readWebhook(request) {
      webhooks.push(request);
      return read;
    },
    async paymentReversal(paymentReference) {
      readBack.push(paymentReference);
      if (processor.reversal === "throws") throw new Error("the processor timed out");
      return processor.reversal;
    },
  };
  return { processor, orders, webhooks, expired, readBack };
}

/**
 * A grant store that records each grant and answers with `answer`. It holds no grant to void: a
 * refund or dispute finds none.
 */
function grantStore(answer: Awaited<ReturnType<CreditGrantStore["grant"]>> = "granted") {
  const grants: NewCreditGrant[] = [];
  const store: CreditGrantStore = {
    grant: async (g) => {
      grants.push(g);
      return answer;
    },
    purchaseGrantOf: async () => null,
    raiseVoidedUnits: async () => {
      throw new Error("no grant to void");
    },
  };
  return { store, grants };
}

/** The checkout `chk_1` as `credits.checkout` recorded it: two packs of 10,000 credits for `org_a`. */
const recordedCheckout: RecordedCheckout = {
  processor: "fake",
  checkoutId: "chk_1",
  organizationId: "org_a",
  packs: 2,
  credits: 20_000,
  expiresAt: PAID_AT + 3_600_000,
};

/**
 * A control plane's recorded checkouts, holding `initial` at first: it fails to record when
 * `answer` is "throws", and reads the organization as having an open workspace unless
 * `openWorkspace` is false; that read throws when it is "throws".
 */
function checkoutStore(
  answer: "recorded" | "organization_unavailable" | "throws" = "recorded",
  openWorkspace: boolean | "throws" = true,
  initial: RecordedCheckout[] = [],
) {
  const recorded: RecordedCheckout[] = [...initial];
  const store: CreditCheckoutStore = {
    organizationHasOpenWorkspace: async () => {
      if (openWorkspace === "throws") throw new Error("D1 unavailable");
      return openWorkspace;
    },
    record: async (c) => {
      if (answer === "throws") throw new Error("D1 unavailable");
      if (answer === "recorded") recorded.push(c);
      return answer;
    },
    find: async (processor, checkoutId) =>
      recorded.find((c) => c.processor === processor && c.checkoutId === checkoutId) ?? null,
    openOfOrganizationsWithNoOpenWorkspace: async () => [],
    markEnded: async () => {},
    removeExpired: async () => {},
  };
  return { store, recorded };
}

/** Each alert raised, by the sales `sales` makes. */
let alerts: ControlPlaneAlert[] = [];

function sales(
  processor: PaymentProcessor,
  packCredits: number | null = 10_000,
  checkouts: CreditCheckoutStore = checkoutStore("recorded", true, [recordedCheckout]).store,
): CreditSales {
  return {
    processor,
    packCredits,
    returnOrigin: "https://app.example.test",
    checkouts,
    alerts: { raise: async (alert) => void alerts.push(alert) },
  };
}

/**
 * Ann an admin of `org_a` if `annIsOrganizationAdmin`, and always an admin of its workspace
 * `wsp_a`, with the given sales and grants, and IDs ending in `suffix`.
 */
function deps(
  annIsOrganizationAdmin: boolean,
  creditSales: CreditSales | null,
  creditGrants: CreditGrantStore | null,
  suffix = "new",
): ActionDeps {
  return {
    controlStore: {
      isOrganizationAdmin: async (organizationId: string, userId: string) =>
        annIsOrganizationAdmin && organizationId === "org_a" && userId === "usr_ann",
      findMembershipRole: async (workspaceId: string, userId: string) =>
        workspaceId === "wsp_a" && userId === "usr_ann" ? "admin" : null,
    },
    clock: { now: () => 1_000 },
    ids: { next: (prefix: string) => `${prefix}_${suffix}` },
    creditSales,
    creditGrants,
    organizationBilling: noOrganizationBilling,
    apiAccess: unrestrictedApiAccess,
  } as unknown as ActionDeps;
}

/**
 * The managed service's entitlement (ADR 0076), with only the organizations in `paid` in a paid
 * period, recording each organization it is asked about and when; it throws when `paid` is null.
 */
function paidOrganizations(paid: ReadonlySet<string> | null) {
  const asked: Array<[string, number]> = [];
  const apiAccess: ApiAccessEntitlement = {
    check: async () => {
      throw new Error("credits.checkout reaches no workspace");
    },
    checkOrganization: async (organizationId, now) => {
      asked.push([organizationId, now]);
      if (paid === null) throw new Error("the control plane is unreachable");
      return paid.has(organizationId)
        ? { outcome: "entitled" }
        : { outcome: "subscription_required" };
    },
  };
  return { apiAccess, asked };
}

const request = { headers: { "x-signature": "sig" }, body: '{"id":"evt_1"}' };
const purchase: CreditPurchase = {
  checkoutId: "chk_1",
  paymentReference: "pay_1",
  packs: 2,
  paidAt: PAID_AT,
};

afterEach(() => {
  vi.restoreAllMocks();
  alerts = [];
});

describe("credits.checkout", () => {
  it("is the organization's action, selected by its header, for its admins' sessions only", () => {
    expect(checkout).toMatchObject({
      target: "organization",
      principal: "user",
      role: null,
      method: "POST",
      path: "/api/organization/credits/checkout",
    });
  });

  it("starts a checkout for the selected organization, selling the packs' credits", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, { packs: 2 })).resolves.toEqual({
      url: "https://pay.example.test/c/1",
      packs: 2,
      credits: 20_000,
    });
    expect(orders).toEqual([
      {
        organizationId: "org_a",
        packs: 2,
        credits: 20_000,
        successUrl: "https://app.example.test/billing?organization=org_a&credits=purchased",
        cancelUrl: "https://app.example.test/billing?organization=org_a&credits=canceled",
      },
    ]);
  });

  it("records the checkout with its organization, packs, credits, and expiry, so a close can expire it and its payment grants what was sold", async () => {
    const { processor } = fakeProcessor();
    const checkouts = checkoutStore();
    const d = deps(true, sales(processor, 10_000, checkouts.store), grantStore().store);
    await invokeApiAction(checkout, session(), d, { packs: 2 });
    expect(checkouts.recorded).toEqual([
      {
        processor: "fake",
        checkoutId: "chk_1",
        organizationId: "org_a",
        packs: 2,
        credits: 20_000,
        expiresAt: 3_601_000,
      },
    ]);
  });

  it("expires a checkout it could not record, and answers payment_processor_failed, so none is sold untracked", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor, expired } = fakeProcessor();
    const d = deps(
      true,
      sales(processor, 10_000, checkoutStore("throws").store),
      grantStore().store,
    );
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "payment_processor_failed",
    });
    expect(expired).toEqual(["chk_1"]);
    expect(JSON.stringify(logged.mock.calls)).toContain("chk_1");
  });

  it("answers conflict for an organization with no open workspace before it asks the processor for a checkout", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(
      true,
      sales(processor, 10_000, checkoutStore("recorded", false).store),
      grantStore().store,
    );
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "conflict",
      message: "the organization has no open workspace, so it buys no credits; nothing was charged",
    });
    expect(orders).toEqual([]);
  });

  it("expires a checkout whose organization's last open workspace closed before it was recorded, and answers conflict, selling nothing", async () => {
    const { processor, expired } = fakeProcessor();
    const d = deps(
      true,
      sales(processor, 10_000, checkoutStore("organization_unavailable").store),
      grantStore().store,
    );
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "conflict",
      message: "the organization has no open workspace, so it buys no credits; nothing was charged",
    });
    expect(expired).toEqual(["chk_1"]);
  });

  it("logs an unrecorded checkout it could not expire either, and still sells nothing", async () => {
    for (const expiry of [
      async () => ({ status: "failed" }) as const,
      async () => {
        throw new Error("Stripe sk_test_secretvalue unreachable");
      },
    ]) {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { processor } = fakeProcessor();
      processor.expireCheckout = expiry;
      const d = deps(
        true,
        sales(processor, 10_000, checkoutStore("throws").store),
        grantStore().store,
      );
      await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
        code: "payment_processor_failed",
      });
      const lines = JSON.stringify(logged.mock.calls);
      expect(lines).toContain("unrecorded checkout chk_1 was not expired");
      expect(lines).not.toContain("sk_test_secretvalue");
      logged.mockRestore();
    }
  });

  it("sells one pack when no number is given", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, {})).resolves.toMatchObject({
      packs: 1,
      credits: 10_000,
    });
    expect(orders).toHaveLength(1);
  });

  describe("on an installation that requires a paid period, as the managed service does", () => {
    it("declares subscription_required", () => {
      expect(checkout.errors).toContain("subscription_required");
    });

    it("starts a checkout for an organization in a paid period, asked at the clock's time", async () => {
      const { processor, orders } = fakeProcessor();
      const { apiAccess, asked } = paidOrganizations(new Set(["org_a"]));
      const d = { ...deps(true, sales(processor), grantStore().store), apiAccess };
      await expect(invokeApiAction(checkout, session(), d, { packs: 1 })).resolves.toMatchObject({
        packs: 1,
      });
      expect(asked).toEqual([["org_a", 1_000]]);
      expect(orders).toHaveLength(1);
    });

    it("refuses an organization in no paid period with subscription_required, before the processor and before any checkout is recorded", async () => {
      const { processor, orders } = fakeProcessor();
      const checkouts = checkoutStore();
      const { apiAccess } = paidOrganizations(new Set());
      const d = {
        ...deps(true, sales(processor, 10_000, checkouts.store), grantStore().store),
        apiAccess,
      };
      await expect(invokeApiAction(checkout, session(), d, { packs: 1 })).rejects.toMatchObject({
        code: "subscription_required",
        message:
          "credits only top up a plan, and this organization has no paid subscription in force: subscribe under Billing in the dashboard first; nothing was charged",
      });
      expect(orders).toEqual([]);
      expect(checkouts.recorded).toEqual([]);
    });

    it("refuses, as an internal error, while the paid period cannot be read: it fails closed", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { processor, orders } = fakeProcessor();
      const checkouts = checkoutStore();
      const { apiAccess } = paidOrganizations(null);
      const d = {
        ...deps(true, sales(processor, 10_000, checkouts.store), grantStore().store),
        apiAccess,
      };
      const refusal = await invokeApiAction(checkout, session(), d, {}).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(Error);
      expect(refusal).not.toHaveProperty("code");
      expect(orders).toEqual([]);
      expect(checkouts.recorded).toEqual([]);
      expect(JSON.stringify(logged.mock.calls)).toContain("org_a");
    });

    it("refuses, as an internal error, while whether a workspace is open cannot be read: it fails closed", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { processor, orders } = fakeProcessor();
      const checkouts = checkoutStore("recorded", "throws");
      const d = deps(true, sales(processor, 10_000, checkouts.store), grantStore().store);
      const refusal = await invokeApiAction(checkout, session(), d, {}).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(Error);
      expect(refusal).not.toHaveProperty("code");
      expect(orders).toEqual([]);
      expect(checkouts.recorded).toEqual([]);
      expect(JSON.stringify(logged.mock.calls)).toContain("org_a");
    });

    it("answers not_found to one who is not the organization's admin without asking about its paid period", async () => {
      const { processor } = fakeProcessor();
      const { apiAccess, asked } = paidOrganizations(new Set());
      const d = { ...deps(false, sales(processor), grantStore().store), apiAccess };
      await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
        code: "not_found",
      });
      expect(asked).toEqual([]);
    });

    it("answers payments_unavailable where no credits are sold, before asking about the paid period", async () => {
      const { apiAccess, asked } = paidOrganizations(new Set());
      const d = { ...deps(true, null, grantStore().store), apiAccess };
      await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
        code: "payments_unavailable",
      });
      expect(asked).toEqual([]);
    });

    it("answers subscription_required before conflict for an unpaid organization with no open workspace", async () => {
      const { processor } = fakeProcessor();
      const { apiAccess } = paidOrganizations(new Set());
      const d = {
        ...deps(
          true,
          sales(processor, 10_000, checkoutStore("recorded", false).store),
          grantStore().store,
        ),
        apiAccess,
      };
      await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
        code: "subscription_required",
      });
    });
  });

  it("answers payments_unavailable where the installation has no processor, the default", async () => {
    const d = deps(true, null, grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "payments_unavailable",
    });
  });

  it("sells nothing while credits cannot be granted, so no one pays for credits never granted", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor), null);
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "payments_unavailable",
    });
    expect(orders).toEqual([]);
  });

  it("sells nothing where the installation's processor sells no packs, without asking it", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor, null), grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "payments_unavailable",
      message: "this installation sells no credits",
    });
    expect(orders).toEqual([]);
  });

  it("answers payments_unavailable while the pack's size is not a whole number of credits", async () => {
    for (const size of [0, -1, 1.5, Number.NaN]) {
      const { processor, orders } = fakeProcessor();
      const d = deps(true, sales(processor, size), grantStore().store);
      await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
        code: "payments_unavailable",
      });
      expect(orders).toEqual([]);
    }
  });

  it("answers payment_processor_failed when the processor throws instead of failing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor();
    processor.createCheckout = async () => {
      throw new Error("bug");
    };
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "payment_processor_failed",
    });
  });

  it("answers payment_processor_failed when the processor starts no checkout", async () => {
    const { processor } = fakeProcessor();
    processor.checkoutFails = true;
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "payment_processor_failed",
    });
  });

  it.each([
    ["a project key", projectKey],
    ["an MCP grant of an admin", oauthGrant],
  ])("refuses %s with forbidden, before the processor", async (_label, caller) => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, caller, d, {})).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(orders).toEqual([]);
  });

  it("answers not_found to an admin of the organization's workspace who is not its admin, before the processor", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(false, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, {})).rejects.toMatchObject({
      code: "not_found",
    });
    expect(orders).toEqual([]);
  });

  it("answers not_found for an organization the caller is not an admin of, before the processor", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, session("org_b"), d, {})).rejects.toMatchObject({
      code: "not_found",
    });
    expect(orders).toEqual([]);
  });

  it("buys nothing for a session that selects only a workspace, before the processor", async () => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, workspaceSession, d, {})).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(orders).toEqual([]);
  });

  it.each([
    ["no packs", { packs: 0 }],
    ["too many packs", { packs: 11 }],
    ["part of a pack", { packs: 1.5 }],
    ["a string", { packs: "1" }],
    ["a workspace in the body", { workspaceId: "wsp_b" }],
    ["an organization in the body", { organizationId: "org_b" }],
    ["credits in the body", { credits: 1_000_000 }],
  ])("refuses %s with validation_error, before the processor", async (_label, input) => {
    const { processor, orders } = fakeProcessor();
    const d = deps(true, sales(processor), grantStore().store);
    await expect(invokeApiAction(checkout, session(), d, input)).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(orders).toEqual([]);
  });
});

describe("paymentEvents.receive", () => {
  const receive = (d: ActionDeps, processor = "fake") =>
    webhook.handler({ deps: d, params: { processor } }, request);

  it("is an endpoint verified by the processor's signature, not an API action or MCP tool", () => {
    expect(webhook).toMatchObject({
      kind: "endpoint",
      auth: "payment_signature",
      method: "POST",
      path: "/payment-events/:processor",
    });
  });

  it("answers not_found where the installation has no processor, the default", async () => {
    await expect(receive(deps(true, null, grantStore().store))).resolves.toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
  });

  it("answers not_found for another processor's name, without reading the request", async () => {
    const { processor, webhooks } = fakeProcessor();
    const d = deps(true, sales(processor), grantStore().store);
    await expect(receive(d, "other")).resolves.toMatchObject({ status: 404 });
    expect(webhooks).toEqual([]);
  });

  it("refuses a request the processor does not verify with unauthorized, granting nothing", async () => {
    const { processor } = fakeProcessor({ kind: "refused" });
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor), store))).resolves.toMatchObject({
      status: 401,
      body: { error: { code: "unauthorized", message: "invalid signature" } },
    });
    expect(grants).toEqual([]);
  });

  it("acknowledges a verified event that is no completed purchase, granting nothing", async () => {
    const { processor, webhooks } = fakeProcessor({ kind: "ignored" });
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "ignored" },
    });
    expect(webhooks).toEqual([request]);
    expect(grants).toEqual([]);
  });

  it("grants the recorded checkout's credits to its organization, keyed by the checkout, 180 days from the payment", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "granted" },
    });
    expect(grants).toEqual([
      {
        organizationId: "org_a",
        amount: 20_000,
        grantedAt: PAID_AT,
        expiresAt: PAID_AT + 180 * DAY_MS,
        source: "purchase",
        paymentReference: "pay_1",
        idempotencyKey: "purchase:fake:chk_1",
      },
    ]);
  });

  it("grants a purchase paid late, of a checkout started before packs stopped being sold", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor, null), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "granted" },
    });
    expect(grants).toMatchObject([{ organizationId: "org_a", amount: 20_000 }]);
  });

  it("asks for the same grant, by key and expiry, when the purchase is sent again later", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const first = grantStore("granted");
    const again = grantStore("duplicate");
    await receive(deps(true, sales(processor), first.store, "first"));
    // Another delivery, with other IDs made for it: the store finds the first grant by its key.
    await expect(receive(deps(true, sales(processor), again.store, "later"))).resolves.toEqual({
      status: 200,
      body: { outcome: "duplicate" },
    });
    // The store derives the grant's ID from its organization and key, so the same grant asked for
    // again is the same grant, even after a restore of the control plane lost it.
    expect(again.grants[0]).toEqual(first.grants[0]);
  });

  it("answers payments_unavailable (503) while credits cannot be granted, so the processor sends it again", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    await expect(receive(deps(true, sales(processor), null))).resolves.toMatchObject({
      status: 503,
      body: { error: { code: "payments_unavailable" } },
    });
  });

  it("answers payments_unavailable (503) where no recorded checkouts can be read, as while the credit sales cannot be built, so the processor sends it again", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const billing = {
      available: true,
      processor: { ...processor, name: "fake" },
    } as unknown as ActionDeps["organizationBilling"];
    const { store, grants } = grantStore();
    const d = { ...deps(true, null, store), organizationBilling: billing };
    await expect(receive(d)).resolves.toMatchObject({
      status: 503,
      body: { error: { code: "payments_unavailable" } },
    });
    expect(grants).toEqual([]);
  });

  it("acknowledges an unattributed payment, raising no alert, where the installation records no credit checkouts", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({ kind: "unattributed", checkoutId: "chk_2" });
    const billing = { available: true, processor } as unknown as ActionDeps["organizationBilling"];
    const d = { ...deps(true, null, grantStore().store), organizationBilling: billing };
    await expect(receive(d)).resolves.toEqual({ status: 200, body: { outcome: "unattributed" } });
    expect(alerts).toEqual([]);
  });

  it("grants nothing for a verified purchase of a checkout this installation never recorded, such as a forged event, acknowledges it, logs it by ID, and alerts the operator", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({
      kind: "credits_purchased",
      purchase: { ...purchase, checkoutId: "chk_forged" },
    });
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "unattributed" },
    });
    expect(grants).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      "checkout chk_forged (payment pay_1) was paid but is no checkout this installation recorded; nothing was granted",
    );
    expect(alerts).toMatchObject([
      { incident: { condition: "credit_purchase_unattributed", organizationId: null } },
    ]);
  });

  it("grants only the recorded credits, to the recorded organization, never more than was sold", async () => {
    // What the processor's event says of credits or an organization never reaches the grant: the
    // purchase carries neither, and the recorded checkout decides both.
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const small = { ...recordedCheckout, organizationId: "org_b", packs: 2, credits: 2 };
    const { store, grants } = grantStore();
    const checkouts = checkoutStore("recorded", true, [small]).store;
    await receive(deps(true, sales(processor, 10_000, checkouts), store));
    expect(grants).toMatchObject([{ organizationId: "org_b", amount: 2 }]);
  });

  it.each([
    ["more packs than it sold", { packs: 3 }, {}],
    ["fewer packs than it sold", { packs: 1 }, {}],
    ["a checkout recorded without its credits, before they were recorded", {}, { credits: 0 }],
  ])(
    "grants nothing for a payment of %s, acknowledges it, logs it by ID, and alerts the operator",
    async (_label, paid, recorded) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { processor } = fakeProcessor({
        kind: "credits_purchased",
        purchase: { ...purchase, ...paid },
      });
      const { store, grants } = grantStore();
      const checkouts = checkoutStore("recorded", true, [
        { ...recordedCheckout, ...recorded },
      ]).store;
      await expect(
        receive(deps(true, sales(processor, 10_000, checkouts), store)),
      ).resolves.toEqual({ status: 200, body: { outcome: "unattributed" } });
      expect(grants).toEqual([]);
      expect(logged).toHaveBeenCalledWith(
        "checkout chk_1 (payment pay_1) for organization org_a was paid for other packs than were recorded, or was recorded without credits; nothing was granted",
      );
      expect(alerts).toMatchObject([
        { incident: { condition: "credit_purchase_unattributed", organizationId: "org_a" } },
      ]);
    },
  );

  it("grants a recorded checkout that has since ended, as when its payment's event comes late", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const ended = { ...recordedCheckout, expiresAt: PAID_AT + 1 };
    const { store, grants } = grantStore();
    const checkouts = checkoutStore("recorded", true, [ended]).store;
    await receive(deps(true, sales(processor, 10_000, checkouts), store));
    expect(grants).toMatchObject([{ organizationId: "org_a", amount: 20_000 }]);
  });

  it("fails when the recorded checkouts cannot be read, so the surface answers 500 and the processor sends it again", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const checkouts = checkoutStore().store;
    checkouts.find = async () => {
      throw new Error("D1 unavailable");
    };
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor, 10_000, checkouts), store))).rejects.toThrow(
      "D1 unavailable",
    );
    expect(grants).toEqual([]);
  });

  it("acknowledges with 200 a purchase the store refuses as organization_unavailable, and logs its payment by ID with no refund issued (ADR 0066)", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const { store, grants } = grantStore("organization_unavailable");
    // Answered 200, so the processor does not send it again. No refund can be issued: the
    // processor port has no refund operation; the log names the payment for the operator.
    await expect(receive(deps(true, sales(processor), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "organization_unavailable" },
    });
    expect(grants).toMatchObject([{ organizationId: "org_a", paymentReference: "pay_1" }]);
    expect(logged).toHaveBeenCalledWith(
      "checkout chk_1 (payment pay_1) for organization org_a was not granted: organization_unavailable (no open workspace, or unknown); no refund issued (ADR 0066)",
    );
  });

  it("logs 'payment not given' when the processor gave no payment reference", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({
      kind: "credits_purchased",
      purchase: { ...purchase, paymentReference: null },
    });
    await receive(deps(true, sales(processor), grantStore("organization_unavailable").store));
    expect(logged).toHaveBeenCalledWith(
      expect.stringMatching(/^checkout chk_1 \(payment not given\) /),
    );
  });

  it("acknowledges and logs, by ID only, a purchase the store refuses as conflict", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const { store } = grantStore("conflict");
    await expect(receive(deps(true, sales(processor), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "conflict" },
    });
    expect(logged).toHaveBeenCalledWith(
      "checkout chk_1 (payment pay_1) for organization org_a was not granted: conflict",
    );
  });

  it("acknowledges a paid order of this service that names only a workspace, granting nothing, and logs it by ID to be settled by hand", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({
      kind: "legacy_workspace_order",
      checkoutId: "chk_3",
      workspaceId: "wsp_a",
    });
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "legacy_workspace_order" },
    });
    expect(grants).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      "checkout chk_3 of the fake processor is a paid credit order of this service for workspace wsp_a, from before credits were the organization's; nothing was granted, settle it by hand",
    );
  });

  it("acknowledges, logs by ID only, and alerts the operator to a payment the processor does not confirm as a credit order of this service", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({ kind: "unattributed", checkoutId: "chk_2" });
    const { store, grants } = grantStore();
    await expect(receive(deps(true, sales(processor), store))).resolves.toEqual({
      status: 200,
      body: { outcome: "unattributed" },
    });
    expect(grants).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      "checkout chk_2 is no paid credit order of this installation that the processor confirms; nothing was granted",
    );
    expect(alerts).toMatchObject([
      { incident: { condition: "credit_purchase_unattributed", organizationId: null } },
    ]);
  });

  it("still acknowledges a payment it cannot attribute when the alert fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { processor } = fakeProcessor({ kind: "unattributed", checkoutId: "chk_2" });
    const failing = {
      ...sales(processor),
      alerts: {
        raise: async () => {
          throw new Error("mail down");
        },
      },
    };
    await expect(receive(deps(true, failing, grantStore().store))).resolves.toEqual({
      status: 200,
      body: { outcome: "unattributed" },
    });
  });

  it.each([
    ["no packs", { packs: 0 }],
    ["negative packs", { packs: -1 }],
    ["part of a pack", { packs: 1.5 }],
    ["no payment time", { paidAt: 0 }],
    ["part of a millisecond", { paidAt: PAID_AT + 0.5 }],
    ["a time in seconds", { paidAt: PAID_AT / 1000 }],
    ["a time in microseconds", { paidAt: PAID_AT * 1000 }],
  ])(
    "grants nothing for a purchase read with %s, and fails so it is sent again",
    async (_label, change) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { processor } = fakeProcessor({
        kind: "credits_purchased",
        purchase: { ...purchase, ...change },
      });
      const { store, grants } = grantStore();
      await expect(receive(deps(true, sales(processor), store))).resolves.toMatchObject({
        status: 500,
        body: { error: { code: "internal_error" } },
      });
      expect(grants).toEqual([]);
      expect(logged).toHaveBeenCalledWith(
        "checkout chk_1 was read with packs or a time that cannot be granted",
      );
    },
  );

  it("fails when the grant store fails, so the surface answers 500 and the processor sends it again", async () => {
    const { processor } = fakeProcessor({ kind: "credits_purchased", purchase });
    const store: CreditGrantStore = {
      ...grantStore().store,
      grant: async () => {
        throw new Error("D1 unavailable");
      },
    };
    await expect(receive(deps(true, sales(processor), store))).rejects.toThrow("D1 unavailable");
  });
});

describe("paymentEvents.receive: a refund or dispute of a purchase (ADR 0063, amendment of 2026-12-09)", () => {
  const receive = (d: ActionDeps) =>
    webhook.handler({ deps: d, params: { processor: "fake" } }, request);

  /** `org_a`'s grant of two packs, paid as `pay_1` through the fake processor. */
  const paidGrant: CreditGrant = {
    id: "crg_a",
    organizationId: "org_a",
    amount: 20_000,
    grantedAt: PAID_AT,
    expiresAt: PAID_AT + 180 * DAY_MS,
    source: "purchase",
    paymentReference: "pay_1",
    idempotencyKey: "purchase:fake:chk_1",
    voided: 0,
  };

  /**
   * A grant store holding `held`, which finds a purchase's grant by its processor and payment and
   * voids as the control plane does: the voided units never go down. It grants as `answer` says.
   */
  function voidingStore(
    held: CreditGrant[],
    answer: Awaited<ReturnType<CreditGrantStore["grant"]>> = "duplicate",
  ) {
    const grants = held.map((g) => ({ ...g }));
    const voids: Array<[string, number]> = [];
    // How many of the next pushes to the budget fail.
    const pushes = { failing: 0 };
    const store: CreditGrantStore = {
      grant: async () => answer,
      purchaseGrantOf: async (processor, paymentReference) =>
        grants.find(
          (g) =>
            g.source === "purchase" &&
            g.idempotencyKey.startsWith(`purchase:${processor}:`) &&
            g.paymentReference === paymentReference,
        ) ?? null,
      raiseVoidedUnits: async (grant, voided) => {
        voids.push([grant.id, voided]);
        const recorded = grants.find((g) => g.id === grant.id)!;
        const before = recorded.voided;
        const grew = voided > recorded.voided;
        recorded.voided = Math.max(recorded.voided, voided);
        const capped = pushes.failing === 0;
        if (!capped) pushes.failing -= 1;
        // As a budget with nothing of the grant lent: what the void raised is withdrawn.
        const withdrawn = capped ? Math.max(0, voided - before) : 0;
        return { voided: recorded.voided, grew, capped, withdrawn };
      },
    };
    return { store, grants, voids, pushes };
  }

  const reversalOf = (pay = "pay_1"): PaymentWebhook => ({
    kind: "payment_reversal",
    paymentReference: pay,
  });

  function refunded(reversal: PaymentReversal, held: CreditGrant[] = [paidGrant]) {
    const fake = fakeProcessor(reversalOf());
    fake.processor.reversal = reversal;
    const store = voidingStore(held);
    return { ...fake, ...store, deps: deps(true, sales(fake.processor), store.store) };
  }

  it("voids every unused credit of a payment refunded in full, in the grant's organization, and alerts the operator", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 2_000, dispute: "none" });
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "voided" } });
    expect(f.readBack).toEqual(["pay_1"]);
    expect(f.grants[0]?.voided).toBe(20_000);
    expect(warned).toHaveBeenCalledWith(
      "credit grant crg_a of organization org_a: 20000 of its 20000 credits are voided after a refund or dispute of payment pay_1, 20000 of them unused when voided",
    );
    expect(alerts).toMatchObject([
      { incident: { condition: "credit_grant_voided", organizationId: "org_a" } },
    ]);
  });

  it.each([
    ["one pack of two", 1_000, 10_000],
    ["a third, rounded up so no refunded part of a credit stays spendable", 667, 6_670],
    ["one cent", 1, 10],
  ])(
    "voids the refunded share of a partial refund of %s",
    async (_label, refundedAmount, voided) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const f = refunded({ paid: 2_000, refunded: refundedAmount, dispute: "none" });
      await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "voided" } });
      expect(f.grants[0]?.voided).toBe(voided);
    },
  );

  it("voids every unused credit of a disputed payment, open or lost, refunded or not", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 500, dispute: "held" });
    await receive(f.deps);
    expect(f.grants[0]?.voided).toBe(20_000);
  });

  it("voids nothing for a payment neither refunded nor disputed, and raises no alert", async () => {
    const f = refunded({ paid: 2_000, refunded: 0, dispute: "none" });
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(f.grants[0]?.voided).toBe(0);
    expect(alerts).toEqual([]);
  });

  it("changes nothing more, and alerts once, when the same refund's events are sent again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 1_000, dispute: "none" });
    await receive(f.deps);
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(f.grants[0]?.voided).toBe(10_000);
    // Pushed again, so a push that failed the first time is completed by a resent event.
    expect(f.voids).toEqual([
      ["crg_a", 10_000],
      ["crg_a", 10_000],
    ]);
    expect(alerts).toHaveLength(1);
  });

  it("never gives credits back: a refund that later fails, or a dispute won, leaves the voided units voided", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 0, dispute: "none" }, [
      { ...paidGrant, voided: 20_000 },
    ]);
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(f.grants[0]?.voided).toBe(20_000);
  });

  it("alerts the operator to a dispute won after its credits were voided, restoring none, so the operator decides on granting them again by hand", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 0, dispute: "won" }, [
      { ...paidGrant, voided: 20_000 },
    ]);
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(f.grants[0]?.voided).toBe(20_000);
    expect(warned).toHaveBeenCalledWith(
      "the dispute of payment pay_1 was won after it voided 20000 credits of grant crg_a of organization org_a; none is restored",
    );
    expect(alerts).toMatchObject([
      { incident: { condition: "credit_dispute_won", organizationId: "org_a" } },
    ]);
  });

  it("raises no dispute alert for a won dispute whose payment's refunds account for every credit voided", async () => {
    const f = refunded({ paid: 2_000, refunded: 1_000, dispute: "won" }, [
      { ...paidGrant, voided: 10_000 },
    ]);
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(alerts).toEqual([]);
  });

  it("voids nothing, and raises no alert, for a dispute won before anything was voided", async () => {
    const f = refunded({ paid: 2_000, refunded: 0, dispute: "won" });
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(f.voids).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("voids only the grant of the payment named, in the organization it records, never another organization's", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const other: CreditGrant = {
      ...paidGrant,
      id: "crg_b",
      organizationId: "org_b",
      paymentReference: "pay_2",
      idempotencyKey: "purchase:fake:chk_2",
    };
    const fake = fakeProcessor(reversalOf("pay_2"));
    fake.processor.reversal = { paid: 2_000, refunded: 2_000, dispute: "none" };
    const store = voidingStore([paidGrant, other]);
    await receive(deps(true, sales(fake.processor), store.store));
    expect(store.grants.map((g) => [g.id, g.voided])).toEqual([
      ["crg_a", 0],
      ["crg_b", 20_000],
    ]);
    expect(alerts).toMatchObject([
      { incident: { condition: "credit_grant_voided", organizationId: "org_b" } },
    ]);
  });

  it("acknowledges a refund or dispute of a payment no grant records, such as another sale or one not granted yet, without reading it back", async () => {
    const f = refunded({ paid: 2_000, refunded: 2_000, dispute: "none" }, []);
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "ignored" } });
    expect(f.readBack).toEqual([]);
  });

  it("acknowledges a refund or dispute where no credits can be granted, as none can be held", async () => {
    const fake = fakeProcessor(reversalOf());
    await expect(receive(deps(true, sales(fake.processor), null))).resolves.toEqual({
      status: 200,
      body: { outcome: "ignored" },
    });
    expect(fake.readBack).toEqual([]);
  });

  it("answers payment_processor_failed when the payment cannot be read back, voiding nothing, so the processor sends it again", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 2_000, dispute: "none" });
    f.processor.reversal = "throws";
    await expect(receive(f.deps)).resolves.toMatchObject({
      status: 502,
      body: { error: { code: "payment_processor_failed" } },
    });
    expect(f.voids).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      "payment pay_1 of credit grant crg_a was not read back from the fake processor",
      expect.any(String),
    );
  });

  it("acknowledges, voiding nothing, a payment the processor no longer holds, and logs it by ID", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 2_000, dispute: "none" });
    f.processor.reversal = null;
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(f.voids).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      "the fake processor holds no payment pay_1, which credit grant crg_a records; nothing was voided",
    );
  });

  it("fails when the void cannot be recorded or pushed, so the surface answers 500 and the processor sends it again", async () => {
    const f = refunded({ paid: 2_000, refunded: 2_000, dispute: "none" });
    f.store.raiseVoidedUnits = async () => {
      throw new Error("the budget did not answer");
    };
    await expect(receive(f.deps)).rejects.toThrow("the budget did not answer");
  });

  it("alerts on a void whose push to the budget failed, and fails so a resent event completes the push, alerting no more", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = refunded({ paid: 2_000, refunded: 2_000, dispute: "none" });
    f.pushes.failing = 1;
    await expect(receive(f.deps)).rejects.toThrow(
      "credit grant crg_a's voided units were recorded but not pushed to its organization's budget",
    );
    expect(alerts).toMatchObject([{ incident: { condition: "credit_grant_voided" } }]);
    await expect(receive(f.deps)).resolves.toEqual({ status: 200, body: { outcome: "unchanged" } });
    expect(f.voids).toHaveLength(2);
    expect(alerts).toHaveLength(1);
  });

  it("voids, right after granting it, a purchase whose payment was refunded or disputed before its grant was recorded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = fakeProcessor({ kind: "credits_purchased", purchase });
    fake.processor.reversal = { paid: 2_000, refunded: 0, dispute: "held" };
    const store = voidingStore([paidGrant], "granted");
    await expect(receive(deps(true, sales(fake.processor), store.store))).resolves.toEqual({
      status: 200,
      body: { outcome: "granted" },
    });
    expect(store.grants[0]?.voided).toBe(20_000);
  });

  it("fails a purchase granted whose payment cannot be read back, so its resent event voids what it must", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeProcessor({ kind: "credits_purchased", purchase });
    fake.processor.reversal = "throws";
    const store = voidingStore([paidGrant], "granted");
    await expect(receive(deps(true, sales(fake.processor), store.store))).resolves.toMatchObject({
      status: 502,
    });
  });
});
