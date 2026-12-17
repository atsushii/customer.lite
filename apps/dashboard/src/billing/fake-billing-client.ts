// SPDX-License-Identifier: AGPL-3.0-only
import type { Organization } from "../workspaces/workspaces-client";
import type {
  BillingClient,
  BillingErrorCode,
  CreditPack,
  HistoryEntry,
  Plan,
} from "./billing-client";

/** A refusal of the fake, with the API's code. */
export class BillingError extends Error {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode, message = "") {
    super(message);
    this.name = "BillingError";
    this.code = code;
  }
}

/** Where the fake keeps each organization's billing between reloads. */
export const FAKE_BILLING_STORAGE_KEY = "customer-lite.fake-billing";

/** Example plans for development: example values, not the installation's prices. */
export const FAKE_PLANS: readonly Plan[] = [
  { emailsPerMonth: 10_000, amountCents: 1_000, currency: "usd" },
  { emailsPerMonth: 20_000, amountCents: 1_800, currency: "usd" },
  { emailsPerMonth: 50_000, amountCents: 4_000, currency: "usd" },
];

/** An example credit pack for development: example values, not the installation's. */
export const FAKE_CREDIT_PACK: CreditPack = { credits: 10_000, maxPacks: 10, expiryDays: 180 };

const CHECKOUT_TTL_MS = 60 * 60_000;

interface StoredBilling {
  pending: { emailsPerMonth: number; expiresAt: number; paidAt: number | null } | null;
  subscription: {
    emailsPerMonth: number;
    startedAt: number;
    /** A plan with fewer emails from the next renewal. */
    scheduled?: number | null;
    /** A confirmed upgrade, in force once the processor reports its payment, at `at`. */
    upgrade?: { emailsPerMonth: number; at: number } | null;
  } | null;
  /** Absent in state stored before the history: none. */
  history?: HistoryEntry[];
  /** Upgrade quotes not yet confirmed, by ID: the plan's emails. */
  quotes?: Record<string, number>;
  /** Credits bought; absent in state stored before credits were sold: none. */
  credits?: number;
}

const MONTH_MS = 30 * 24 * 60 * 60_000;
/** The share of a period's emails the fake shows as used, for an example balance. */
const FAKE_USED_SHARE = 0.25;

function load(): Record<string, StoredBilling> {
  try {
    return JSON.parse(sessionStorage.getItem(FAKE_BILLING_STORAGE_KEY) ?? "{}") as Record<
      string,
      StoredBilling
    >;
  } catch {
    return {};
  }
}

function store(billing: Record<string, StoredBilling>): void {
  try {
    sessionStorage.setItem(FAKE_BILLING_STORAGE_KEY, JSON.stringify(billing));
  } catch {
    // Storage is off: the billing lasts until the page is reloaded.
  }
}

/**
 * The organization billing actions with no server, for `vite` development and tests. They answer
 * as the API does (ADR 0068) for the organizations `listOrganizations` gives, with `plans` on
 * offer. A Checkout is paid as soon as it is opened: its URL is the dashboard's return page, and
 * its payment is reported `paymentDelayMs` later, as a processor's webhook would be. A credit
 * checkout of a subscribed organization with an open workspace is paid at once, with `creditPack`,
 * which `getBilling` answers only for such an organization; null sells none. With
 * `available` false, every billing action answers `payments_unavailable`, as on an installation
 * that sells no subscription.
 */
