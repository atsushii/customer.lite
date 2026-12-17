// SPDX-License-Identifier: AGPL-3.0-only
// The organization billing extension point (ADR 0068), part of the payments extension point of
// ADR 0063: selling a subscription plan to an organization, the billing account of its
// workspaces, through the payment processor's hosted Checkout and customer portal, and the
// control plane's records of it. Only the processor's verified state of a subscription, read
// back on a verified event, changes what an organization is entitled to; a browser return never
// does. The default is none: an installation without it sells no subscription, and self-hosted
// installations have no budget and so nothing to sell.

import type {
  BudgetSourceStore,
  ControlStore,
  SystemMailer,
  WorkspaceBudgetControl,
} from "../ports";
import type { ControlPlaneAlerts } from "./control-plane-alerts";
import type { PaymentProcessor } from "./payments";

/**
 * A plan on offer: emails per month at a flat price, billed monthly or annually. The processor
 * reads the plans from its own configuration (ADR 0068), the emails from each price's lookup key,
 * so no price is written in code.
 */
export interface SubscriptionPlan {
  /** The processor's ID of the price, which a Checkout or an upgrade names. */
  priceId: string;
  emailsPerMonth: number;
  interval: "month" | "year";
  /** The price per interval, in cents. */
  amountCents: number;
  currency: "usd";
}

/** The processor's references of an organization's subscription. */
export interface OrganizationSubscription {
  organizationId: string;
  customerId: string;
  subscriptionId: string;
}

/**
 * An organization's one pending subscription Checkout (ADR 0068), reserved before the processor
 * is asked for it, so concurrent or repeated requests cannot start two Checkouts.
 */
export interface SubscriptionCheckoutReservation {
  organizationId: string;
  /**
   * Core's ID of the attempt, which the processor takes as the idempotency key of the Checkout:
   * a creation whose outcome is unknown is tried again with it, never with a new one.
   */
  attemptId: string;
  /** One of the processor's plans, chosen by the server. */
  priceId: string;
  /** The organization admin who started it, for the billing history; null once that user is deleted. */
  userId: string | null;
  /**
   * The Checkout's own expiry, in milliseconds since the Unix epoch, within a day, so retries
   * stay inside the processor's idempotency window. Another may be reserved from then on.
   */
  expiresAt: number;
  /** The processor's Checkout once it is created; null before. */
  checkoutId: string | null;
}

export type CheckoutReservationOutcome =
  | { outcome: "reserved"; reservation: SubscriptionCheckoutReservation }
  /**
   * Another Checkout is pending and has not expired; nothing was reserved. With no `checkoutId`
   * its creation is in progress or its outcome unknown, and it is tried again with its attempt.
   */
  | { outcome: "pending"; reservation: SubscriptionCheckoutReservation }
  /** The organization has a subscription in force, which changes by an upgrade or in the portal. */
  | { outcome: "subscribed" };

/**
 * One invoice of a subscription, as facts the processor reports, not its fields (ADR 0068). The
 * control plane takes the plan's terms from its record of the price and, for an upgrade, the
 * proration instant and the previous plan from the stored quote. Times are milliseconds since the
 * Unix epoch.
 */
export interface SubscriptionInvoice {
  invoiceId: string;
  /** The price of its subscription line: for an upgrade's invoice, the plan it moved to. */
  priceId: string;
  /** Its status now; entitlements follow the times below. */
  status: "draft" | "open" | "paid" | "uncollectible" | "void";
  /** When it was paid; null while it is not. */
  paidAt: number | null;
  /** When it was marked uncollectible; null if it was not. A renewal stops lending then. */
  markedUncollectibleAt: number | null;
  /** When it was voided; null if it was not. A renewal stops lending then. */
  voidedAt: number | null;
  /**
   * Whether an attempt to collect it failed (ADR 0068); one held for the customer to
   * authenticate the payment has not failed, and the invoice awaits payment. The failed-payment
   * mail is sent from the read itself; the store keeps it for the billing page's failing renewal,
   * which no read exposes yet.
   */
  paymentFailed: boolean;
  /** When it was first refunded, in full or in part, or disputed; null if it was not. */
  reversedAt: number | null;
  /** The period its subscription line covers; null when it has none. */
  subscriptionLine: { start: number; end: number } | null;
}

