// SPDX-License-Identifier: AGPL-3.0-only
import { checkOrganizationApiAccess } from "../auth";
import { CREDIT_GRANT_VALIDITY_DAYS } from "../budget/sources";
import type { CreditSales } from "../extensions/payments";
import { logError } from "../log";
import type { ApiActionDeps } from "./define";

// Whether an organization may buy credit packs now (ADR 0063; ADR 0076, amendment of 2026-12-06):
// `credits.checkout` sells by this check and `billing.get` shows the pack by it, so the page
// offers a purchase exactly when the checkout would accept one.

/** What deciding whether credits are sold reads. */
type CreditSalesDeps = Pick<ApiActionDeps, "creditSales" | "creditGrants">;

/** What deciding whether an organization may buy credits reads. */
type CreditPurchaseDeps = CreditSalesDeps & Pick<ApiActionDeps, "apiAccess" | "clock">;

/** The sales of an installation that sells credit packs and can grant their credits. */
export type CreditSalesOnOffer = CreditSales & { packCredits: number };

/** The most packs one checkout sells. */
export const MAX_PACKS_PER_CHECKOUT = 10;

/** The sales of an installation that sells credits and can grant them, else why it sells none. */
function creditSalesCheck(
  deps: CreditSalesDeps,
): { sells: true; sales: CreditSalesOnOffer } | { sells: false; reason: string } {
  if (deps.creditSales === null) {
    return {
      sells: false,
      reason: "this installation sells no credits: it has no payment processor",
    };
  }
  const { packCredits } = deps.creditSales;
  if (packCredits === null) {
    return { sells: false, reason: "this installation sells no credits" };
  }
  if (deps.creditGrants === null) {
    return { sells: false, reason: "this installation cannot grant credits yet, so it sells none" };
  }
  if (!Number.isSafeInteger(packCredits) || packCredits < 1) {
    return { sells: false, reason: "this installation's credit pack is misconfigured" };
  }
  return { sells: true, sales: { ...deps.creditSales, packCredits } };
}

/**
 * Whether the organization may buy credit packs now: the installation's sales, else why not. In
 * this order: the installation sells none (`payments_unavailable`); the organization is in no
 * paid period the installation requires (`subscription_required`); it has no open workspace, so
 * its credits could not be granted (`no_open_workspace`). `unavailable`, logged, while either of
 * the last two cannot be read, so nothing is sold then.
 */
export async function creditPurchaseCheck(
  deps: CreditPurchaseDeps,
  organizationId: string,
): Promise<
  | { outcome: "sells"; sales: CreditSalesOnOffer }
  | { outcome: "payments_unavailable"; reason: string }
  | { outcome: "subscription_required" | "no_open_workspace" | "unavailable" }
> {
  const check = creditSalesCheck(deps);
  if (!check.sells) return { outcome: "payments_unavailable", reason: check.reason };
  const paid = await checkOrganizationApiAccess(deps.apiAccess, organizationId, deps.clock.now());
  if (paid.outcome !== "entitled") return { outcome: paid.outcome };
  // An organization outlives its workspaces, so its admin reaches it with none open.
  let open: boolean;
  try {
    open = await check.sales.checkouts.organizationHasOpenWorkspace(organizationId);
  } catch (error) {
    logError(`checking whether organization ${organizationId} has an open workspace threw`, error);
    return { outcome: "unavailable" };
  }
  return open ? { outcome: "sells", sales: check.sales } : { outcome: "no_open_workspace" };
}

/** The credit pack on sale: its credits, the most packs a checkout sells, and their expiry. */
export interface CreditPackOnSale {
  credits: number;
  maxPacks: number;
  expiryDays: number;
}

/** The pack `credits.checkout` would sell the organization now; null where it would not. */
export async function creditPackFor(
  deps: CreditPurchaseDeps,
  organizationId: string,
): Promise<CreditPackOnSale | null> {
  const check = await creditPurchaseCheck(deps, organizationId);
  return check.outcome === "sells"
    ? {
        credits: check.sales.packCredits,
        maxPacks: MAX_PACKS_PER_CHECKOUT,
        expiryDays: CREDIT_GRANT_VALIDITY_DAYS,
      }
    : null;
}
