// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHECKOUT_EXPIRY_BATCH,
  CHECKOUT_EXPIRY_CONCURRENCY,
  CHECKOUT_RECORD_RETENTION_MS,
  closeWorkspace,
  expireCheckoutsOfOrganizationsWithNoOpenWorkspace,
  type CheckoutExpiryOutcome,
  type CreditCheckoutStore,
  type PaymentProcessor,
  type RecordedCheckout,
  type SenderSetupStore,
  type WorkspaceClosureDeps,
} from "../src/index";

// Closing the last open workspace of an organization expires the organization's open credit-pack
// checkouts (ADR 0064, amendment of 2026-11-28; ADR 0068, amendment of 2026-11-29), so a payment
// cannot land on an organization with no open workspace through a checkout opened earlier; while
// another of its workspaces is open, they stay payable. An expiry that fails never changes the
// close; the minute job tries it again while the checkout can be paid.

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

afterEach(() => vi.restoreAllMocks());

/** Each workspace's organization: `org_a` has two. */
const ORGANIZATIONS: Record<string, string> = {
  wsp_a: "org_a",
  wsp_a2: "org_a",
  wsp_b: "org_b",
  wsp_open: "org_open",
};

/** A control plane's recorded checkouts, with the workspaces it holds closed: none unless given. */
function checkoutStore(rows: RecordedCheckout[] = [], closed = new Set<string>()) {
  const hasOpenWorkspace = (organizationId: string) =>
    Object.entries(ORGANIZATIONS).some(([ws, org]) => org === organizationId && !closed.has(ws));
  const open = (processor: string, now: number) =>
    rows.filter(
      (r) => r.processor === processor && r.expiresAt > now && !hasOpenWorkspace(r.organizationId),
    );
  const store: CreditCheckoutStore & { rows: RecordedCheckout[]; closed: Set<string> } = {
    rows,
    closed,
    async organizationHasOpenWorkspace(organizationId) {
      return hasOpenWorkspace(organizationId);
    },
    async record(checkout) {
      if (!hasOpenWorkspace(checkout.organizationId)) return "organization_unavailable";
      if (
        !rows.some(
          (r) => r.processor === checkout.processor && r.checkoutId === checkout.checkoutId,
        )
      ) {
        rows.push(checkout);
      }
      return "recorded";
    },
    async openOfOrganizationsWithNoOpenWorkspace(processor, now, limit, of) {
      return open(processor, now)
        .filter((r) => of === undefined || r.organizationId === ORGANIZATIONS[of.workspaceId])
        .slice(0, limit);
    },
    async find(processor, checkoutId) {
      return rows.find((r) => r.processor === processor && r.checkoutId === checkoutId) ?? null;
    },
    async markEnded(processor, checkoutId, at) {
      const row = rows.find((r) => r.processor === processor && r.checkoutId === checkoutId);
      if (row !== undefined) row.expiresAt = Math.min(row.expiresAt, at);
    },
    async removeExpired(endedBy) {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i]!.expiresAt <= endedBy) rows.splice(i, 1);
      }
    },
  };
  return store;
}

/**
 * A processor whose expiry answers by checkout, `ended` unless told otherwise, and records each
 * call and the most calls it had in flight at once.
 */
