// SPDX-License-Identifier: AGPL-3.0-only
import { countFunnelStep, type FunnelCounts } from "../extensions/funnel-counts";
import type { OrganizationBilling, SubscriptionState } from "../extensions/organization-billing";
import { logError, logWarning } from "../log";
import type { Clock } from "../ports";
import { pushOrganizationAllowance } from "../budget/sources";
import { notifyRenewal } from "./notices";

// Subscription reconciliation (ADR 0068, "Entitlements change only through verified payment
// events"): the processor's state of the subscription is read back, never the event's payload, as
// events are not ordered. The read's time is taken before the read and the store keeps the newer
// read, so a repeated or reordered event changes nothing beyond what its read gives, and no event
// ID is recorded.

/** An installation that sells subscriptions. */
export type SubscriptionBilling = Extract<OrganizationBilling, { available: true }>;

export type SubscriptionReconciliation =
  /** Recorded, and the organization's allowance pushed. */
  | { outcome: "reconciled" }
  /** Refused as the organization's second subscription: cancelled and refunded, granting nothing. */
  | { outcome: "second_subscription" }
  /**
   * Not a subscription this service created in the installation's mode, or one naming an
   * organization this installation does not have: nothing recorded.
   */
  | { outcome: "unattributed" }
  /** The processor could not be read, or did not cancel a second subscription: sent again later. */
  | { outcome: "processor_failed" };

/** Whether `t` is a time in milliseconds: from 2001 to 5138, so a time in seconds is caught. */
const isEpochMillis = (t: number) => Number.isSafeInteger(t) && t > 1e12 && t < 1e14;

/**
 * The state as the control plane records it, or throws when the processor's reading of it breaks
 * the processor-neutral contract of `SubscriptionState`: it is about another subscription or names
 * no organization, it is `ended` with no `endedAt`, a time is not in milliseconds, or its start is
 * after its anchor or its end. A state with an `endedAt` is recorded as ended whatever its
 * status, and one that is unpaid or paused as halted.
 */
export function recordableSubscriptionState(
  state: SubscriptionState,
  subscriptionId: string,
): SubscriptionState {
  const fail = (why: string): never => {
    throw new TypeError(`subscription ${subscriptionId} was read with ${why}`);
  };
  if (state.subscriptionId !== subscriptionId) fail("another subscription's ID");
  if (state.organizationId === "") fail("no organization");
  if (state.status === "ended" && state.endedAt === null) fail("the status ended and no end time");
  const times = [
    state.billingCycleAnchor,
    state.startedAt,
    state.renewsAt,
    state.endedAt,
    ...state.invoices.flatMap((i) => [
      i.paidAt,
      i.markedUncollectibleAt,
      i.voidedAt,
      i.reversedAt,
      i.subscriptionLine?.start ?? null,
      i.subscriptionLine?.end ?? null,
    ]),
  ];
  if (times.some((t) => t !== null && !isEpochMillis(t))) fail("a time not in milliseconds");
  // No change moves a start later than the anchor or the end: one that is later would keep a
  // second subscription from being refused (ADR 0068).
  if (state.startedAt > state.billingCycleAnchor) fail("a start after its anchor");
  if (state.endedAt !== null && state.startedAt > state.endedAt) fail("a start after its end");
  if (
    state.invoices.some(
      (i) => i.subscriptionLine !== null && i.subscriptionLine.start >= i.subscriptionLine.end,
    )
  ) {
    fail("an invoice line that does not end after it starts");
  }
  return {
    ...state,
    status: state.endedAt === null ? state.status : "ended",
    collectionHalted:
      state.collectionHalted || state.status === "unpaid" || state.status === "paused",
  };
}

/**
 * Reconciles the subscription a verified event names. Answers `unattributed`, recording nothing,
 * for one naming an organization this installation does not have. Throws when its state breaks
 * the contract, when the store refuses it (a subscription recorded for another organization, which
 * records nothing), or when the allowance cannot be pushed; the caller logs it and answers the event
 * as failed, so the processor sends it again.
 */
export async function reconcileSubscription(
  billing: SubscriptionBilling,
  clock: Clock,
  subscriptionId: string,
  funnelCounts: FunnelCounts,
): Promise<SubscriptionReconciliation> {
  // Taken before the read, so of two reads the one that started later is recorded as the newer.
  const readAt = clock.now();
  let read: SubscriptionState | null;
  try {
    read = await billing.processor.subscriptionState(subscriptionId);
  } catch (error) {
    logError(`subscription ${subscriptionId} could not be read from the payment processor`, error);
    return { outcome: "processor_failed" };
  }
  if (read === null) {
    logError(
      `subscription ${subscriptionId} is not one this service created in this mode; nothing was recorded`,
    );
    return { outcome: "unattributed" };
  }
  const state = recordableSubscriptionState(read, subscriptionId);
  const { organizationId } = state;
  const recorded = await billing.store.recordSubscriptionState(state, {
    readAt,
    lendingWindow: billing.lendingWindow,
  });
  const { outcome } = recorded;
  // The organization's first paid invoice, which the store reports to one write only, so an event
  // sent again after a failure below counts nothing more (ADR 0080).
  if (recorded.outcome === "recorded" && recorded.firstPaid) {
    countFunnelStep(funnelCounts, "subscription_active", clock.now());
  }
  if (outcome === "unknown_organization") {
    // The log leaves out the organization's ID: it is processor metadata this installation did
    // not write. Acknowledged (ADR 0068, amendment of 2026-11-29), and expected, as after a reset
    // of this installation, so a warning (ADR 0032, amendment of 2026-12-06).
    logWarning(
      `subscription ${subscriptionId} names an organization this installation does not have; nothing was recorded`,
    );
    return { outcome: "unattributed" };
  }
  if (outcome === "second_subscription") {
    try {
      await billing.processor.cancelSecondSubscription(subscriptionId);
    } catch (error) {
      logError(
        `the second subscription ${subscriptionId} of organization ${organizationId} was not cancelled and refunded`,
        error,
      );
      return { outcome: "processor_failed" };
    }
  }
  const at = clock.now();
  const pushed = await pushOrganizationAllowance(
    billing.budgetSources,
    billing.budget,
    organizationId,
    at,
  );
  if (pushed === null) throw new Error(`organization ${organizationId} does not exist`);
  // After the push, from the sources it read, for a subscription recorded, never a refused one:
  // the mails about a renewal whose payment fails (ADR 0068), each once per invoice. A mail that
  // fails is logged and never fails the event; one that reached no admin is sent at a later read.
  if (outcome === "recorded") {
    const failedOpen = new Set(
      state.invoices.filter((i) => i.status === "open" && i.paymentFailed).map((i) => i.invoiceId),
    );
    await notifyRenewal(
      billing.notices,
      billing.store,
      organizationId,
      pushed.sources.subscription,
      at,
      failedOpen,
    );
  }
  return { outcome: outcome === "recorded" ? "reconciled" : outcome };
}