export function createFakeBillingClient({
  listOrganizations,
  currentUser = async () => ({ id: "fake-admin", email: "admin@example.test" }),
  plans = FAKE_PLANS,
  creditPack = FAKE_CREDIT_PACK,
  available = true,
  paymentDelayMs = 4_000,
  now = () => Date.now(),
}: {
  listOrganizations: () => Promise<Organization[]>;
  /** Who the history names as the admin who acted. */
  currentUser?: () => Promise<{ id: string; email: string }>;
  plans?: readonly Plan[];
  creditPack?: CreditPack | null;
  available?: boolean;
  paymentDelayMs?: number;
  now?: () => number;
}): BillingClient {
  const billing = load();
  let quoteCount = 0;

  async function adminOf(organizationId: string): Promise<StoredBilling> {
    const organizations = await listOrganizations();
    if (!organizations.some((o) => o.id === organizationId)) throw new BillingError("not_found");
    if (!available) throw new BillingError("payments_unavailable");
    return (billing[organizationId] ??= { pending: null, subscription: null });
  }

  const planOf = (emailsPerMonth: number) =>
    plans.find((p) => p.emailsPerMonth === emailsPerMonth) ?? null;

  async function log(stored: StoredBilling, action: HistoryEntry["action"]): Promise<void> {
    const user = await currentUser();
    (stored.history ??= []).unshift({
      action,
      at: now(),
      by: { userId: user.id, email: user.email },
    });
  }

  /** The subscription's current period: whole months from its start. */
  function periodOf(startedAt: number): { start: number; end: number } {
    const start = startedAt + Math.floor((now() - startedAt) / MONTH_MS) * MONTH_MS;
    return { start, end: start + MONTH_MS };
  }

  function inForce(stored: StoredBilling) {
    if (stored.subscription === null) throw new BillingError("conflict");
    return stored.subscription;
  }

  /**
   * What the processor reported by now: a paid Checkout starts its subscription, and a paid
   * upgrade moves it to its plan.
   */
  function settle(record: StoredBilling): void {
    const upgrade = record.subscription?.upgrade;
    if (record.subscription && upgrade != null && upgrade.at <= now()) {
      record.subscription.emailsPerMonth = upgrade.emailsPerMonth;
      record.subscription.upgrade = null;
    }
    const pending = record.pending;
    if (pending === null) return;
    if (pending.paidAt !== null && pending.paidAt <= now()) {
      record.subscription = { emailsPerMonth: pending.emailsPerMonth, startedAt: pending.paidAt };
      record.pending = null;
    } else if (pending.expiresAt <= now()) {
      record.pending = null;
    }
  }

  /** Why `credits.checkout` would refuse the organization now, as the API decides it; null when it would sell. */
  function creditRefusal(
    record: StoredBilling,
    organization: Organization | undefined,
  ): "payments_unavailable" | "subscription_required" | "conflict" | null {
    if (creditPack === null) return "payments_unavailable";
    if (record.subscription === null) return "subscription_required";
    if (!organization?.workspaces.some((w) => !w.closed)) return "conflict";
    return null;
  }

  return {
    async getBilling(organizationId) {
      const record = await adminOf(organizationId);
      settle(record);
      store(billing);
      const organization = (await listOrganizations()).find((o) => o.id === organizationId);
      const subscription = record.subscription;
      const period = subscription === null ? null : periodOf(subscription.startedAt);
      return {
        organizationId,
        workspaces: organization?.workspaces.length ?? 0,
        subscription:
          subscription === null || period === null
            ? null
            : {
                status: "active",
                plan: planOf(subscription.emailsPerMonth),
                renewsAt: period.end,
                endsAtRenewal: false,
                endedAt: null,
                scheduledChange:
                  subscription.scheduled == null
                    ? null
                    : { plan: planOf(subscription.scheduled), at: period.end },
                awaitingPayment: false,
                failingRenewal: null,
                unpaidInvoices: [],
              },
        balance:
          subscription === null || period === null
            ? { allowance: null, creditsLeft: record.credits ?? 0 }
            : {
                allowance: {
                  source: "paid",
                  emails: subscription.emailsPerMonth,
                  left: Math.round(subscription.emailsPerMonth * (1 - FAKE_USED_SHARE)),
                  start: period.start,
                  end: period.end,
                },
                creditsLeft: record.credits ?? 0,
              },
        // As the API: only where the checkout would sell this organization a pack.
        creditPack: creditRefusal(record, organization) === null ? creditPack : null,
        standing:
          record.subscription !== null
            ? "subscribed"
            : record.pending !== null
              ? "checkout_pending"
              : "none",
        pendingCheckout:
          record.pending === null
            ? null
            : { expiresAt: record.pending.expiresAt, plan: planOf(record.pending.emailsPerMonth) },
      };
    },

    async listPlans(organizationId) {
      await adminOf(organizationId);
      return [...plans];
    },

    async startCheckout(organizationId, emailsPerMonth) {
      const record = await adminOf(organizationId);
      settle(record);
      if (!plans.some((p) => p.emailsPerMonth === emailsPerMonth)) {
        throw new BillingError("validation_error");
      }
      if (record.subscription !== null) throw new BillingError("conflict");
      if (record.pending !== null && record.pending.emailsPerMonth !== emailsPerMonth) {
        throw new BillingError("conflict");
      }
      if (record.pending === null) {
        record.pending = {
          emailsPerMonth,
          expiresAt: now() + CHECKOUT_TTL_MS,
          paidAt: now() + paymentDelayMs,
        };
        await log(record, "checkout_started");
      }
      store(billing);
      const query = `organization=${encodeURIComponent(organizationId)}&checkout=completed`;
      return { url: `/billing?${query}`, expiresAt: record.pending.expiresAt };
    },

    async previewUpgrade(organizationId, emailsPerMonth) {
      const stored = await adminOf(organizationId);
      settle(stored);
      const subscription = inForce(stored);
      const plan = planOf(emailsPerMonth);
      if (plan === null) throw new BillingError("validation_error");
      const current = planOf(subscription.emailsPerMonth);
      if (current === null || plan.emailsPerMonth <= current.emailsPerMonth) {
        throw new BillingError("validation_error");
      }
      if (subscription.scheduled != null || subscription.upgrade != null) {
        throw new BillingError("conflict");
      }
      const { end } = periodOf(subscription.startedAt);
      const share = (end - now()) / MONTH_MS;
      const quoteId = `quo_fake_${now()}_${(quoteCount += 1)}`;
      (stored.quotes ??= {})[quoteId] = emailsPerMonth;
      store(billing);
      return {
        quoteId,
        plan,
        amountDueCents: Math.round((plan.amountCents - current.amountCents) * share),
        currency: "usd",
        emailsAdded: Math.round((plan.emailsPerMonth - current.emailsPerMonth) * share),
        effectiveAt: now(),
        expiresAt: now() + 30 * 60_000,
      };
    },

    async confirmUpgrade(organizationId, quoteId) {
      const stored = await adminOf(organizationId);
      const subscription = inForce(stored);
      const emails = stored.quotes?.[quoteId];
      if (emails === undefined) throw new BillingError("conflict");
      delete stored.quotes![quoteId];
      subscription.upgrade = { emailsPerMonth: emails, at: now() + paymentDelayMs };
      await log(stored, "upgrade_confirmed");
      store(billing);
      return { paymentStatus: "paid", paymentUrl: null };
    },

    async schedulePlanChange(organizationId, emailsPerMonth) {
      const stored = await adminOf(organizationId);
      const subscription = inForce(stored);
      const plan = planOf(emailsPerMonth);
      if (plan === null || emailsPerMonth >= subscription.emailsPerMonth) {
        throw new BillingError("validation_error");
      }
      subscription.scheduled = emailsPerMonth;
      await log(stored, "plan_change_scheduled");
      store(billing);
      return { scheduledChange: { plan, at: periodOf(subscription.startedAt).end } };
    },

    async cancelPlanChange(organizationId) {
      const stored = await adminOf(organizationId);
      const subscription = inForce(stored);
      const cancelled = subscription.scheduled != null;
      subscription.scheduled = null;
      if (cancelled) await log(stored, "plan_change_cancelled");
      store(billing);
      return { cancelled };
    },

    async openPortal(organizationId) {
      const stored = await adminOf(organizationId);
      await log(stored, "portal_opened");
      store(billing);
      // The fake has no portal: it returns to the billing page, as the real one does.
      return { url: `/billing?organization=${encodeURIComponent(organizationId)}` };
    },

    async listHistory(organizationId) {
      return [...((await adminOf(organizationId)).history ?? [])];
    },

    async startCreditCheckout(organizationId, packs) {
      const record = await adminOf(organizationId);
      settle(record);
      // The API validates the input before its handler decides whether the organization may buy.
      const most = creditPack?.maxPacks ?? 10;
      if (!Number.isInteger(packs) || packs < 1 || packs > most) {
        throw new BillingError("validation_error");
      }
      const organization = (await listOrganizations()).find((o) => o.id === organizationId);
      const refusal = creditRefusal(record, organization);
      if (refusal !== null || creditPack === null) {
        throw new BillingError(refusal ?? "payments_unavailable");
      }
      const credits = packs * creditPack.credits;
      record.credits = (record.credits ?? 0) + credits;
      store(billing);
      const query = `organization=${encodeURIComponent(organizationId)}&credits=purchased`;
      return { url: `/billing?${query}`, packs, credits };
    },
  };
}
