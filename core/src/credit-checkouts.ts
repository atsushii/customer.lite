// SPDX-License-Identifier: AGPL-3.0-only
import type { CheckoutExpiryOutcome, PaymentProcessor } from "./extensions/payments";
import { logError } from "./log";
import type { CreditCheckoutStore, RecordedCheckout } from "./ports";

// Credit packs are sold to an organization (ADR 0068, amendment of 2026-11-29). Closing the last
// open workspace of an organization expires its open credit-pack checkouts (ADR 0064, amendment
// of 2026-11-28), so no payment lands on an organization with no open workspace through a
// checkout started before the close; while one of its workspaces is open, its checkouts stay
// payable. A checkout is recorded only while its organization has an open workspace, so a close
// of the last one either finds it or the checkout is refused. The close expires them; the minute
// job retries each one that failed, as long as it can still be paid. Neither ever throws: an
// expiry that fails never changes the close, and the payment webhook's refusal for an
// organization with no open workspace stays the backstop.

/** What expires checkouts: the installation's processor, and the checkouts it recorded. */
export interface CheckoutExpiryDeps {
  processor: PaymentProcessor;
  checkouts: CreditCheckoutStore;
}

/**
 * How long a checkout stays recorded after it can no longer be paid: as long as a processor resends
 * an event about it, so a late or resent payment event still finds the checkout it grants from
 * (ADR 0068, amendment of 2026-12-06): the processor's window to resend an event, which is 30
 * days for Stripe.
 */
export const CHECKOUT_RECORD_RETENTION_MS = 30 * 86_400_000;

/** How many checkouts a close or one run of the minute job expires at most; the next run takes the rest. */
export const CHECKOUT_EXPIRY_BATCH = 50;

/** How many expiries run at once, within the Worker's limit of simultaneous outbound connections. */
export const CHECKOUT_EXPIRY_CONCURRENCY = 5;

/** What a run did: the checkouts that can no longer be paid, and those still open after a failure. */
export interface CheckoutExpiryResult {
  ended: number;
  failed: number;
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/** Expires one checkout; logs a failure by ID only, and the error's name, never its text. */
async function expire(
  processor: PaymentProcessor,
  checkoutId: string,
  what: string,
): Promise<boolean> {
  let outcome: CheckoutExpiryOutcome;
  try {
    outcome = await processor.expireCheckout(checkoutId);
  } catch (error) {
    // Only the error's name: the processor's text may carry what it was sent.
    logError(`${what} was not expired: the processor threw ${errorName(error)}`);
    return false;
  }
  if (outcome.status !== "ended") logError(`${what} was not expired`);
  return outcome.status === "ended";
}

/**
 * Records a checkout just started, so a close can find it. Where it cannot be recorded, because the
 * last open workspace of its organization closed meanwhile (`organization_unavailable`) or the
 * store failed (`failed`), it is expired, best effort, and must not be sold.
 */
export async function recordCheckout(
  deps: CheckoutExpiryDeps,
  checkout: RecordedCheckout,
): Promise<"recorded" | "organization_unavailable" | "failed"> {
  let outcome: "recorded" | "organization_unavailable" | "failed";
  try {
    outcome = await deps.checkouts.record(checkout);
  } catch (error) {
    logError(
      `checkout ${checkout.checkoutId} for organization ${checkout.organizationId} was not recorded, so it is expired`,
      error,
    );
    outcome = "failed";
  }
  if (outcome !== "recorded") {
    await expire(deps.processor, checkout.checkoutId, `unrecorded checkout ${checkout.checkoutId}`);
  }
  return outcome;
}

/** Expires each checkout, a few at a time, and marks those that ended at `now`. */
async function expireEach(
  deps: CheckoutExpiryDeps,
  open: readonly RecordedCheckout[],
  now: number,
): Promise<CheckoutExpiryResult> {
  const result: CheckoutExpiryResult = { ended: 0, failed: 0 };
  let next = 0;
  const worker = async () => {
    while (next < open.length) {
      const checkout = open[next++]!;
      const what = `checkout ${checkout.checkoutId} of organization ${checkout.organizationId}, which has no open workspace`;
      if (!(await expire(deps.processor, checkout.checkoutId, what))) {
        result.failed += 1;
        continue;
      }
      result.ended += 1;
      // Marked, not forgotten: it may have been paid before it ended, and its payment's event,
      // which may come later, grants only a recorded checkout.
      try {
        await deps.checkouts.markEnded(checkout.processor, checkout.checkoutId, now);
      } catch (error) {
        // Ended all the same; a later run expires it again, which is safe, or it expires by itself.
        logError(`${what} ended but was not marked so`, error);
      }
    }
  };
  await Promise.all(Array.from({ length: CHECKOUT_EXPIRY_CONCURRENCY }, worker));
  if (result.failed > 0) {
    logError(
      `${result.failed} checkouts of organizations with no open workspace stay open; the minute job retries them`,
    );
  }
  return result;
}

/**
 * At a workspace's close: expires its organization's open checkouts once no workspace of the
 * organization is open, and only that organization's; nothing while another workspace is open.
 */
export async function expireOpenCheckouts(
  deps: CheckoutExpiryDeps,
  workspaceId: string,
  now: number,
): Promise<CheckoutExpiryResult> {
  let open: RecordedCheckout[];
  try {
    open = await deps.checkouts.openOfOrganizationsWithNoOpenWorkspace(
      deps.processor.name,
      now,
      CHECKOUT_EXPIRY_BATCH,
      { workspaceId },
    );
  } catch (error) {
    logError(
      `the open checkouts of the organization of closed workspace ${workspaceId} were not read; the minute job expires them`,
      error,
    );
    return { ended: 0, failed: 0 };
  }
  return expireEach(deps, open, now);
}

/**
 * The minute job: expires the open checkouts of organizations with no open workspace that a close
 * could not, then forgets every checkout that ended more than `CHECKOUT_RECORD_RETENTION_MS` ago.
 * Each step fails on its own, and the next run retries.
 */
export async function expireCheckoutsOfOrganizationsWithNoOpenWorkspace(
  deps: CheckoutExpiryDeps,
  now: number,
): Promise<CheckoutExpiryResult> {
  let result: CheckoutExpiryResult = { ended: 0, failed: 0 };
  try {
    const open = await deps.checkouts.openOfOrganizationsWithNoOpenWorkspace(
      deps.processor.name,
      now,
      CHECKOUT_EXPIRY_BATCH,
    );
    result = await expireEach(deps, open, now);
  } catch (error) {
    logError(
      "the open checkouts of organizations with no open workspace were not read; the next run retries",
      error,
    );
  }
  try {
    await deps.checkouts.removeExpired(now - CHECKOUT_RECORD_RETENTION_MS);
  } catch (error) {
    logError("the expired checkouts were not forgotten; the next run retries", error);
  }
  return result;
}