/**
 * A change of plan or interval the subscription has scheduled for the end of its current period
 * (ADR 0068): a downgrade, or a change between monthly and annual billing.
 */
export interface ScheduledPlanChange {
  /** The configured price it moves to. */
  priceId: string;
  /** When it takes effect, in milliseconds since the Unix epoch: the current period's end. */
  at: number;
}

/**
 * A subscription as the processor holds it now, read back on every verified event about it
 * (ADR 0068): events are not ordered, so their payloads are never applied.
 */
export interface SubscriptionState extends OrganizationSubscription {
  /**
   * For its admins to see; entitlements follow its invoices and `collectionHalted`. `incomplete`:
   * its first invoice awaits payment (a renewal's or a pending upgrade's leaves it `active`);
   * `payment_due`: a renewal's payment failed and is retried; `unpaid`: the retries are over and
   * the subscription stays, unpaid; `paused`: it is paused; `ended`: it will not renew or charge again. `endedAt` is set exactly when it has
   * ended; a state that has `endedAt` is recorded as ended whatever its status, and one that is
   * `ended` with no `endedAt` is thrown, recording nothing.
   */
  status: "active" | "incomplete" | "payment_due" | "unpaid" | "paused" | "ended";
  /**
   * Whether it is unpaid or paused, or its collection is paused, so true whenever `status` is
   * `unpaid` or `paused`: a renewal awaiting payment stops
   * lending from the first read of it, which the control plane records for that invoice, since
   * the processor does not timestamp it (ADR 0068).
   */
  collectionHalted: boolean;
  /** The price it is on now. */
  priceId: string;
  /** Its billing cycle anchor, as the processor reports it after any reset. */
  billingCycleAnchor: number;
  /**
   * When it started, in milliseconds since the Unix epoch: never after its anchor or its end, and
   * moved by no change of plan or interval, unlike the anchor.
   */
  startedAt: number;
  /** When the current period ends, in milliseconds since the Unix epoch; null once ended. */
  renewsAt: number | null;
  /** Whether it was cancelled in the portal, to end at renewal. */
  endsAtRenewal: boolean;
  /** When it ended, at once or at the end of its period; null while it has not. */
  endedAt: number | null;
  /** Every invoice of it, paid or not. */
  invoices: readonly SubscriptionInvoice[];
  /**
   * The plan change it has scheduled for the end of its period, if any; absent is read as none.
   * It changes no entitlement: the period it starts is paid by its own invoice.
   */
  scheduledChange?: ScheduledPlanChange | null;
}

/** The processor's preview of an immediate upgrade (ADR 0068): the prorated amount due now. */
export interface SubscriptionUpgradePreview {
  fromPriceId: string;
  toPriceId: string;
  amountDueCents: number;
  currency: "usd";
  /**
   * The proration instant, in milliseconds since the Unix epoch, which confirming the upgrade uses
   * unchanged.
   */
  prorationAt: number;
}

/** An upgrade preview as core records it, for the organization admin who asked for it to confirm. */
export interface SubscriptionUpgradeQuote extends SubscriptionUpgradePreview {
  /**
   * Core's ID of the quote, which the processor takes as the idempotency key of the upgrade: a
   * confirmation whose outcome is unknown is tried again with it.
   */
  quoteId: string;
  organizationId: string;
  subscriptionId: string;
  /** The admin who asked for it; only they confirm it. Null once that user is deleted. */
  userId: string | null;
  /** Milliseconds since the Unix epoch, within a day; it can no longer be confirmed from then on. */
  expiresAt: number;
}

