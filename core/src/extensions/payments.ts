// SPDX-License-Identifier: AGPL-3.0-only
// The payments extension point (ADR 0063): selling credit packs through a
// payment processor's hosted checkout, and reading the processor's signed
// webhook into a purchase. What a purchase grants is core's (billing is core
// code); the processor only takes the payment. The default is none: an
// installation without a processor, or whose processor sells no packs
// (`CreditPackSales`), sells no credits, and self-hosted
// installations have no budget and so no credits.

import type { CreditCheckoutStore, RawWebhookRequest } from "../ports";
import type { ControlPlaneAlerts } from "./control-plane-alerts";

/** What one checkout sells: packs of credits for one organization (ADR 0068, amendment of 2026-11-29). */
export interface CreditPackOrder {
  organizationId: string;
  /** How many packs. */
  packs: number;
  /**
   * The credits the order grants once paid: `packs` times the pack's size. The
   * control plane records it with the checkout, so the webhook grants what was
   * sold even if the pack's size changes in between (ADR 0068, amendment of
   * 2026-12-06).
   */
  credits: number;
  /** Where the processor sends the buyer after paying. */
  successUrl: string;
  /** Where the processor sends the buyer who leaves without paying. */
  cancelUrl: string;
}

export type CheckoutOutcome =
  | {
      status: "created";
      url: string;
      /** The processor's ID of the checkout, which the control plane records so a close can expire it. */
      checkoutId: string;
      /** When the checkout stops being payable, in milliseconds since the epoch. */
      expiresAt: number;
    }
  /** The processor refused the order or could not be reached; nothing was sold. */
  | { status: "failed" };

/**
 * What expiring a checkout did. `ended`: it can no longer be paid, because it expired now or had
 * already completed or expired. `failed`: the processor did not answer so; it may still be paid.
 */
export type CheckoutExpiryOutcome = { status: "ended" } | { status: "failed" };

/**
 * A completed payment for credits, as the processor reads it back from its own records once its
 * verified webhook names it, never from the event alone. It names no organization or credits:
 * the webhook takes both from the checkout the control plane recorded (ADR 0068, amendment of
 * 2026-12-06).
 */
export interface CreditPurchase {
  /** The processor's ID of the checkout that was paid, the same in every event about it; the grant is keyed by it. */
  checkoutId: string;
  /**
   * The processor's ID of the payment itself, which refund and dispute events name, so they can
   * find the grant; null when the processor gave none.
   */
  paymentReference: string | null;
  /** How many packs were paid for, at the configured pack's price. */
  packs: number;
  /** When it was paid, in milliseconds since the epoch; never after the checkout stopped being payable. */
  paidAt: number;
}

/**
 * What became of a payment since it was taken, as the processor reads it back from its own records
 * (ADR 0063, amendment of 2026-12-09): facts, not the processor's fields, so core decides what of
 * a purchase's credits they void.
 */
export interface PaymentReversal {
  /** What the payment took, a whole number in its currency's smallest unit. */
  paid: number;
  /** What its refunds returned or are returning, in the same unit: every refund but a failed or cancelled one. */
  refunded: number;
  /**
   * Its dispute, an inquiry being none: `held` while it is open or once it is lost, as the money is
   * held or returned; `won` once it was decided for the seller, or prevented, as no money moved.
   */
  dispute: "none" | "held" | "won";
}

