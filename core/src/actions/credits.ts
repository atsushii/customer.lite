// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { ORGANIZATION_HEADER } from "../auth";
import { purchaseGrantKey } from "../budget/rules";
import { CREDIT_GRANT_VALIDITY_MS } from "../budget/sources";
import { creditsVoidedBy } from "../billing/credit-voids";
import { reconcileSubscription } from "../billing/subscription-reconciliation";
import { recordCheckout } from "../credit-checkouts";
import {
  controlPlaneAlert,
  raiseControlPlaneAlert,
  type ControlPlaneAlertCondition,
} from "../extensions/control-plane-alerts";
import type { CreditPurchase, PaymentProcessor } from "../extensions/payments";
import { logError, logWarning } from "../log";
import {
  ActionError,
  defineApiAction,
  defineEndpointAction,
  type ActionDeps,
  type ApiActionDeps,
} from "./define";
import {
  creditPurchaseCheck,
  MAX_PACKS_PER_CHECKOUT,
  type CreditSalesOnOffer,
} from "./credit-pack";
import { endpointError, internalErrorBody } from "./error-body";
import { organizationBillingPage } from "./organization-billing";

// Buying credit packs (ADR 0063) through the payments extension point: an organization admin's
// checkout, and the processor's webhook that grants what was paid for to the organization, whose
// workspaces all draw on it (ADR 0068, amendment of 2026-11-29). Both answer as if nothing were
// sold where the installation has no processor, the default; where its processor sells no packs,
// only the checkout does. Credits only top up a plan: where the installation requires a paid
// period, as the managed service does, an organization in none buys no pack (ADR 0076, amendment
// of 2026-12-06).

/** The dashboard's query parameter that tells it how the buyer came back from the checkout. */
const RETURN_PARAMETER = "credits";

/**
 * The sales of an organization that may buy credits now, else the refusal: `payments_unavailable`
 * where the installation sells none; `subscription_required` where it requires a paid period the
 * organization is in none of (ADR 0076, amendment of 2026-12-06); `conflict` with no open
 * workspace; and an internal error while either cannot be read, so no pack is sold then.
 */
async function salesFor(deps: ApiActionDeps, organizationId: string): Promise<CreditSalesOnOffer> {
  const check = await creditPurchaseCheck(deps, organizationId);
  switch (check.outcome) {
    case "sells":
      return check.sales;
    case "payments_unavailable":
      throw new ActionError("payments_unavailable", check.reason);
    case "subscription_required":
      throw new ActionError(
        "subscription_required",
        "credits only top up a plan, and this organization has no paid subscription in force: subscribe under Billing in the dashboard first; nothing was charged",
      );
    case "unavailable":
      throw new Error("whether the organization may buy credits could not be read");
    case "no_open_workspace":
      throw noOpenWorkspace();
  }
}

function noOpenWorkspace(): ActionError {
  return new ActionError(
    "conflict",
    "the organization has no open workspace, so it buys no credits; nothing was charged",
  );
}