function processor(answers: Record<string, CheckoutExpiryOutcome["status"] | "throws"> = {}) {
  const expired: string[] = [];
  const flight = { now: 0, most: 0 };
  const fake: PaymentProcessor = {
    name: "fake",
    createCheckout: async () => ({ status: "failed" }),
    readWebhook: async () => ({ kind: "ignored" }),
    paymentReversal: async () => null,
    async expireCheckout(checkoutId) {
      expired.push(checkoutId);
      flight.now += 1;
      flight.most = Math.max(flight.most, flight.now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      flight.now -= 1;
      const answer = answers[checkoutId] ?? "ended";
      if (answer === "throws") throw new Error("Stripe sk_test_secretvalue unreachable");
      return { status: answer };
    },
  };
  return { processor: fake, expired, answers, flight };
}

const row = (
  checkoutId: string,
  organizationId = "org_a",
  expiresAt = NOW + HOUR,
): RecordedCheckout => ({
  processor: "fake",
  checkoutId,
  organizationId,
  packs: 1,
  credits: 10_000,
  expiresAt,
});

/** The checkouts no longer open at `now`, by ID: those kept for a late payment's event. */
const ended = (checkouts: FakeCheckouts, now = NOW) =>
  checkouts.rows.filter((r) => r.expiresAt <= now).map((r) => r.checkoutId);
/** The checkouts still open at `now`, by ID. */
const open = (checkouts: FakeCheckouts, now = NOW) =>
  checkouts.rows.filter((r) => r.expiresAt > now).map((r) => r.checkoutId);

type FakeCheckouts = ReturnType<typeof checkoutStore>;

/**
 * Close's dependencies for the workspaces of `ORGANIZATIONS`, of no project and no admin; a close
 * marks its workspace closed in the store's control plane.
 */
function closure(
  expiry: { processor: PaymentProcessor; checkouts: FakeCheckouts } | null,
): WorkspaceClosureDeps {
  const closedAt = new Map<string, number>();
  const senderSetup = {
    closeWorkspace: async (id: string, at: number) => {
      if (ORGANIZATIONS[id] === undefined) return null;
      if (!closedAt.has(id)) closedAt.set(id, at);
      expiry?.checkouts.closed.add(id);
      return { closedAt: closedAt.get(id)!, name: "Acme" };
    },
    replicaOf: async () => ({
      version: 1,
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: [],
      workspaceState: "closed" as const,
    }),
    listProjects: async () => [],
    assignProviderRegion: async () => {},
    claimClosureMail: async () => false,
    releaseClosureMail: async () => {},
  } as unknown as SenderSetupStore;
  return {
    senderSetup,
    executor: { execute: async () => ({ applied: true }) } as never,
    providerRegions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
    controlStore: { adminAddressesOf: async () => [] },
    clock: { now: () => NOW },
    mailer: { send: async () => ({ status: "accepted" }) } as never,
    purgeGraceDays: 7,
    contactUrl: null,
    checkoutExpiry: expiry,
    organizationNotices: null,
  };
}

describe("closing an organization's last open workspace expires its open checkouts", () => {
  it("expires each open checkout of the organization, and keeps it, ended, for a payment's late event", async () => {
    const checkouts = checkoutStore([row("cs_1"), row("cs_2")], new Set(["wsp_a2"]));
    const fake = processor();
    const result = await closeWorkspace(closure({ processor: fake.processor, checkouts }), "wsp_a");
    expect(fake.expired.sort()).toEqual(["cs_1", "cs_2"]);
    expect(open(checkouts)).toEqual([]);
    expect(checkouts.rows).toEqual([
      { ...row("cs_1"), expiresAt: NOW },
      { ...row("cs_2"), expiresAt: NOW },
    ]);
    // The close answers as it did before checkouts were expired.
    expect(result).toEqual({
      workspaceId: "wsp_a",
      version: 1,
      projectIds: [],
      failedProjectIds: [],
      closedAt: NOW,
      purgeAfter: NOW + 7 * 24 * HOUR,
      adminMail: null,
      organizationMail: null,
    });
  });

  it("expires nothing while another workspace of the organization is open, and expires them at the close of the last", async () => {
    const checkouts = checkoutStore([row("cs_1")]);
    const fake = processor();
    const deps = closure({ processor: fake.processor, checkouts });
    await closeWorkspace(deps, "wsp_a");
    expect(fake.expired).toEqual([]);
    expect(open(checkouts)).toEqual(["cs_1"]);
    await closeWorkspace(deps, "wsp_a2");
    expect(fake.expired).toEqual(["cs_1"]);
    expect(ended(checkouts)).toEqual(["cs_1"]);
  });

  it("never expires another organization's checkout, nor one already past its expiry", async () => {
    const checkouts = checkoutStore(
      [row("cs_other", "org_b"), row("cs_old", "org_a", NOW)],
      new Set(["wsp_a2"]),
    );
    const fake = processor();
    await closeWorkspace(closure({ processor: fake.processor, checkouts }), "wsp_a");
    expect(fake.expired).toEqual([]);
    expect(checkouts.rows.map((r) => r.checkoutId)).toEqual(["cs_other", "cs_old"]);
  });

  it("closes as usual when an expiry fails or throws, and keeps the checkout for the job to retry", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const checkouts = checkoutStore(
      [row("cs_failed"), row("cs_thrown"), row("cs_done")],
      new Set(["wsp_a2"]),
    );
    const fake = processor({ cs_failed: "failed", cs_thrown: "throws" });
    const result = await closeWorkspace(closure({ processor: fake.processor, checkouts }), "wsp_a");
    expect(result.closedAt).toBe(NOW);
    expect(result.failedProjectIds).toEqual([]);
    expect(open(checkouts).sort()).toEqual(["cs_failed", "cs_thrown"]);
    expect(ended(checkouts)).toEqual(["cs_done"]);
    const lines = logged.mock.calls.map((call) => call.join(" "));
    expect(lines.some((l) => l.includes("cs_failed") && l.includes("org_a"))).toBe(true);
    expect(lines.some((l) => l.includes("cs_thrown"))).toBe(true);
    // A thrown error's text is redacted in the log: no key reaches it.
    expect(lines.join("\n")).not.toContain("sk_test_secretvalue");
  });

  it("closes as usual when the recorded checkouts cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const checkouts = checkoutStore();
    checkouts.openOfOrganizationsWithNoOpenWorkspace = async () => {
      throw new Error("D1 unavailable");
    };
    const result = await closeWorkspace(
      closure({ processor: processor().processor, checkouts }),
      "wsp_a",
    );
    expect(result.closedAt).toBe(NOW);
  });

  it("expires a batch at most, a few at a time, and leaves the rest to the minute job", async () => {
    const many = Array.from({ length: CHECKOUT_EXPIRY_BATCH + 5 }, (_, i) => row(`cs_${i}`));
    const checkouts = checkoutStore(many, new Set(["wsp_a2"]));
    const fake = processor();
    await closeWorkspace(closure({ processor: fake.processor, checkouts }), "wsp_a");
    expect(fake.expired).toHaveLength(CHECKOUT_EXPIRY_BATCH);
    expect(open(checkouts)).toHaveLength(5);
    expect(fake.flight.most).toBe(CHECKOUT_EXPIRY_CONCURRENCY);
  });

  it("counts a checkout as ended when it was expired but could not be marked so", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const checkouts = checkoutStore([row("cs_1")], new Set(["wsp_a2"]));
    checkouts.closed.add("wsp_a");
    checkouts.markEnded = async () => {
      throw new Error("D1 unavailable");
    };
    const fake = processor();
    expect(
      await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(
        { processor: fake.processor, checkouts },
        NOW,
      ),
    ).toEqual({
      ended: 1,
      failed: 0,
    });
    const result = await closeWorkspace(closure({ processor: fake.processor, checkouts }), "wsp_a");
    expect(result.closedAt).toBe(NOW);
  });

  it("does nothing about checkouts where the installation has no payment processor", async () => {
    const result = await closeWorkspace(closure(null), "wsp_a");
    expect(result.closedAt).toBe(NOW);
  });
});

