// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ORGANIZATION_HEADER, type PaymentWebhook } from "@customer-lite/core";
import { postJson } from "./fixture";
import { applySessionEnv, asUser, signInUser, type SessionUser } from "./session";
import { creditSales, isolateEnv } from "./worker";

// Credit packs on the public Worker (ADR 0063): it has no payment processor, the default of the
// payments extension point, so it sells no credits and has no payment webhook. The cloud root
// passes a processor.

let ann: SessionUser;
let organization: string;

beforeEach(applySessionEnv);

beforeAll(async () => {
  ann = await signInUser("ann");
  const workspace = (await asUser(ann, "POST", "/api/workspaces", { body: { name: "Ann's" } })).body
    .id;
  const listed = await asUser(ann, "GET", "/api/organizations");
  organization = listed.body.organizations.find((o: { workspaces: Array<{ id: string }> }) =>
    o.workspaces.some((w) => w.id === workspace),
  ).id;
});

/** Ann's checkout of credit packs for her organization, selected by its header. */
const buy = (body: unknown) =>
  asUser(ann, "POST", "/api/organization/credits/checkout", {
    headers: { [ORGANIZATION_HEADER]: organization },
    body,
  });

describe("credit packs without a payment processor", () => {
  it("answers an admin's checkout with payments_unavailable", async () => {
    const answer = await buy({ packs: 1 });
    expect(answer).toEqual({
      status: 503,
      body: {
        error: {
          code: "payments_unavailable",
          message: "this installation sells no credits: it has no payment processor",
        },
      },
    });
  });

  it("has no payment webhook", async () => {
    expect(
      await postJson("/payment-events/stripe", { type: "checkout.session.completed" }),
    ).toEqual({
      status: 404,
      body: { error: { code: "not_found", message: "unknown payment processor" } },
    });
  });
});

describe("credit packs with a payment processor, before credit grants are stored", () => {
  /** Wires a processor named `fake` that reads every webhook as `read`, recording what reaches it. */
  function wireFakeProcessor(read: PaymentWebhook, packCredits: number | null = 10_000) {
    const reached = { checkouts: 0, webhooks: [] as string[] };
    creditSales.current = {
      packCredits,
      processor: {
        name: "fake",
        createCheckout: async () => {
          reached.checkouts += 1;
          return {
            status: "created",
            url: "https://pay.example.test/c",
            checkoutId: "chk_1",
            expiresAt: 0,
          };
        },
        expireCheckout: async () => ({ status: "ended" }),
        readWebhook: async (request) => {
          reached.webhooks.push(request.body);
          return read;
        },
        paymentReversal: async () => null,
      },
    };
    return reached;
  }

  it("still sells nothing: checkout never reaches the processor", async () => {
    const reached = wireFakeProcessor({ kind: "ignored" });
    const answer = await buy({});
    expect(answer).toMatchObject({
      status: 503,
      body: { error: { code: "payments_unavailable" } },
    });
    expect(reached.checkouts).toBe(0);
  });

  it("says no credits are sold where the processor sells no packs, and still reads its webhook", async () => {
    const reached = wireFakeProcessor({ kind: "ignored" }, null);
    expect(await buy({})).toEqual({
      status: 503,
      body: {
        error: { code: "payments_unavailable", message: "this installation sells no credits" },
      },
    });
    expect(reached.checkouts).toBe(0);
    expect((await postJson("/payment-events/fake", { id: "evt_0" })).status).toBe(200);
    expect(reached.webhooks).toEqual(['{"id":"evt_0"}']);
  });

  it("routes the processor's webhook to it, and answers a purchase 503 so it is sent again", async () => {
    const reached = wireFakeProcessor({
      kind: "credits_purchased",
      purchase: {
        checkoutId: "chk_1",
        paymentReference: null,
        packs: 1,
        paidAt: 1_700_000_000_000,
      },
    });
    expect(await postJson("/payment-events/fake", { id: "evt_1" })).toEqual({
      status: 503,
      body: { error: { code: "payments_unavailable", message: "credits cannot be granted yet" } },
    });
    expect(reached.webhooks).toEqual(['{"id":"evt_1"}']);
    // Another processor's name never reaches it.
    expect((await postJson("/payment-events/stripe", { id: "evt_2" })).status).toBe(404);
    expect(reached.webhooks).toHaveLength(1);
  });
});

describe("the root's credit sales option", () => {
  it("is read once per environment object", async () => {
    isolateEnv.shared = true;
    await postJson("/payment-events/stripe", {});
    await postJson("/payment-events/stripe", {});
    expect(creditSales.calls).toBe(1);
  });

  it("sells nothing, and keeps the API up, when it throws; logged once per environment", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    isolateEnv.shared = true;
    creditSales.current = new Error("misconfigured");
    const answer = await buy({});
    expect(answer).toMatchObject({
      status: 503,
      body: { error: { code: "payments_unavailable" } },
    });
    expect((await postJson("/payment-events/stripe", {})).status).toBe(404);
    const reports = logged.mock.calls.filter((call) =>
      String(call[0]).includes("selling no credits: the credit sales option threw"),
    );
    expect(reports).toHaveLength(1);
    logged.mockRestore();
  });
});