export const creditsCheckout = defineApiAction({
  kind: "api",
  name: "credits.checkout",
  description:
    `Start buying credit packs for the organization the ${ORGANIZATION_HEADER} header selects: ` +
    "answers the URL of the payment processor's hosted checkout, where a person pays. A credit " +
    "lets any workspace of the organization send one email beyond its plan's allowance until it " +
    "expires. Nothing is charged until the person pays there, and a checkout left unpaid " +
    "expires; each call starts a new one. The credits are granted to the organization once the " +
    "processor reports the payment. Only a signed-in admin of the organization reaches it; an " +
    "admin of one of its workspaces does not. An installation that sells no credits answers " +
    "payments_unavailable. Credits only top up a plan: where the installation requires a paid " +
    "subscription, as the managed service does, it answers subscription_required while the " +
    "organization has none in a paid period. An organization with no open workspace is refused " +
    "with conflict.",
  method: "POST",
  path: "/api/organization/credits/checkout",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "payments_unavailable",
    "subscription_required",
    "payment_processor_failed",
  ],
  input: z.strictObject({
    packs: z
      .number()
      .int()
      .min(1)
      .max(MAX_PACKS_PER_CHECKOUT)
      .default(1)
      .describe(`How many packs to buy, from 1 to ${MAX_PACKS_PER_CHECKOUT}; 1 when omitted.`),
  }),
  output: z.object({
    url: z.string().describe("The hosted checkout, to open in a browser."),
    packs: z.number().int().describe("How many packs the checkout sells."),
    credits: z.number().int().describe("The credits granted once it is paid."),
  }),
  example: { packs: 1 },
  handler: async ({ scope, deps }, input) => {
    // Checked first, so no checkout is started for an organization that may not buy; the record
    // below checks the open workspace again, atomically, against a close meanwhile.
    const sales = await salesFor(deps, scope.organizationId);
    const credits = input.packs * sales.packCredits;
    const back = (outcome: string) =>
      organizationBillingPage(sales.returnOrigin, scope.organizationId, {
        [RETURN_PARAMETER]: outcome,
      });
    const order = {
      organizationId: scope.organizationId,
      packs: input.packs,
      credits,
      successUrl: back("purchased"),
      cancelUrl: back("canceled"),
    };
    const checkout = await sales.processor.createCheckout(order).catch((error: unknown) => {
      logError(`checkout for organization ${scope.organizationId} threw`, error);
      return { status: "failed" } as const;
    });
    const failed = new ActionError(
      "payment_processor_failed",
      "the payment processor did not start a checkout; nothing was charged, try again later",
    );
    if (checkout.status === "failed") throw failed;
    // Recorded so that closing the organization's last open workspace expires it (ADR 0064,
    // amendment of 2026-11-28); one that cannot be recorded is expired and not sold.
    // With what it sells, which its payment grants (ADR 0068, amendment of 2026-12-06).
    const recorded = await recordCheckout(sales, {
      processor: sales.processor.name,
      checkoutId: checkout.checkoutId,
      organizationId: scope.organizationId,
      packs: input.packs,
      credits,
      expiresAt: checkout.expiresAt,
    });
    if (recorded === "organization_unavailable") throw noOpenWorkspace();
    if (recorded === "failed") throw failed;
    return { url: checkout.url, packs: input.packs, credits };
  },
});

/** Whether a purchase's packs and time can be granted: a positive whole number, at a time in milliseconds. */
function isGrantable(purchase: CreditPurchase): boolean {
  return (
    Number.isSafeInteger(purchase.packs) &&
    purchase.packs > 0 &&
    Number.isSafeInteger(purchase.paidAt) &&
    // Between 2001 and 5138 in milliseconds: a time in seconds would write a grant that has
    // already expired, and one in microseconds a grant that never does.
    purchase.paidAt > 1e12 &&
    purchase.paidAt < 1e14
  );
}

export const paymentEventsReceive = defineEndpointAction({
  kind: "endpoint",
  name: "paymentEvents.receive",
  description:
    "Receives the payment processor's events. Verified before parsing; a completed credit purchase " +
    "is read back from the processor and grants the credits this installation recorded for its " +
    "checkout to the organization the checkout was started for, once per checkout however often " +
    "the processor sends it; a payment of no recorded checkout, or for other packs, grants nothing, " +
    "is acknowledged, and alerts the operator. Where credits cannot be granted yet, it answers 503, so the " +
    "processor sends the event again later. An event about a subscription reads the subscription " +
    "back from the processor, records it for its organization, and pushes that organization's " +
    "allowance; an event that cannot be read or recorded fails, so the processor sends it again, " +
    "except one naming an organization this installation does not have, which is acknowledged. " +
    "A refund or dispute of a credit purchase's payment, read back from the processor, voids the " +
    "unused credits of its grant in the organization the grant records: all of them for a refund " +
    "in full or a dispute open or lost, the refunded share for a partial refund. Credits already " +
    "used are not reclaimed, voided credits are never restored, and the operator is alerted.",
  method: "POST",
  path: "/payment-events/:processor",
  auth: "payment_signature",
  handler: async ({ deps, params }, request) => {
    const processor = paymentProcessorNamed(deps, params.processor);
    if (processor === null) return endpointError("not_found", "unknown payment processor");
    const webhook = await processor.readWebhook(request);
    if (webhook.kind === "refused") return endpointError("unauthorized", "invalid signature");
    if (webhook.kind === "ignored") return { status: 200, body: { outcome: "ignored" } };
    if (webhook.kind === "subscription_changed") {
      return reconcileSubscriptionEvent(deps, webhook.subscriptionId);
    }
    if (webhook.kind === "payment_reversal") {
      return voidReversedPurchase(deps, processor, webhook.paymentReference);
    }
    if (webhook.kind === "unattributed") {
      logError(
        `checkout ${webhook.checkoutId} is no paid credit order of this installation that the processor confirms; nothing was granted`,
      );
      return unattributedPurchase(deps, null);
    }
    if (webhook.kind === "legacy_workspace_order") {
      // Charged, but sold to a workspace before credits were the organization's.
      logError(
        `checkout ${webhook.checkoutId} of the ${processor.name} processor is a paid credit order of this service for workspace ${webhook.workspaceId}, from before credits were the organization's; nothing was granted, settle it by hand`,
      );
      return { status: 200, body: { outcome: "legacy_workspace_order" } };
    }
    if (!isGrantable(webhook.purchase)) {
      // The processor's reading is wrong, not the payment: failed, so the event is sent again once fixed.
      logError(
        `checkout ${webhook.purchase.checkoutId} was read with packs or a time that cannot be granted`,
      );
      return { status: 500, body: internalErrorBody };
    }
    return grantPurchase(deps, processor, webhook.purchase);
  },
});