export type SubscriptionUpgradeOutcome =
  /**
   * The quote no longer holds: the subscription is not the quote's organization's or not on its
   * plan, has ended, or has renewed since it was priced; nothing changed.
   */
  | { status: "stale" }
  /**
   * Submitted and invoiced now. The old plan stays in force until the invoice is paid, and the
   * allowance rises only once a verified event shows it paid.
   */
  | {
      status: "submitted";
      invoiceId: string;
      paymentStatus: "paid" | "pending";
      /** Where the admin completes a payment that needs them; null when none does. */
      paymentUrl: string | null;
    }
  /** The processor refused it; nothing changed. */
  | { status: "refused" }
  /** The processor could not be reached or did not answer: it may have changed. */
  | { status: "unknown" };

/** What one subscription Checkout sells: a plan, to one organization, as its reservation says. */
export interface SubscriptionCheckoutOrder {
  reservation: SubscriptionCheckoutReservation;
  /** Where the processor sends the buyer after paying. */
  successUrl: string;
  /** Where the processor sends the buyer who leaves without paying. */
  cancelUrl: string;
}

/**
 * What expiring a subscription Checkout did (ADR 0068, amendment of 2026-12-07): `expired` once
 * the processor confirms it can no longer be paid, also when it had expired already; `completed`
 * when it was paid, or its payment is under way, before it could be expired; `unknown` when the
 * processor did not answer so, and it may still be paid.
 */
export type SubscriptionCheckoutExpiry =
  { status: "expired" } | { status: "completed" } | { status: "unknown" };

/** What scheduling a plan change did (ADR 0068). */
export type PlanChangeOutcome =
  /** Scheduled for the end of the current period, by the processor's schedule `scheduleId`. */
  | { status: "scheduled"; scheduleId: string; change: ScheduledPlanChange }
  /** The processor refused it; nothing changed. */
  | { status: "refused" }
  /** The processor could not be reached or did not answer: it may have changed. */
  | { status: "unknown" };

/** What cancelling a scheduled plan change did. */
export type PlanChangeCancelOutcome =
  /** The scheduled change is cancelled; the subscription renews on its current plan. */
  | { status: "cancelled" }
  /** No change was scheduled; nothing changed. */
  | { status: "none" }
  | { status: "refused" }
  | { status: "unknown" };

/** A hosted page the processor created, or why none was. */
export type HostedPageOutcome =
  | { status: "created"; id: string; url: string }
  /** The processor refused; nothing was created. */
  | { status: "refused" }
  /** The processor could not be reached or did not answer: it may have created one. */
  | { status: "unknown" };

/**
 * A payment processor that also sells subscriptions, through the same webhook. Every call is
 * exactly one attempt, never retried by the implementation. Reads throw when the processor cannot
 * be reached.
 */
