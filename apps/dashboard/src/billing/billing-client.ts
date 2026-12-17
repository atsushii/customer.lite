// SPDX-License-Identifier: AGPL-3.0-only
// What the dashboard needs of the organization billing actions (ADR 0068): an organization's
// billing, the plans on offer, the subscription's Checkout, its plan changes, the customer portal,
// the billing history, and a credit pack's checkout (ADR 0063). `createApiBillingClient()`
// implements it on surfaces/api-client; the fake implements it with no server, for `vite`
// development and tests. The organizations themselves come from the workspaces client.

/** A plan on offer, billed monthly. */
export interface Plan {
  emailsPerMonth: number;
  /** The price per month, in cents. */
  amountCents: number;
  currency: "usd";
}

/**
 * Whether the organization has a subscription in force (`subscribed`), else a Checkout started
 * and not yet expired (`checkout_pending`), else neither (`none`). The one field the dashboard
 * gates on.
 */
export type Standing = "none" | "checkout_pending" | "subscribed";

/** An invoice of the subscription that is not paid. */
export interface UnpaidInvoice {
  kind: "first" | "renewal" | "upgrade" | "other";
  status: "draft" | "open";
  paymentFailed: boolean;
  /** When the period it bills starts; null when it has none. */
  periodStart: number | null;
}

/** The subscription in force, else the one that ended last. */
export interface Subscription {
  status: "active" | "incomplete" | "payment_due" | "unpaid" | "paused" | "ended";
  /** Null when its price is not one on record. */
  plan: Plan | null;
  renewsAt: number | null;
  /** Cancelled in the customer portal: it ends at `renewsAt` instead of renewing. */
  endsAtRenewal: boolean;
  endedAt: number | null;
  /** A change to a plan with fewer emails, at the end of the period. */
  scheduledChange: { plan: Plan | null; at: number } | null;
  /** An invoice awaits payment, also an ordinary renewal's being charged; false once it ended. */
  awaitingPayment: boolean;
  /** A renewal whose payment failed; `lendingEndsAt` is in the past once lending on it ended. */
  failingRenewal: { lendingEndsAt: number | null } | null;
  /** Oldest period first; once it ended, paying one restores neither it nor its emails. */
  unpaidInvoices: UnpaidInvoice[];
}

/** What the organization's send budget has left now. */
export interface Balance {
  /** The period the budget holds, which after its end is the ended one; null before any. */
  allowance: {
    source: "paid" | "operator";
    emails: number;
    left: number;
    start: number;
    end: number;
  } | null;
  creditsLeft: number;
}

/** The credit pack the organization may buy now: its credits, the most packs a checkout sells, and their expiry. */
export interface CreditPack {
  credits: number;
  maxPacks: number;
  /** Days after the payment when the credits expire. */
  expiryDays: number;
}

/** What `billing.get` answers. */
export interface Billing {
  organizationId: string;
  standing: Standing;
  workspaces: number;
  /** The Checkout started and not yet expired, with the plan it was started for; else null. */
  pendingCheckout: { expiresAt: number; plan: Plan | null } | null;
  subscription: Subscription | null;
  /** Null when the send budget cannot be read. */
  balance: Balance | null;
  /** Null where the installation sells no credit pack. */
  creditPack: CreditPack | null;
}

/** An upgrade's quote: what confirming it charges now, and the emails it adds to the period. */
export interface UpgradePreview {
  quoteId: string;
  plan: Plan;
  amountDueCents: number;
  currency: "usd";
  emailsAdded: number;
  effectiveAt: number;
  expiresAt: number;
}

/** A billing action an admin took. */
export interface HistoryEntry {
  action:
    | "checkout_started"
    | "upgrade_confirmed"
    | "plan_change_scheduled"
    | "plan_change_cancelled"
    | "portal_opened";
  at: number;
  /** Null once that user is deleted. */
  by: { userId: string; email: string } | null;
}

export interface BillingClient {
  /** The organization's billing; `payments_unavailable` where the installation sells no subscription. */
  getBilling(organizationId: string): Promise<Billing>;
  /** The plans on offer to the organization, all billed monthly. */
  listPlans(organizationId: string): Promise<Plan[]>;
  /**
   * Starts the organization's subscription to a plan, or answers its pending Checkout for the
   * same plan: the URL of the hosted Checkout to open.
   */
  startCheckout(
    organizationId: string,
    emailsPerMonth: number,
  ): Promise<{ url: string; expiresAt: number }>;
  /** Quotes moving at once to a plan with more emails; nothing changes until it is confirmed. */
  previewUpgrade(organizationId: string, emailsPerMonth: number): Promise<UpgradePreview>;
  /** Confirms an upgrade quote: `paymentUrl` is where a payment that needs the admin is made. */
  confirmUpgrade(
    organizationId: string,
    quoteId: string,
  ): Promise<{ paymentStatus: "paid" | "pending"; paymentUrl: string | null }>;
  /** Schedules a plan with fewer emails for the end of the period. */
  schedulePlanChange(
    organizationId: string,
    emailsPerMonth: number,
  ): Promise<{ scheduledChange: { plan: Plan; at: number } }>;
  /** Cancels the scheduled change, so the subscription renews on its plan. */
  cancelPlanChange(organizationId: string): Promise<{ cancelled: boolean }>;
  /** The customer portal's URL: payment method, invoices, and cancelling. */
  openPortal(organizationId: string): Promise<{ url: string }>;
  /** The billing history, newest first, at most 100 entries. */
  listHistory(organizationId: string): Promise<HistoryEntry[]>;
  /** Starts buying credit packs: the URL of the hosted checkout, and the credits it sells. */
  startCreditCheckout(
    organizationId: string,
    packs: number,
  ): Promise<{ url: string; packs: number; credits: number }>;
}

/** The refusals of the billing actions the dashboard explains. */
const EXPLAINED = [
  "validation_error",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "payments_unavailable",
  "payment_processor_failed",
  "subscription_required",
  "temporarily_unavailable",
] as const;

export type BillingErrorCode = (typeof EXPLAINED)[number];

/**
 * Whether the installation sells plans, read from the billing of `organizationId`, any
 * organization the user administers: where none are sold, every billing action answers
 * `payments_unavailable`. Any other failure is thrown.
 */
export async function sellsPlans(client: BillingClient, organizationId: string): Promise<boolean> {
  try {
    await client.getBilling(organizationId);
    return true;
  } catch (error) {
    if (billingErrorCode(error) === "payments_unavailable") return false;
    throw error;
  }
}

/** The refusal's code when it is one the dashboard explains; anything else, a network failure included, is null. */
export function billingErrorCode(error: unknown): BillingErrorCode | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && (EXPLAINED as readonly string[]).includes(code)
    ? (code as BillingErrorCode)
    : null;
}