/**
 * The processor the webhook's path names, which reads every event of it (ADR 0068: one webhook):
 * the one subscriptions are sold with, which also reads credit purchases, where the installation
 * sells subscriptions; else the installation's, which reads credit purchases also where it sells
 * no packs.
 */
function paymentProcessorNamed(
  deps: ActionDeps,
  name: string | undefined,
): PaymentProcessor | null {
  const billing = deps.organizationBilling;
  const processor = billing.available ? billing.processor : deps.creditSales?.processor;
  return processor !== undefined && processor.name === name ? processor : null;
}

/**
 * A verified event about a subscription (ADR 0068): reconciled where the installation sells
 * subscriptions. Everything but `reconciled`, `second_subscription`, and `unattributed` fails, so
 * the processor sends the event again, and nothing is entitled meanwhile.
 */
async function reconcileSubscriptionEvent(
  deps: ActionDeps,
  subscriptionId: string,
): Promise<{ status: number; body: unknown }> {
  const billing = deps.organizationBilling;
  if (!billing.available) {
    return endpointError("payments_unavailable", "this installation sells no subscriptions");
  }
  let reconciled;
  try {
    reconciled = await reconcileSubscription(
      billing,
      deps.clock,
      subscriptionId,
      deps.funnelCounts,
    );
  } catch (error) {
    logError(`subscription ${subscriptionId} was not reconciled`, error);
    return { status: 500, body: internalErrorBody };
  }
  if (reconciled.outcome === "processor_failed") {
    return endpointError(
      "payment_processor_failed",
      "the payment processor did not answer; send the event again later",
    );
  }
  return { status: 200, body: { outcome: reconciled.outcome } };
}

/**
 * A paid credit purchase that grants nothing because it is no credit order of this service:
 * acknowledged, so the processor does not send it again, and alerted, since it is either a billing
 * error the operator refunds by hand (ADR 0066) or an event forged with the webhook's secret. The
 * caller has logged it by ID (ADR 0032).
 */
async function unattributedPurchase(
  deps: ActionDeps,
  organizationId: string | null,
): Promise<{ status: number; body: unknown }> {
  if (deps.creditSales) {
    await raiseControlPlaneAlert(
      deps.creditSales.alerts,
      controlPlaneAlert("credit_purchase_unattributed", deps.clock.now(), organizationId),
    );
  }
  return { status: 200, body: { outcome: "unattributed" } };
}

/**
 * Grants a purchase from the checkout the control plane recorded for it, never from what the
 * processor's event says (ADR 0068, amendment of 2026-12-06): its organization and its credits,
 * and only for the packs it sold.
 */
async function grantPurchase(
  deps: ActionDeps,
  processor: PaymentProcessor,
  purchase: CreditPurchase,
): Promise<{ status: number; body: unknown }> {
  if (deps.creditGrants === null || !deps.creditSales) {
    return endpointError("payments_unavailable", "credits cannot be granted yet");
  }
  const checkout = await deps.creditSales.checkouts.find(processor.name, purchase.checkoutId);
  const paid = `checkout ${purchase.checkoutId} (payment ${purchase.paymentReference ?? "not given"})`;
  if (checkout === null) {
    logError(`${paid} was paid but is no checkout this installation recorded; nothing was granted`);
    return unattributedPurchase(deps, null);
  }
  if (
    checkout.packs !== purchase.packs ||
    !Number.isSafeInteger(checkout.credits) ||
    checkout.credits <= 0
  ) {
    logError(
      `${paid} for organization ${checkout.organizationId} was paid for other packs than were recorded, or was recorded without credits; nothing was granted`,
    );
    return unattributedPurchase(deps, checkout.organizationId);
  }
  const outcome = await deps.creditGrants.grant({
    organizationId: checkout.organizationId,
    amount: checkout.credits,
    grantedAt: purchase.paidAt,
    // From the payment, so a retried webhook cannot extend them.
    expiresAt: purchase.paidAt + CREDIT_GRANT_VALIDITY_MS,
    source: "purchase",
    paymentReference: purchase.paymentReference,
    idempotencyKey: purchaseGrantKey(processor.name, purchase.checkoutId),
  });
  const payment = `${paid} for organization ${checkout.organizationId}`;
  if (outcome === "organization_unavailable") {
    // Paid for an organization with no open workspace, or unknown: answered 200, so it is not
    // sent again, and no refund is issued. A payment to an organization whose workspaces are all
    // closed or purged is final; an unknown organization's is a billing error the operator
    // refunds (ADR 0066, amendment of 2026-11-28). The log names the payment for the operator to
    // look up.
    logError(
      `${payment} was not granted: organization_unavailable (no open workspace, or unknown); no refund issued (ADR 0066)`,
    );
  } else if (outcome === "conflict") {
    // Paid, and nothing granted: answered 200, so it is not sent again. A billing error, which
    // the operator refunds by hand (ADR 0066).
    logError(`${payment} was not granted: conflict`);
  } else if (purchase.paymentReference !== null) {
    // Read once the grant is recorded: a refund or dispute event handled before it found no grant
    // and changed nothing, so the reversal is read here (ADR 0063, amendment of 2026-12-09).
    const voiding = await voidReversedPurchase(deps, processor, purchase.paymentReference);
    if (voiding.status !== 200) return voiding;
  }
  return { status: 200, body: { outcome } };
}