export interface SubscriptionProcessor extends PaymentProcessor {
  /** The plans on offer, from the processor's configuration. */
  plans(): Promise<readonly SubscriptionPlan[]>;
  /**
   * Starts a hosted Checkout for an organization's subscription, without a trial or promotion
   * code, writing the organization on the subscription it creates and keyed by the attempt.
   */
  createSubscriptionCheckout(order: SubscriptionCheckoutOrder): Promise<HostedPageOutcome>;
  /** The URL of a Checkout that is still open, so its admin can return to it; null once it is not. */
  openCheckoutUrl(checkoutId: string): Promise<string | null>;
  /**
   * Expires a subscription Checkout so that it can no longer be paid, and says whether it was
   * paid first: calling it again answers the same, so it is safe after an unknown answer. Unlike
   * `expireCheckout`, which only needs a credit-pack checkout to be no longer payable, a plan's
   * Checkout paid first must start no other (ADR 0068, amendment of 2026-12-07).
   */
  expireSubscriptionCheckout(checkoutId: string): Promise<SubscriptionCheckoutExpiry>;
  /**
   * The subscription's state, or null when it is not one this service created in the
   * installation's mode (test or live); the organization is the one written on it at Checkout.
   * Null is final, as the event is then acknowledged: a read that fails or may be incomplete
   * throws, and the event is sent again. Its customer is the subscription's own, as the processor
   * holds it, which core records and does not check further.
   */
  subscriptionState(subscriptionId: string): Promise<SubscriptionState | null>;
  /** Previews moving the subscription to a configured price of a higher amount; null when the price is not one. */
  previewUpgrade(
    subscription: OrganizationSubscription,
    toPriceId: string,
  ): Promise<SubscriptionUpgradePreview | null>;
  /**
   * Upgrades the quote's subscription as the quote says, prorated at its instant, keyed by its ID:
   * a call again with the quote answers as the first did. `refused` while a plan change is
   * scheduled, which the admin cancels first, or while an invoice awaits payment, a renewal's
   * included; `stale` or `refused` once the subscription has ended, and `stale` for a quote made in
   * a period that has since renewed (ADR 0068).
   */
  confirmUpgrade(quote: SubscriptionUpgradeQuote): Promise<SubscriptionUpgradeOutcome>;
  /**
   * Schedules a move to a configured price at the end of the current subscription period, keeping
   * the billing cycle anchor until then (ADR 0068: a downgrade or a change of interval, never
   * applied at once). It replaces a change already scheduled; scheduling the change that is
   * scheduled answers it again. `refused` for a subscription that has ended or ends at renewal,
   * for its own price, for a price that is not configured, and while an upgrade awaits payment,
   * which the change would undo; a renewal's invoice awaiting payment does not refuse it.
   */
  schedulePlanChange(
    subscription: OrganizationSubscription,
    toPriceId: string,
  ): Promise<PlanChangeOutcome>;
  /** Cancels the plan change the subscription has scheduled, so it renews on its current plan. */
  cancelScheduledPlanChange(
    subscription: OrganizationSubscription,
  ): Promise<PlanChangeCancelOutcome>;
  /**
   * Opens the customer portal, where the admin changes payment methods, reads invoices, and
   * cancels at the end of the subscription period. Its plan switching is off (ADR 0068): plan
   * changes are the billing actions' upgrade and scheduled change.
   */
  createPortalSession(
    subscription: OrganizationSubscription,
    returnUrl: string,
  ): Promise<HostedPageOutcome>;
  /**
   * Cancels at once a subscription that the store refused as an organization's second one (ADR
   * 0068), and refunds in full every invoice of it that was paid, keyed by its subscription ID:
   * resolves once it is cancelled and refunded, also when it already was, so the call is repeated
   * on every event about it; throws otherwise, and the event is sent again.
   */
  cancelSecondSubscription(subscriptionId: string): Promise<void>;
}

/**
 * The control plane's billing records of organizations (ADR 0068). Organizations and their admins
 * are control-plane rows of their own; core resolves the organization from an organization
 * admin's scope or from the processor's verified state before it calls this. It holds no processor
 * credential and no hosted page's URL.
 */