describe("the job that expires the checkouts of organizations with no open workspace", () => {
  it("retries a checkout of an organization with no open workspace until it can no longer be paid, and leaves open organizations' alone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const checkouts = checkoutStore([row("cs_a"), row("cs_open", "org_open")], new Set(["wsp_a2"]));
    checkouts.closed.add("wsp_a");
    const fake = processor({ cs_a: "failed" });
    const deps = { processor: fake.processor, checkouts };
    expect(await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW)).toEqual({
      ended: 0,
      failed: 1,
    });
    expect(checkouts.rows).toHaveLength(2);
    fake.answers.cs_a = "ended";
    expect(await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW)).toEqual({
      ended: 1,
      failed: 0,
    });
    expect(fake.expired).toEqual(["cs_a", "cs_a"]);
    expect(open(checkouts)).toEqual(["cs_open"]);
    // Ended, it is not expired again.
    await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW);
    expect(fake.expired).toEqual(["cs_a", "cs_a"]);
  });

  it("stops trying once a checkout has expired by itself, and forgets a record only once it ended the retention ago", async () => {
    const retention = CHECKOUT_RECORD_RETENTION_MS;
    const checkouts = checkoutStore(
      [
        row("cs_a", "org_a", NOW),
        row("cs_kept", "org_open", NOW - retention + 1),
        row("cs_gone", "org_open", NOW - retention),
      ],
      new Set(["wsp_a2"]),
    );
    checkouts.closed.add("wsp_a");
    const fake = processor();
    expect(
      await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(
        { processor: fake.processor, checkouts },
        NOW,
      ),
    ).toEqual({
      ended: 0,
      failed: 0,
    });
    expect(fake.expired).toEqual([]);
    expect(checkouts.rows.map((r) => r.checkoutId)).toEqual(["cs_a", "cs_kept"]);
  });

  it("keeps a checkout it expired for 30 days, as long as Stripe resends an event, then forgets it", async () => {
    expect(CHECKOUT_RECORD_RETENTION_MS).toBe(30 * 24 * HOUR);
    const checkouts = checkoutStore([row("cs_a")], new Set(["wsp_a", "wsp_a2"]));
    const deps = { processor: processor().processor, checkouts };
    await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW);
    await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW + 30 * 24 * HOUR - 1);
    expect(checkouts.rows.map((r) => r.checkoutId)).toEqual(["cs_a"]);
    await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW + 30 * 24 * HOUR);
    expect(checkouts.rows).toEqual([]);
  });

  it("keeps a run's counts when forgetting old records fails, and forgets them when only the read fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const checkouts = checkoutStore(
      [row("cs_a"), row("cs_old", "org_b", NOW - CHECKOUT_RECORD_RETENTION_MS)],
      new Set(["wsp_a2"]),
    );
    checkouts.closed.add("wsp_a");
    const removeExpired = checkouts.removeExpired;
    checkouts.removeExpired = async () => {
      throw new Error("D1 unavailable");
    };
    const fake = processor();
    const deps = { processor: fake.processor, checkouts };
    expect(await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW)).toEqual({
      ended: 1,
      failed: 0,
    });
    checkouts.removeExpired = removeExpired;
    checkouts.openOfOrganizationsWithNoOpenWorkspace = async () => {
      throw new Error("D1 unavailable");
    };
    await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(deps, NOW);
    expect(checkouts.rows.map((r) => r.checkoutId)).toEqual(["cs_a"]);
  });

  it("resolves when the store fails, so the next minute's run retries", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const checkouts = checkoutStore();
    checkouts.openOfOrganizationsWithNoOpenWorkspace = async () => {
      throw new Error("D1 unavailable");
    };
    expect(
      await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(
        { processor: processor().processor, checkouts },
        NOW,
      ),
    ).toEqual({ ended: 0, failed: 0 });
  });
});