/**
 * Voids what a refund or dispute of a credit purchase's payment takes back of its grant (ADR 0063,
 * amendment of 2026-12-09), in the organization the grant records, never one the event names: the
 * payment is read back from the processor, never taken from the event, since events are not
 * ordered, and the voided units only ever grow, so a repeated or reordered event changes nothing
 * more. A payment no grant records is acknowledged: another sale, a subscription's, or a purchase
 * not granted yet, which reads its payment back once granted.
 */
async function voidReversedPurchase(
  deps: ActionDeps,
  processor: PaymentProcessor,
  paymentReference: string,
): Promise<{ status: number; body: unknown }> {
  const grants = deps.creditGrants;
  const grant =
    grants === null ? null : await grants.purchaseGrantOf(processor.name, paymentReference);
  if (grants === null || grant === null) return { status: 200, body: { outcome: "ignored" } };
  const of = `credit grant ${grant.id}`;
  let reversal;
  try {
    reversal = await processor.paymentReversal(paymentReference);
  } catch (error) {
    logError(
      `payment ${paymentReference} of ${of} was not read back from the ${processor.name} processor`,
      error,
    );
    return endpointError(
      "payment_processor_failed",
      "the payment processor did not answer; send the event again later",
    );
  }
  if (reversal === null) {
    logError(
      `the ${processor.name} processor holds no payment ${paymentReference}, which ${of} records; nothing was voided`,
    );
    return { status: 200, body: { outcome: "unchanged" } };
  }
  const voided = creditsVoidedBy(grant.amount, reversal);
  if (voided === 0 && grant.voided === 0) return { status: 200, body: { outcome: "unchanged" } };
  // Pushed also when nothing grows, so a resent event completes a push that failed.
  const recorded = await grants.raiseVoidedUnits(grant, voided);
  const organization = `organization ${grant.organizationId}`;
  const alert = (condition: ControlPlaneAlertCondition) =>
    deps.creditSales
      ? raiseControlPlaneAlert(
          deps.creditSales.alerts,
          controlPlaneAlert(condition, deps.clock.now(), grant.organizationId),
        )
      : Promise.resolve();
  if (recorded.grew) {
    logWarning(
      `${of} of ${organization}: ${recorded.voided} of its ${grant.amount} credits are voided after a refund or dispute of payment ${paymentReference}, ${recorded.withdrawn} of them unused when voided`,
    );
    await alert("credit_grant_voided");
  }
  // Only what the payment's refunds do not account for was voided by a dispute.
  const refundedShare = creditsVoidedBy(grant.amount, { ...reversal, dispute: "none" });
  if (reversal.dispute === "won" && recorded.voided > refundedShare) {
    logWarning(
      `the dispute of payment ${paymentReference} was won after it voided ${recorded.voided - refundedShare} credits of grant ${grant.id} of ${organization}; none is restored`,
    );
    await alert("credit_dispute_won");
  }
  if (!recorded.capped) {
    // Thrown after the alert, so the surface answers 500 and the processor's resent event completes
    // the push.
    throw new Error(
      `${of}'s voided units were recorded but not pushed to its organization's budget`,
    );
  }
  return { status: 200, body: { outcome: recorded.grew ? "voided" : "unchanged" } };
}