export interface OrganizationBillingStore {
  /**
   * The organization's subscription in force: one that has neither ended nor been refused as a
   * second one; null when it has none.
   */
  subscriptionOf(organizationId: string): Promise<OrganizationSubscription | null>;
  /**
   * Reserves the organization's Checkout, in one write with the checks that it has no
   * subscription in force and no reservation that has not expired at `now`. Reserving again with
   * the pending reservation's attempt answers `pending` with it.
   */
  reserveCheckout(
    reservation: Omit<SubscriptionCheckoutReservation, "checkoutId">,
    now: number,
  ): Promise<CheckoutReservationOutcome>;
  /** Records the processor's Checkout on the reservation; `gone` when it is no longer there. */
  recordCheckoutId(
    organizationId: string,
    attemptId: string,
    checkoutId: string,
  ): Promise<"recorded" | "gone">;
  /**
   * Deletes a reservation whose Checkout the processor refused, so the admin can try again. One
   * with a `checkoutId` is kept until it expires: its Checkout can still be paid.
   */
  releaseRefusedCheckout(organizationId: string, attemptId: string): Promise<void>;
  /**
   * Deletes the attempt's reservation once the processor has confirmed its Checkout expired, so
   * another can be reserved before the reservation's own expiry (ADR 0068, amendment of
   * 2026-12-07). Another attempt's reservation is kept, and so is one with no `checkoutId`: no
   * processor confirmed the expiry of a Checkout it was never named.
   */
  releaseExpiredCheckout(organizationId: string, attemptId: string): Promise<void>;
  /**
   * Records a price's terms when the control plane first offers it (ADR 0068): `recorded`, or
   * `unchanged` when the same terms are recorded already. A price recorded with other terms keeps
   * them and answers `conflict`: a subscription's allowance uses the first record, so a price
   * whose terms moved grants as it was sold.
   */
  recordPrice(
    plan: SubscriptionPlan,
    recordedAt: number,
  ): Promise<"recorded" | "unchanged" | "conflict">;
  /**
   * Records a subscription's state, the one read back from the processor at `readAt`, in one
   * write, with its invoices. Times only move one way, so a late or repeated read changes no
   * allowance it computes: an invoice's paid, uncollectible, and void times are never taken back,
   * its first refund or dispute time is kept, and so are, for an invoice read awaiting payment,
   * its lending window's end and the first read of the subscription as halted; the
   * subscription's end is never taken back. What a read replaces (status, price, anchor, renewal,
   * an invoice's price, status, and line) is written only by a read no older than the last one
   * recorded, so reads that finish out of order keep the newer; a failed payment attempt, once
   * read, stays. A refund or dispute reaches the store this way too, as a fact of its invoice.
   * The state ends a pending reservation of the organization only while the subscription is in
   * force; the claim of an upgrade whose price the subscription is now on ends. The
   * organization's first paid invoice of a recorded price clears the operator's allowance (ADR
   * 0068), once, recording the change at that invoice's paid time. `second_subscription`,
   * recording nothing of it, when the organization has another subscription that has neither
   * ended nor been refused, and this one has not ended or ended after that one started (one
   * charged and cancelled before its first event was processed is refused too; one first read
   * after the other has ended, or that ended at or before the other started, is not), and again
   * for every later event about it: the caller cancels and refunds it, idempotently by its
   * subscription ID. A subscription's start is the earliest any read of it gave.
   * `recorded` says `firstPaid` when this write recorded the organization's first paid invoice,
   * the one that clears the operator's allowance: true for exactly one write per organization,
   * however many reads record that invoice, at once or again (ADR 0080).
   * `unknown_organization`, recording nothing, when no organization has the state's
   * `organizationId` (ADR 0068), and again for every later event about it. Throws, recording
   * nothing, for a subscription recorded for another organization. After `recorded` or
   * `second_subscription` the caller pushes the organization's allowance, also when nothing
   * changed, so a push lost after the write is made when the event is sent again.
   */
  recordSubscriptionState(
    state: SubscriptionState,
    read: {
      /** When the processor was read, in milliseconds since the Unix epoch. */
      readAt: number;
      /**
       * The configured lending window (`lendingWindowOf`), recorded for an invoice from its
       * subscription period's start when it is first read awaiting payment, and kept.
       */
      lendingWindow: number;
    },
  ): Promise<
    | { outcome: "recorded"; firstPaid: boolean }
    | { outcome: "second_subscription" }
    | { outcome: "unknown_organization" }
  >;
  /**
   * Marks a mail about one of the organization's invoices as sent, once (ADR 0068): `true` for the
   * first call, which sends it, `false` once it is marked or when the invoice is not one of the
   * organization's.
   */
  markInvoiceMail(
    organizationId: string,
    invoiceId: string,
    mail: "payment_failed" | "lending_ended",
    at: number,
  ): Promise<boolean>;
  /**
   * Takes back the mark `markInvoiceMail` set at `at`, when the mail it marked reached no admin, so
   * a later read sends it; nothing once the mark is another's, or for another organization's invoice.
   */
  releaseInvoiceMail(
    organizationId: string,
    invoiceId: string,
    mail: "payment_failed" | "lending_ended",
    at: number,
  ): Promise<void>;
  /** Stores the quote before the processor is asked to upgrade (ADR 0068); a repeat changes nothing. */
  recordUpgradeQuote(quote: SubscriptionUpgradeQuote): Promise<void>;
  /**
   * Records the invoice the processor returned for the quote's upgrade, also on a retry, which
   * makes it that upgrade's invoice: its emails are prorated from the quote's instant, and it is
   * never a base. Recorded, the organization's allowance push is due at once, in the same write,
   * since the event that recorded the invoice paid may have pushed before it counted as the
   * upgrade's; the push version moves by one too, so a push whose version was taken before the
   * record does not clear that. `conflict` when the quote or the invoice is recorded with
   * another, or the invoice is recorded for another subscription or with a line that starts
   * before the quote's instant, as a creation or renewal invoice does; `not_found` when the
   * organization has no such quote.
   */
  recordUpgradeInvoice(
    organizationId: string,
    quoteId: string,
    invoiceId: string,
  ): Promise<"recorded" | "conflict" | "not_found">;
  /**
   * The quote for its own admin to confirm, if it has not expired at `now` and no other quote of
   * the organization is claimed: claiming it is one write, and claiming the same quote again
   * answers it again, so a confirmation with an unknown outcome is tried again with it. A claim
   * ends when the quote expires, when `releaseUpgradeQuote` releases it, or when a recorded
   * state shows the subscription on its price; a submitted upgrade whose invoice awaits payment
   * keeps it, since the subscription stays on the old price until then. `used` once the quote's
   * invoice is recorded: it is never confirmed again. `expired` also once the quote is stale: the
   * subscription is no longer on its from price, or an upgrade priced at or after it was
   * invoiced, so its proration would count again what that upgrade added.
   *
   * A quote whose confirmation was attempted (`markUpgradeAttempted`) and whose invoice is not
   * recorded is claimed again by its admin, `attempted: true`, for `UPGRADE_RETRY_WINDOW_MS` from
   * the attempt, also once it expired, once the subscription moved off its from price (as a paid
   * upgrade moves it), and while another quote is claimed: the processor may have upgraded, and
   * only confirming it again, keyed by the quote, answers the invoice to record. A quote priced
   * before an invoiced upgrade stays `expired`.
   */
  claimUpgradeQuote(
    organizationId: string,
    quoteId: string,
    userId: string,
    now: number,
  ): Promise<
    | { outcome: "claimed"; quote: SubscriptionUpgradeQuote; attempted?: true }
    | { outcome: "not_found" | "expired" | "used" | "another_in_progress" }
  >;
  /**
   * Records that the quote's confirmation is being sent to the processor, at `now`, once: from
   * then on its outcome may be an upgrade, so `claimUpgradeQuote` lets its admin confirm it again.
   */
  markUpgradeAttempted(organizationId: string, quoteId: string, now: number): Promise<void>;
  /** Ends the claim of a quote whose confirmation was refused or stale, so another can be confirmed. */
  releaseUpgradeQuote(organizationId: string, quoteId: string): Promise<void>;
  /** Records a billing action in the organization's history, once by its ID. */
  recordBillingAction(entry: BillingHistoryEntry): Promise<void>;
  /** The organization's latest `limit` billing history entries, newest first. */
  billingHistoryOf(organizationId: string, limit: number): Promise<BillingHistoryEntry[]>;
  /**
   * What the control plane recorded of the organization's billing, read at once, for its admins
   * to see and for the billing actions' checks (ADR 0068); null when the organization does not
   * exist.
   */
  billingRecordOf(organizationId: string): Promise<OrganizationBillingRecord | null>;
}