/** What a request to the payment webhook is, once the processor has read it. */
export type PaymentWebhook =
  /** Not shown to come from the processor: no valid signature, or one too old. */
  | { kind: "refused" }
  /** From the processor, but no completed credit purchase: another event, or a payment not yet settled. */
  | { kind: "ignored" }
  /**
   * A completed payment marked as this service's order that the processor's own
   * records do not confirm as a paid credit-pack checkout of this installation's
   * mode and pack price, such as one taken outside its checkout or a forged
   * event. Nothing is granted, and the operator is alerted to settle it by hand.
   */
  | { kind: "unattributed"; checkoutId: string }
  /**
   * A completed payment of an order this service made before credits were the
   * organization's (ADR 0068, amendment of 2026-11-29), which names only its
   * workspace. Nothing is granted, and the operator settles it by hand. Remove this kind once
   * no checkout started before that change can still be paid: Stripe expires a session within a
   * day, and none was ever sold in production.
   */
  | { kind: "legacy_workspace_order"; checkoutId: string; workspaceId: string }
  | { kind: "credits_purchased"; purchase: CreditPurchase }
  /**
   * A verified refund or dispute event, of the installation's mode, about a payment that pays no
   * subscription of this service (ADR 0063, amendment of 2026-12-09), such as a credit pack's. It
   * carries only the payment's reference: core finds the grant recorded for that payment, if any,
   * and reads the payment back (`paymentReversal`), never the event's payload, since events are
   * not ordered.
   */
  | { kind: "payment_reversal"; paymentReference: string }
  /**
   * A verified event about a subscription this service created, in the installation's mode (ADR
   * 0068): a subscription event (its Checkout completed, it changed or ended), an invoice event
   * (created, finalized, paid, failed, marked uncollectible, voided), or a charge refund, dispute,
   * or credit note event about one of its invoices. Any other event type is `ignored`. Core reads
   * the subscription and its invoices back from the processor (`subscriptionState`) and never
   * applies the event's payload, since events are not ordered; so the event carries only the
   * subscription's ID, and no event ID is recorded: a repeated or reordered event reads the state
   * again and changes nothing beyond what that read gives.
   */
  | { kind: "subscription_changed"; subscriptionId: string };

/** A payment processor with hosted checkout. */
export interface PaymentProcessor {
  /** Its name, which the webhook's path ends with: `/payment-events/<name>`. */
  readonly name: string;
  /** Starts a hosted checkout for the order. Exactly one attempt, never retried by the implementation. */
  createCheckout(order: CreditPackOrder): Promise<CheckoutOutcome>;
  /**
   * Expires the checkout so it can no longer be paid (ADR 0064, amendment of 2026-11-28): `ended`
   * also for one already completed or expired, so calling it again is safe. Exactly one attempt;
   * the caller retries a `failed` one.
   */
  expireCheckout(checkoutId: string): Promise<CheckoutExpiryOutcome>;
  /**
   * Verifies the request's signature before it reads anything of the body. A payment of the
   * other mode than the installation sells in (a test payment where it sells for real, or the
   * reverse) is never `credits_purchased` (ADR 0063), and an event of the other mode, or about a
   * subscription this service did not create, is never a subscription event (ADR 0068).
   */
  readWebhook(request: RawWebhookRequest): Promise<PaymentWebhook>;
  /**
   * Reads back what became of the payment (`CreditPurchase.paymentReference`): what it took, what
   * was refunded, and its dispute. Null when the processor holds no such payment. Throws when the
   * processor cannot be read, so the event is sent again.
   */
  paymentReversal(paymentReference: string): Promise<PaymentReversal | null>;
}

/** The composition root's payment processor, and the pack's size from configuration, if it sells one. */
export interface CreditPackSales {
  processor: PaymentProcessor;
  /**
   * The credits in one pack; null where the installation sells no packs (ADR 0063, amendment of
   * 2026-11-30). The processor then starts no checkout, and still reads the payments for, and
   * expires, those started while packs were sold.
   */
  packCredits: number | null;
}

/**
 * How an installation sells credits: its processor and its pack, if any, where the buyer comes
 * back to, and where each checkout started is recorded, so a close can expire it.
 */
export interface CreditSales extends CreditPackSales {
  /** The dashboard's origin, where the processor sends the buyer back. */
  returnOrigin: string;
  checkouts: CreditCheckoutStore;
  /**
   * Alerted to a paid credit purchase that grants nothing because it matches no recorded checkout,
   * and to credits a refund or dispute voided (ADR 0063, amendment of 2026-12-09).
   */
  alerts: ControlPlaneAlerts;
}
