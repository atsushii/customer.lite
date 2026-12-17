// SPDX-License-Identifier: AGPL-3.0-only
import { SESSION_ENDED } from "../workspaces/reread";
import { isAnswered, SERVER_BUSY } from "../workspaces/workspaces-client";
import { billingErrorCode, type Plan } from "./billing-client";

// The words the subscribe gate and the Billing page share for plans, amounts and failed reads.

/** "10,000 emails a month", in the viewer's number format. */
export function planEmails(plan: Pick<Plan, "emailsPerMonth">): string {
  return `${plan.emailsPerMonth.toLocaleString()} emails a month`;
}

/** An amount in cents in the viewer's number format, such as "$10" or "$10.50". */
export function formatCents(cents: number, currency: "usd"): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: currency.toUpperCase(),
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

/** A plan's price per month, such as "$10". */
export function formatPrice(plan: Pick<Plan, "amountCents" | "currency">): string {
  return formatCents(plan.amountCents, plan.currency);
}

/** What a page says of an ended subscription that has an open invoice. */
export const ENDED_WITH_OPEN_INVOICE =
  "One of its invoices is still unpaid. Paying it restores neither the subscription nor its emails: a new plan is a new subscription, paid on its own.";

/** What a page says of a billing action or read the server refused as forbidden. */
const REFUSED = "That was refused. Reload the page and try again.";

/** What a page says of a billing read that failed, by whether and how the server answered. */
export function billingReadFailure(error: unknown): string {
  switch (billingErrorCode(error)) {
    case "unauthorized":
      return SESSION_ENDED;
    case "forbidden":
      return REFUSED;
    case "temporarily_unavailable":
      return SERVER_BUSY;
    default:
      return isAnswered(error)
        ? "The server could not answer. Try again in a minute."
        : "The dashboard could not reach the server.";
  }
}

/**
 * What a page says of a billing action that was refused, after `fallback`, which says what
 * failed; a refusal the action words itself, such as its conflict, is not here.
 */
export function billingActionFailure(error: unknown, fallback: string): string {
  switch (billingErrorCode(error)) {
    case "unauthorized":
      return SESSION_ENDED;
    case "not_found":
      return "You are no longer an admin of this organization. Reload the page.";
    case "forbidden":
      return REFUSED;
    case "payment_processor_failed":
      return `${fallback} The payment processor did not answer. Try again in a minute.`;
    case "validation_error":
      return `${fallback} That plan is no longer offered or is not a change. The page now shows the plans on offer.`;
    default:
      return `${fallback} Try again.`;
  }
}