/** An invoice of a subscription as the control plane recorded it, for the billing actions. */
export interface RecordedInvoice {
  invoiceId: string;
  priceId: string;
  status: SubscriptionInvoice["status"];
  /** Whether a payment attempt on it failed. */
  paymentFailed: boolean;
  subscriptionLine: { start: number; end: number } | null;
  /** The end of its lending window, recorded when it was first read awaiting payment; else null. */
  lendingWindowEnd: number | null;
  /** Whether it is recorded as an upgrade quote's invoice. */
  upgrade: boolean;
}

/** A subscription as the control plane recorded it from its latest read. */
export interface RecordedSubscription extends OrganizationSubscription {
  status: SubscriptionState["status"];
  priceId: string;
  /** The terms recorded for its price; null when its price has no record. */
  plan: SubscriptionPlan | null;
  renewsAt: number | null;
  endsAtRenewal: boolean;
  endedAt: number | null;
  scheduledChange: (ScheduledPlanChange & { plan: SubscriptionPlan | null }) | null;
  /** Its invoices, oldest line first. */
  invoices: RecordedInvoice[];
}

/** What the control plane recorded of an organization's billing (ADR 0068). */
export interface OrganizationBillingRecord {
  organizationId: string;
  /** How many workspaces it has; none once the last is purged, and it is still billed. */
  workspaceCount: number;
  /**
   * Its latest subscription not refused as a second one: the one in force, else the one that
   * ended last; null when it never had one.
   */
  subscription: RecordedSubscription | null;
  /**
   * Its Checkout reservation, while it holds one (ADR 0068): its expiry, in milliseconds since
   * the Unix epoch, and its plan; null when it holds none. One that has expired no longer blocks
   * another.
   */
  pendingCheckout: {
    expiresAt: number;
    /** The plan of its price; null when that price is not on record. */
    plan: SubscriptionPlan | null;
  } | null;
}

/**
 * A billing action an organization admin took (ADR 0068), with the processor's reference it
 * created or named, such as a Checkout, an invoice, or a schedule, and never a credential.
 */
export interface BillingHistoryEntry {
  id: string;
  organizationId: string;
  /** The admin who took it; null once that user is deleted. */
  userId: string | null;
  action:
    | "checkout_started"
    | "upgrade_confirmed"
    | "plan_change_scheduled"
    | "plan_change_cancelled"
    | "portal_opened";
  reference: string | null;
  /** Milliseconds since the Unix epoch. */
  at: number;
}

/**
 * What the organization's billing mail needs (ADR 0068): its admins' verified addresses, the
 * mailer, the dashboard's origin for the billing page's link, and the operator alerts told of a
 * billing mail that had no admin to reach, or did not reach one.
 */
export interface BillingNotices {
  controlStore: Pick<ControlStore, "organizationAdminAddressesOf">;
  mailer: SystemMailer;
  appOrigin: string;
  alerts: ControlPlaneAlerts;
}

/**
 * How an installation sells subscriptions, or that it sells none. A value rather than null, so a
 * composition root states the choice and the default is named.
 */
export type OrganizationBilling =
  | { available: false }
  | {
      available: true;
      /**
       * Reads every event of the payment webhook, credit purchases included: a root that also sells
       * credits passes the same processor in its credit sales.
       */
      processor: SubscriptionProcessor;
      store: OrganizationBillingStore;
      /** The dashboard's origin, where the processor sends the admin back. */
      returnOrigin: string;
      /**
       * The configured lending window of a renewal awaiting payment (`lendingWindowOf`), in
       * milliseconds, recorded with each invoice first read awaiting payment.
       */
      lendingWindow: number;
      /**
       * The control plane's budget sources and the organizations' budgets, to which every verified
       * event pushes the organization's allowance: subscriptions are sold only where what they
       * entitle can be pushed, as credits are only where they can be granted. The upgrade
       * preview computes its emails from the same subscription facts, with the grant's own
       * function.
       */
      budgetSources: BudgetSourceStore;
      budget: WorkspaceBudgetControl;
      /** Mails the organization's admins about a renewal whose payment fails (ADR 0068). */
      notices: BillingNotices;
    };

/**
 * How long after its attempt an upgrade's confirmation can be tried again: within the 24 hours a
 * processor such as Stripe keeps an idempotency key, so the retry finds the first outcome.
 */
export const UPGRADE_RETRY_WINDOW_MS = 23 * 60 * 60_000;

/** The default: sells no subscription, so every billing action answers `payments_unavailable`. */
export const noOrganizationBilling: OrganizationBilling = { available: false };
