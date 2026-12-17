// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { ORGANIZATION_HEADER, type OrganizationScope } from "../auth";
import { paidAllowancePeriodAt, renewalLendingOf, upgradeEmailsAt } from "../budget/allowance";
import { unpaidInvoicesOf } from "../billing/unpaid-invoices";
import { pushOrganizationAllowance } from "../budget/sources";
import type {
  BillingHistoryEntry,
  OrganizationBilling,
  OrganizationBillingRecord,
  OrganizationSubscription,
  RecordedSubscription,
  SubscriptionCheckoutReservation,
  SubscriptionPlan,
  SubscriptionUpgradeQuote,
} from "../extensions/organization-billing";
import { countFunnelStep } from "../extensions/funnel-counts";
import { logError } from "../log";
import { creditPackFor } from "./credit-pack";
import { ActionError, defineApiAction, type ApiAction, type ApiActionDeps } from "./define";

// An organization's subscription, managed by its admins (ADR 0068) through the organization billing
// extension point: the billing record, the plans on offer, the first subscription's Checkout, an
// upgrade previewed and then confirmed, a downgrade scheduled for the end of the period and its
// cancellation, and the customer portal. Only monthly plans are offered (the maintainer, ADR 0068
// amendment of 2026-11-28): a processor's other plans are not listed, sold, or scheduled. Only an
// organization admin's session reaches them; the server chooses every price from the processor's configured plans, and each
// action is recorded in the organization's billing history with the admin who took it. Where the
// installation sells no subscription, the default, every one answers `payments_unavailable`.
// Entitlements never change here: only verified payment events change them.

/**
 * How long a subscription Checkout stays open: its reservation holds the organization's one
 * Checkout until then, unless another plan's Checkout expires it first.
 */
export const SUBSCRIPTION_CHECKOUT_TTL_MS = 60 * 60_000;

/** How long an upgrade quote can be confirmed, at most; never past its allowance period's end. */
export const UPGRADE_QUOTE_TTL_MS = 60 * 60_000;

type AvailableBilling = Extract<OrganizationBilling, { available: true }>;

/** The billing of an installation that sells subscriptions; else `payments_unavailable`. */
function billingOf(deps: ApiActionDeps): AvailableBilling {
  if (!deps.organizationBilling.available) {
    throw new ActionError(
      "payments_unavailable",
      "this installation sells no subscription: it has no payment processor for one",
    );
  }
  return deps.organizationBilling;
}

const processorFailed = (what: string) =>
  new ActionError(
    "payment_processor_failed",
    `the payment processor did not ${what}; nothing was charged, try again later`,
  );

/**
 * The dashboard's billing page of an organization, at `returnOrigin`, with `query` after its
 * organization: where the processor sends its admin back from a subscription's or a credit pack's
 * checkout, or from the portal.
 */
export function organizationBillingPage(
  returnOrigin: string,
  organizationId: string,
  query: Readonly<Record<string, string>> = {},
): string {
  const parameters = [["organization", organizationId] as const, ...Object.entries(query)]
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");
  return `${returnOrigin}/billing?${parameters}`;
}

/**
 * The processor's configured plans on offer, the monthly ones only; `payment_processor_failed`
 * when they cannot be read.
 */
async function plansOf(billing: AvailableBilling, organizationId: string) {
  try {
    return (await billing.processor.plans()).filter((p) => p.interval === "month");
  } catch (error) {
    logError(`reading the subscription plans for organization ${organizationId} threw`, error);
    throw processorFailed("answer its plans");
  }
}

/** The configured plan of these terms, which the server sells; `validation_error` when none is. */
function planNamed(plans: readonly SubscriptionPlan[], emailsPerMonth: number): SubscriptionPlan {
  const plan = plans.find((p) => p.emailsPerMonth === emailsPerMonth);
  if (plan === undefined) {
    throw new ActionError("validation_error", "no plan of these terms is offered", [
      {
        path: "emailsPerMonth",
        message: `no plan of ${emailsPerMonth} emails per month is offered`,
      },
    ]);
  }
  return plan;
}

/**
 * Records the plan's terms by its price as it is sold (ADR 0068); refuses the sale when the price
 * was recorded with other terms, since a subscription's allowance uses the first record.
 */
async function recordSold(billing: AvailableBilling, plan: SubscriptionPlan, now: number) {
  if ((await billing.store.recordPrice(plan, now)) === "conflict") {
    logError(
      `price ${plan.priceId} is offered with terms other than the ones recorded for it; nothing was sold`,
    );
    throw processorFailed("offer this plan as it was recorded");
  }
}

/** The organization's billing record; the scope's organization exists, as its admin was read. */
async function recordOf(billing: AvailableBilling, scope: OrganizationScope) {
  const record = await billing.store.billingRecordOf(scope.organizationId);
  if (record === null) throw new ActionError("not_found", "organization not found");
  return record;
}

/** The organization's subscription in force, as recorded; `conflict` when it has none. */
function inForce(record: OrganizationBillingRecord): RecordedSubscription {
  const subscription = record.subscription;
  if (subscription === null || subscription.endedAt !== null) {
    throw new ActionError("conflict", "the organization has no subscription in force");
  }
  return subscription;
}

const referencesOf = (s: RecordedSubscription): OrganizationSubscription => ({
  organizationId: s.organizationId,
  customerId: s.customerId,
  subscriptionId: s.subscriptionId,
});

/** Whether an invoice of the subscription awaits payment; none does once it ended. */
const awaitsPayment = (subscription: RecordedSubscription): boolean =>
  subscription.status !== "ended" && unpaidInvoicesOf(subscription).length > 0;

/** When lending on the renewal ends at the latest, or ended; null when it lends nothing. */
async function readLendingEnd(
  billing: AvailableBilling,
  organizationId: string,
  invoiceId: string,
  now: number,
): Promise<number | null> {
  const facts = await allowanceFactsOf(billing, organizationId);
  const lending = facts === null ? null : renewalLendingOf(facts, invoiceId, now);
  return lending !== null && lending.end > lending.start ? lending.end : null;
}

/** The refusal of an upgrade that ADR 0068 refuses for this subscription now, or null. */
function upgradeRefusal(subscription: RecordedSubscription): ActionError | null {
  if (subscription.scheduledChange !== null) {
    return new ActionError(
      "conflict",
      "a plan change is scheduled; cancel it before upgrading (billing.cancelPlanChange)",
    );
  }
  if (awaitsPayment(subscription)) {
    return new ActionError(
      "conflict",
      "an invoice of the subscription awaits payment; upgrade once it is paid",
    );
  }
  return null;
}

/** The plan of the subscription's price as recorded; `conflict` when its price has no record. */
function currentPlan(subscription: RecordedSubscription): SubscriptionPlan {
  if (subscription.plan === null) {
    throw new ActionError(
      "conflict",
      "the subscription's price is not one on record, so its plan cannot be changed here",
    );
  }
  return subscription.plan;
}

/** The subscription's facts for the allowance computation, read from the control plane. */
async function allowanceFactsOf(billing: AvailableBilling, organizationId: string) {
  return (await billing.budgetSources.allowanceSourcesOf(organizationId))?.subscription ?? null;
}

const noPaidPeriod = () =>
  new ActionError(
    "conflict",
    "the subscription's current period has no paid invoice recorded yet; upgrade once it is paid",
  );

/**
 * Records a billing action in the organization's history, with the admin who took it, once the
 * processor has acted: a failure to record is logged, never answered, so the admin is not told an
 * action that was taken failed.
 */
async function recordAction(
  deps: ApiActionDeps,
  billing: AvailableBilling,
  scope: OrganizationScope,
  entry: Pick<BillingHistoryEntry, "id" | "action" | "reference">,
) {
  try {
    await billing.store.recordBillingAction({
      ...entry,
      organizationId: scope.organizationId,
      userId: scope.userId,
      at: deps.clock.now(),
    });
  } catch (error) {
    logError(
      `recording billing history entry ${entry.id} of organization ${scope.organizationId} threw`,
      error,
    );
  }
}

/** What the API shows of a plan, billed monthly: its terms, never the processor's price ID. */
const planSchema = z.object({
  emailsPerMonth: z.number().int(),
  amountCents: z.number().int().describe("The price per month, in cents."),
  currency: z.literal("usd"),
});

const termsOf = (plan: SubscriptionPlan): z.input<typeof planSchema> => ({
  emailsPerMonth: plan.emailsPerMonth,
  amountCents: plan.amountCents,
  currency: plan.currency,
});

const emailsPerMonthField = z
  .number()
  .int()
  .positive()
  .max(1_000_000_000)
  .describe("The plan's emails per month, as billing.plans lists it.");

const ORGANIZATION_ERRORS = [
  "validation_error",
  "unauthorized",
  "forbidden",
  "not_found",
  "payments_unavailable",
] as const;

const WRITE_ERRORS = [...ORGANIZATION_ERRORS, "conflict", "payment_processor_failed"] as const;

const selects = `the organization the ${ORGANIZATION_HEADER} header selects`;

/** Said of every billing action (ADR 0068). */
const ADMIN_ONLY =
  " Only an admin of the organization reaches it; an admin of one of its workspaces does not.";

export const billingGet = defineApiAction({
  kind: "api",
  name: "billing.get",
  description:
    `Read the billing of ${selects}: its standing, the one field a client gates on (\`none\` ` +
    "until it subscribes, `checkout_pending` while a Checkout started and not yet expired awaits " +
    "payment, `subscribed` once a subscription is in force, whatever its payment status), its " +
    "subscription's plan, status, renewal, a scheduled plan " +
    "change, a renewal whose payment is failing, whether an invoice awaits payment, its " +
    "unpaid invoices, a pending " +
    "Checkout, how many workspaces it has (it is billed also with none), and its balance: the " +
    "emails left of the allowance period and of its credits, with no balance while the send " +
    "budget cannot be read, and the credit pack credits.checkout would sell it now, none where " +
    "it would refuse. An " +
    "installation that sells no subscription answers payments_unavailable." +
    ADMIN_ONLY,
  method: "GET",
  path: "/api/organization/billing",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ORGANIZATION_ERRORS,
  input: z.object({}),
  output: z.object({
    organizationId: z.string(),
    standing: z
      .enum(["none", "checkout_pending", "subscribed"])
      .describe(
        "Whether the organization has a subscription in force (`subscribed`), else a pending " +
          "Checkout (`checkout_pending`), else neither (`none`), also after one ended.",
      ),
    workspaces: z.number().int().describe("How many workspaces the organization has."),
    pendingCheckout: z
      .object({
        expiresAt: z.number().int(),
        plan: planSchema
          .nullable()
          .describe("The plan it was started for; null when its price is not one on record."),
      })
      .nullable()
      .describe(
        "The subscription Checkout started and not yet expired; null when none is. A Checkout " +
          "of the same price answers this one again; one of another plan expires it first.",
      ),
    subscription: z
      .object({
        status: z.enum(["active", "incomplete", "payment_due", "unpaid", "paused", "ended"]),
        plan: planSchema.nullable().describe("Its plan; null when its price is not one on record."),
        renewsAt: z.number().int().nullable(),
        endsAtRenewal: z.boolean().describe("Whether it was cancelled to end at renewal."),
        endedAt: z.number().int().nullable(),
        scheduledChange: z
          .object({ plan: planSchema.nullable(), at: z.number().int() })
          .nullable()
          .describe(
            "The plan change scheduled for the end of the period; null when none is. Cancelling " +
              "the subscription in the customer portal drops it, and undoing that does not " +
              "restore it.",
          ),
        awaitingPayment: z
          .boolean()
          .describe(
            "Whether one of its invoices awaits payment, an ordinary renewal's being charged " +
              "included; false once it ended, when no payment changes it.",
          ),
        failingRenewal: z
          .object({
            lendingEndsAt: z
              .number()
              .int()
              .nullable()
              .describe(
                "When sending from the allowance stops at the latest, or stopped; null when " +
                  "nothing is lent on it.",
              ),
          })
          .nullable()
          .describe(
            "The latest renewal whose payment failed and which is still unpaid; null when none " +
              "is, and " +
              "once the subscription ended.",
          ),
        unpaidInvoices: z
          .array(
            z.object({
              kind: z
                .enum(["first", "renewal", "upgrade", "other"])
                .describe(
                  "What it bills: the first period, a renewal, or an upgrade; `other` when that cannot " +
                    "be told.",
                ),
              status: z
                .enum(["draft", "open"])
                .describe(
                  "`draft` before it is issued, such as a renewal's in the first hour of its " +
                    "period; `open` once it can be paid.",
                ),
              paymentFailed: z
                .boolean()
                .describe(
                  "Whether an attempt to pay it failed. One with none failed may be not issued yet, " +
                    "being charged, or held until the customer confirms the payment with the bank.",
                ),
              periodStart: z
                .number()
                .int()
                .nullable()
                .describe(
                  "When the period it bills starts, in milliseconds since the Unix epoch; null when " +
                    "it has none.",
                ),
            }),
          )
          .describe(
            "The invoices not yet paid, oldest period first. Once the subscription ended, paying " +
              "one restores neither the subscription nor its emails: a new one starts with " +
              "billing.checkout.",
          ),
      })
      .nullable()
      .describe(
        "The subscription in force, else the one that ended last; null when it never had one.",
      ),
    balance: z
      .object({
        allowance: z
          .object({
            source: z
              .enum(["paid", "operator"])
              .describe("A subscription's allowance, or one the operator set."),
            emails: z.number().int().describe("Emails in the allowance period."),
            left: z
              .number()
              .int()
              .describe("Emails of the period not yet used or being sent; 0 once it ended."),
            start: z
              .number()
              .int()
              .describe("When the period starts, in milliseconds since the Unix epoch."),
            end: z
              .number()
              .int()
              .describe("When the period ends, in milliseconds since the Unix epoch."),
          })
          .nullable()
          .describe(
            "The allowance period the budget holds: the current one, or the last until the next " +
              "is pushed; null before the organization has one.",
          ),
        creditsLeft: z
          .number()
          .int()
          .describe("Emails left of the organization's unexpired credits."),
      })
      .nullable()
      .describe("What the organization's send budget has left; null when it cannot be read."),
    creditPack: z
      .object({
        credits: z
          .number()
          .int()
          .describe(
            "The credits in one pack. A credit lets any workspace of the organization send one " +
              "email beyond its plan's allowance.",
          ),
        maxPacks: z.number().int().describe("The most packs one credits.checkout sells."),
        expiryDays: z
          .number()
          .int()
          .describe("How many days after the payment the credits expire."),
      })
      .nullable()
      .describe(
        "The credit pack credits.checkout sells, whose price its checkout shows; null where " +
          "credits.checkout would refuse this organization now: the installation sells none, " +
          "the organization has no paid subscription in force where one is required, or it has " +
          "no open workspace.",
      ),
  }),
  handler: async ({ scope, deps }) => {
    const billing = billingOf(deps);
    // The record first: an organization not on record is refused before its budget is read.
    const record = await recordOf(billing, scope);
    // Neither read throws: each answers null, logged, when it cannot be read.
    const [balance, creditPack] = await Promise.all([
      balanceOf(billing, scope.organizationId),
      creditPackFor(deps, scope.organizationId),
    ]);
    const now = deps.clock.now();
    const s = record.subscription;
    const unpaid = s === null ? [] : unpaidInvoicesOf(s);
    // A renewal's: a first invoice or an upgrade's whose payment failed only awaits payment.
    const failing =
      s === null || s.status === "ended"
        ? undefined
        : unpaid.findLast(({ invoice, kind }) => kind === "renewal" && invoice.paymentFailed);
    const open = record.pendingCheckout;
    const pendingCheckout =
      open !== null && open.expiresAt > now
        ? { expiresAt: open.expiresAt, plan: open.plan === null ? null : termsOf(open.plan) }
        : null;
    return {
      organizationId: record.organizationId,
      standing:
        s !== null && s.status !== "ended"
          ? ("subscribed" as const)
          : pendingCheckout !== null
            ? ("checkout_pending" as const)
            : ("none" as const),
      workspaces: record.workspaceCount,
      pendingCheckout,
      subscription:
        s === null
          ? null
          : {
              status: s.status,
              plan: s.plan === null ? null : termsOf(s.plan),
              renewsAt: s.renewsAt,
              endsAtRenewal: s.endsAtRenewal,
              endedAt: s.endedAt,
              scheduledChange:
                s.scheduledChange === null
                  ? null
                  : {
                      plan:
                        s.scheduledChange.plan === null ? null : termsOf(s.scheduledChange.plan),
                      at: s.scheduledChange.at,
                    },
              awaitingPayment: awaitsPayment(s),
              failingRenewal:
                failing === undefined
                  ? null
                  : {
                      lendingEndsAt: await readLendingEnd(
                        billing,
                        scope.organizationId,
                        failing.invoice.invoiceId,
                        now,
                      ),
                    },
              unpaidInvoices: unpaid.map(({ invoice, kind }) => ({
                kind,
                status: invoice.status === "draft" ? ("draft" as const) : ("open" as const),
                paymentFailed: invoice.paymentFailed,
                periodStart: invoice.subscriptionLine?.start ?? null,
              })),
            },
      balance,
      creditPack,
    };
  },
});

/**
 * What the organization's send budget has left now, for its admins to see; null, logged, when the
 * budget cannot be read, so the rest of the billing record is still answered.
 */
async function balanceOf(billing: AvailableBilling, organizationId: string) {
  try {
    const { allowance, credits } = await billing.budget.balance(organizationId);
    return {
      allowance:
        allowance === null
          ? null
          : {
              source: allowance.source,
              emails: allowance.emails,
              left: allowance.left,
              start: allowance.start,
              end: allowance.end,
            },
      creditsLeft: credits.left,
    };
  } catch (error) {
    logError(`reading the send budget of organization ${organizationId} threw`, error);
    return null;
  }
}

/** How many billing history entries `billing.history` answers, newest first. */
export const BILLING_HISTORY_LIMIT = 100;

export const billingHistory = defineApiAction({
  kind: "api",
  name: "billing.history",
  description:
    `List the billing history of ${selects}, newest first, at most ${BILLING_HISTORY_LIMIT} ` +
    "entries: each billing action an admin took (a Checkout started, an upgrade confirmed, a plan " +
    "change scheduled or cancelled, the customer portal opened), when, and the admin who took " +
    "it (their user ID and address), none once that user is deleted. Invoices and receipts are in the " +
    "customer portal (billing.portal). An installation that sells no subscription answers " +
    "payments_unavailable." +
    ADMIN_ONLY,
  method: "GET",
  path: "/api/organization/billing/history",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ORGANIZATION_ERRORS,
  input: z.object({}),
  output: z.object({
    entries: z.array(
      z.object({
        action: z.enum([
          "checkout_started",
          "upgrade_confirmed",
          "plan_change_scheduled",
          "plan_change_cancelled",
          "portal_opened",
        ]),
        at: z.number().int().describe("When, in milliseconds since the Unix epoch."),
        by: z
          .object({ userId: z.string(), email: z.string() })
          .nullable()
          .describe("The admin who took it; null once that user is deleted."),
      }),
    ),
  }),
  handler: async ({ scope, deps }) => {
    const billing = billingOf(deps);
    const newest = await billing.store.billingHistoryOf(
      scope.organizationId,
      BILLING_HISTORY_LIMIT,
    );
    // An organization has a few admins: one read each.
    const userIds = [...new Set(newest.flatMap((e) => (e.userId === null ? [] : [e.userId])))];
    const users = await Promise.all(userIds.map((id) => deps.controlStore.findUser(id)));
    const addresses = new Map(userIds.map((id, i) => [id, users[i]?.email]));
    // No entry's ID: a stored ID may be made of the processor's references.
    return {
      entries: newest.map((e) => {
        // A deleted user's entries keep no user; one not found reads the same.
        const email = e.userId === null ? undefined : addresses.get(e.userId);
        return {
          action: e.action,
          at: e.at,
          by: e.userId === null || email === undefined ? null : { userId: e.userId, email },
        };
      }),
    };
  },
});

export const billingPlans = defineApiAction({
  kind: "api",
  name: "billing.plans",
  description:
    `List the subscription plans on offer to ${selects}, all billed monthly, by emails per ` +
    "month, with their prices. A Checkout, an upgrade, or a scheduled change names one of them " +
    "by its emails per month; the server takes its price from this list." +
    ADMIN_ONLY,
  method: "GET",
  path: "/api/organization/billing/plans",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: [...ORGANIZATION_ERRORS, "payment_processor_failed"],
  input: z.object({}),
  output: z.object({ plans: z.array(planSchema) }),
  handler: async ({ scope, deps }) => {
    const billing = billingOf(deps);
    const plans = await plansOf(billing, scope.organizationId);
    return { plans: plans.map(termsOf) };
  },
});

/**
 * Expires the pending Checkout of a reservation for another plan. `conflict` while its creation's
 * outcome is unknown, since a Checkout with no recorded ID cannot be expired, and when it was paid
 * before it could be; `payment_processor_failed` when the processor did not confirm the expiry,
 * so that it may still be paid and nothing else starts.
 */
async function expirePendingCheckout(
  billing: AvailableBilling,
  reservation: SubscriptionCheckoutReservation,
): Promise<void> {
  const { checkoutId } = reservation;
  if (checkoutId === null) {
    throw new ActionError(
      "conflict",
      "a Checkout for another plan is being started, and cannot be closed yet; go back to it, or wait until it expires",
    );
  }
  const expiry = await billing.processor
    .expireSubscriptionCheckout(checkoutId)
    .catch((error: unknown) => {
      logError(`expiring Checkout ${checkoutId} threw`, error);
      return { status: "unknown" } as const;
    });
  if (expiry.status === "completed") {
    throw new ActionError(
      "conflict",
      "the pending Checkout for another plan was paid; its subscription starts once its payment is reported",
    );
  }
  if (expiry.status === "unknown") {
    throw processorFailed("confirm that the pending Checkout expired, so no other was started");
  }
}

export const billingCheckout = defineApiAction({
  kind: "api",
  name: "billing.checkout",
  description:
    `Start the subscription of ${selects} to a plan of billing.plans: answers the URL of the ` +
    "payment processor's hosted Checkout, where an admin pays the first period before it starts. " +
    "An organization has one pending Checkout at a time: calling again for the same plan answers " +
    "the same Checkout, and another plan first expires the pending one and then starts its own. " +
    "That is refused with conflict when the pending Checkout was paid before it could be expired, " +
    "or while its creation has no answer yet, and with payment_processor_failed when its expiry " +
    "is not confirmed; nothing new starts then, and the pending one stays. One that has " +
    "a subscription in force is refused with conflict; it upgrades or schedules a change instead. " +
    "Returning from the Checkout changes nothing by itself: the subscription starts once the " +
    "processor reports the payment." +
    ADMIN_ONLY,
  method: "POST",
  path: "/api/organization/billing/checkout",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: WRITE_ERRORS,
  input: z.strictObject({ emailsPerMonth: emailsPerMonthField }),
  output: z.object({
    url: z.string().describe("The hosted Checkout, to open in a browser."),
    expiresAt: z.number().int().describe("When the Checkout expires unpaid."),
  }),
  example: { emailsPerMonth: 20_000 },
  handler: async ({ scope, deps }, input) => {
    const billing = billingOf(deps);
    const plan = planNamed(await plansOf(billing, scope.organizationId), input.emailsPerMonth);
    const now = deps.clock.now();
    await recordSold(billing, plan, now);
    const reserve = async () => {
      const reserved = await billing.store.reserveCheckout(
        {
          organizationId: scope.organizationId,
          attemptId: deps.ids.next("sca"),
          priceId: plan.priceId,
          userId: scope.userId,
          expiresAt: now + SUBSCRIPTION_CHECKOUT_TTL_MS,
        },
        now,
      );
      if (reserved.outcome === "subscribed") {
        throw new ActionError(
          "conflict",
          "the organization has a subscription in force; upgrade it or schedule a plan change",
        );
      }
      return reserved.reservation;
    };
    let reservation = await reserve();
    if (reservation.priceId !== plan.priceId) {
      // Another plan's Checkout is open: it is expired first, and released only once the
      // processor confirms that it can no longer be paid, so that two can never both start a
      // subscription (ADR 0068, amendment of 2026-12-07).
      await expirePendingCheckout(billing, reservation);
      await billing.store.releaseExpiredCheckout(scope.organizationId, reservation.attemptId);
      // A new attempt: the released one's idempotency key named the expired Checkout.
      reservation = await reserve();
      if (reservation.priceId !== plan.priceId) {
        throw new ActionError(
          "conflict",
          "another Checkout for another plan was started meanwhile; read the billing again",
        );
      }
    }
    if (reservation.checkoutId !== null) {
      // Its Checkout exists: its admin returns to it while it is open.
      const url = await billing.processor
        .openCheckoutUrl(reservation.checkoutId)
        .catch((error: unknown) => {
          logError(`reading Checkout ${reservation.checkoutId} threw`, error);
          throw processorFailed("answer the pending Checkout");
        });
      if (url === null) {
        throw new ActionError(
          "conflict",
          "the pending Checkout is completed or closed; its subscription starts once its payment is reported",
        );
      }
      // Recorded once by its ID, also when the call that created the Checkout could not record it.
      await recordAction(deps, billing, scope, {
        id: `obh_${reservation.attemptId}`,
        action: "checkout_started",
        reference: reservation.checkoutId,
      });
      return { url, expiresAt: reservation.expiresAt };
    }
    // A new reservation, or one whose creation's outcome is unknown, tried again with its attempt.
    const created = await billing.processor
      .createSubscriptionCheckout({
        reservation,
        successUrl: organizationBillingPage(billing.returnOrigin, scope.organizationId, {
          checkout: "completed",
        }),
        cancelUrl: organizationBillingPage(billing.returnOrigin, scope.organizationId, {
          checkout: "canceled",
        }),
      })
      .catch((error: unknown) => {
        logError(`the Checkout of attempt ${reservation.attemptId} threw`, error);
        return { status: "unknown" } as const;
      });
    if (created.status === "refused") {
      await billing.store.releaseRefusedCheckout(scope.organizationId, reservation.attemptId);
      throw processorFailed("start a Checkout");
    }
    if (created.status === "unknown") throw processorFailed("answer whether it started a Checkout");
    const recorded = await billing.store.recordCheckoutId(
      scope.organizationId,
      reservation.attemptId,
      created.id,
    );
    if (recorded === "gone") {
      throw new ActionError(
        "conflict",
        "the organization's Checkout ended meanwhile; read its billing again",
      );
    }
    // Once its ID is recorded, before anything else can fail: answering the pending one again,
    // as a retry does, starts none (ADR 0080).
    countFunnelStep(deps.funnelCounts, "checkout_started", deps.clock.now());
    await recordAction(deps, billing, scope, {
      id: `obh_${reservation.attemptId}`,
      action: "checkout_started",
      reference: created.id,
    });
    return { url: created.url, expiresAt: reservation.expiresAt };
  },
});

export const billingPreviewUpgrade = defineApiAction({
  kind: "api",
  name: "billing.previewUpgrade",
  description:
    `Preview moving the subscription of ${selects} at once to a plan of billing.plans with more ` +
    "emails: answers the prorated amount charged now, the emails it " +
    "adds to the current allowance period (the difference, times the share of the period left), " +
    "and a quote to confirm with billing.confirmUpgrade before it expires. Nothing changes until " +
    "then. Refused with conflict while a plan change is scheduled, while an invoice awaits " +
    "payment, and while the current period has no paid invoice recorded." +
    ADMIN_ONLY,
  method: "POST",
  path: "/api/organization/billing/upgrade/preview",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: WRITE_ERRORS,
  input: z.strictObject({ emailsPerMonth: emailsPerMonthField }),
  output: z.object({
    quoteId: z.string().describe("What billing.confirmUpgrade confirms."),
    plan: planSchema,
    amountDueCents: z.number().int().describe("Charged at once when it is confirmed."),
    currency: z.literal("usd"),
    emailsAdded: z
      .number()
      .int()
      .describe("Emails added to the current allowance period once the charge is paid."),
    effectiveAt: z.number().int().describe("The instant the upgrade is prorated from."),
    expiresAt: z.number().int().describe("When the quote can no longer be confirmed."),
  }),
  example: { emailsPerMonth: 50_000 },
  handler: async ({ scope, deps }, input) => {
    const billing = billingOf(deps);
    const subscription = inForce(await recordOf(billing, scope));
    const refusal = upgradeRefusal(subscription);
    if (refusal !== null) throw refusal;
    const current = currentPlan(subscription);
    const plan = planNamed(await plansOf(billing, scope.organizationId), input.emailsPerMonth);
    if (plan.emailsPerMonth <= current.emailsPerMonth) {
      throw new ActionError("validation_error", "an upgrade moves to a plan with more emails", [
        {
          path: "emailsPerMonth",
          message: "must be more than the current plan's emails per month",
        },
      ]);
    }
    const now = deps.clock.now();
    await recordSold(billing, plan, now);
    const preview = await billing.processor
      .previewUpgrade(referencesOf(subscription), plan.priceId)
      .catch((error: unknown) => {
        logError(`previewing an upgrade of organization ${scope.organizationId} threw`, error);
        throw processorFailed("preview the upgrade");
      });
    if (preview === null) {
      throw new ActionError("conflict", "the payment processor does not offer this upgrade now");
    }
    if (preview.fromPriceId !== subscription.priceId || preview.toPriceId !== plan.priceId) {
      throw new ActionError("conflict", "the subscription changed meanwhile; preview again");
    }
    const facts = await allowanceFactsOf(billing, scope.organizationId);
    const period = facts === null ? null : paidAllowancePeriodAt(facts, preview.prorationAt);
    const emailsAdded =
      facts === null ? null : upgradeEmailsAt(facts, plan.emailsPerMonth, preview.prorationAt);
    if (period === null || emailsAdded === null || period.end <= now) throw noPaidPeriod();
    const quote: SubscriptionUpgradeQuote = {
      ...preview,
      quoteId: deps.ids.next("quo"),
      organizationId: scope.organizationId,
      subscriptionId: subscription.subscriptionId,
      userId: scope.userId,
      expiresAt: Math.min(now + UPGRADE_QUOTE_TTL_MS, period.end),
    };
    await billing.store.recordUpgradeQuote(quote);
    return {
      quoteId: quote.quoteId,
      plan: termsOf(plan),
      amountDueCents: quote.amountDueCents,
      currency: quote.currency,
      emailsAdded,
      effectiveAt: quote.prorationAt,
      expiresAt: quote.expiresAt,
    };
  },
});

/** Why a quote that was not yet sent cannot be confirmed now, re-reading what its preview read. */
async function confirmationRefusal(
  billing: AvailableBilling,
  scope: OrganizationScope,
  quote: SubscriptionUpgradeQuote,
  now: number,
): Promise<ActionError | null> {
  const subscription = (await recordOf(billing, scope)).subscription;
  if (
    subscription === null ||
    subscription.endedAt !== null ||
    subscription.subscriptionId !== quote.subscriptionId
  ) {
    return new ActionError("conflict", "the subscription changed meanwhile; preview again");
  }
  const refusal = upgradeRefusal(subscription);
  if (refusal !== null) return refusal;
  const facts = await allowanceFactsOf(billing, scope.organizationId);
  const period = facts === null ? null : paidAllowancePeriodAt(facts, quote.prorationAt);
  if (period === null) return noPaidPeriod();
  if (period.end <= now) {
    return new ActionError(
      "conflict",
      "the quote's allowance period has ended; preview the upgrade again",
    );
  }
  return null;
}

/**
 * Whether the processor's state of the quote's subscription shows no trace of a confirmation tried
 * before (ADR 0012: look up before trying again): still on the quote's price with no invoice
 * awaiting payment, so the first try upgraded nothing, and the confirmation is checked as a first.
 * An upgrade moves the price once paid and leaves its invoice awaiting payment until then.
 */
async function noTraceOfFirstTry(
  billing: AvailableBilling,
  quote: SubscriptionUpgradeQuote,
): Promise<boolean> {
  let state;
  try {
    state = await billing.processor.subscriptionState(quote.subscriptionId);
  } catch (error) {
    logError(`reading the subscription of upgrade quote ${quote.quoteId} threw`, error);
    throw new ActionError(
      "payment_processor_failed",
      "the payment processor did not answer; confirm again with the same quote",
    );
  }
  return (
    state !== null &&
    state.priceId === quote.fromPriceId &&
    !state.invoices.some((i) => i.status === "draft" || i.status === "open")
  );
}

export const billingConfirmUpgrade = defineApiAction({
  kind: "api",
  name: "billing.confirmUpgrade",
  description:
    `Confirm the upgrade quote of billing.previewUpgrade for ${selects}, as the admin who asked ` +
    "for it: the subscription moves to the quoted plan at once, prorated from the quoted instant, " +
    "and the amount is charged now. While that payment is pending the old plan stays in force; " +
    "the allowance rises only once the processor reports it paid, and `paymentUrl` is where an " +
    "admin completes a payment that needs them. Refused with conflict once the quote expired or " +
    "was used, once its allowance period ended, while a plan change is scheduled, while an invoice " +
    "awaits payment, and when the processor refuses it. After an unknown outcome, calling again " +
    "with the same quote within 23 hours never upgrades twice: when the processor shows the " +
    "first try, it answers what that did and its invoice is recorded; else the call is checked " +
    "as a first one." +
    ADMIN_ONLY,
  method: "POST",
  path: "/api/organization/billing/upgrade/confirm",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: WRITE_ERRORS,
  input: z.strictObject({
    quoteId: z.string().min(1).max(128).describe("The quote billing.previewUpgrade answered."),
  }),
  output: z.object({
    status: z.literal("submitted"),
    paymentStatus: z.enum(["paid", "pending"]),
    paymentUrl: z.string().nullable(),
  }),
  example: { quoteId: "quo_..." },
  handler: async ({ scope, deps }, input) => {
    const billing = billingOf(deps);
    const now = deps.clock.now();
    const claim = await billing.store.claimUpgradeQuote(
      scope.organizationId,
      input.quoteId,
      scope.userId,
      now,
    );
    switch (claim.outcome) {
      case "not_found":
        throw new ActionError("not_found", "upgrade quote not found");
      case "expired":
        throw new ActionError(
          "conflict",
          "the quote expired or is stale; preview the upgrade again",
        );
      case "used":
        throw new ActionError("conflict", "the quote's upgrade was submitted already");
      case "another_in_progress":
        throw new ActionError("conflict", "another upgrade of the organization is being confirmed");
      case "claimed":
        break;
    }
    const { quote } = claim;
    const release = () => billing.store.releaseUpgradeQuote(scope.organizationId, quote.quoteId);
    // A confirmation tried again after it was sent is checked again only when the processor
    // shows no trace of the first try; else that upgrade changed what the checks read, and the
    // processor answers what it did, or stale or refused when the trace is another change's.
    if (claim.attempted !== true || (await noTraceOfFirstTry(billing, quote))) {
      const refusal =
        quote.expiresAt <= now
          ? new ActionError("conflict", "the quote expired or is stale; preview the upgrade again")
          : await confirmationRefusal(billing, scope, quote, now);
      if (refusal !== null) {
        // An attempted quote keeps its claim, which holds off another quote's confirmation until
        // it expires: a confirmation of one in flight could leave no trace yet.
        if (claim.attempted !== true) await release();
        throw refusal;
      }
      if (claim.attempted !== true) {
        await billing.store.markUpgradeAttempted(scope.organizationId, quote.quoteId, now);
      }
    }
    const outcome = await billing.processor.confirmUpgrade(quote).catch((error: unknown) => {
      logError(`confirming upgrade quote ${quote.quoteId} threw`, error);
      return { status: "unknown" } as const;
    });
    switch (outcome.status) {
      case "stale":
        await release();
        throw new ActionError("conflict", "the subscription changed meanwhile; preview again");
      case "refused":
        // As when a plan change it has not reported yet is scheduled, or the subscription ended.
        await release();
        throw new ActionError(
          "conflict",
          "the payment processor refused the upgrade: read the organization's billing again, and cancel a scheduled plan change first",
        );
      case "unknown":
        // Confirming again with the same quote is keyed by it, and the quote is attempted.
        throw new ActionError(
          "payment_processor_failed",
          "the payment processor did not answer; confirm again with the same quote",
        );
      case "submitted":
        break;
    }
    const recorded = await billing.store.recordUpgradeInvoice(
      scope.organizationId,
      quote.quoteId,
      outcome.invoiceId,
    );
    if (recorded !== "recorded") {
      // Submitted, so answered as such; an invoice not recorded as the quote's adds nothing.
      logError(
        `upgrade quote ${quote.quoteId} returned invoice ${outcome.invoiceId}, which could not be recorded as its own: ${recorded}`,
      );
    }
    // Recorded before the push: once the invoice is the quote's, a retry answers `used`, so a push
    // that hangs must not keep the history from being written.
    await recordAction(deps, billing, scope, {
      id: `obh_${quote.quoteId}`,
      action: "upgrade_confirmed",
      reference: outcome.invoiceId,
    });
    if (recorded === "recorded") {
      // The event that recorded the invoice paid may have pushed the allowance before the invoice
      // counted as the upgrade's. The record left a push due, made here at once; one that fails
      // is logged and left to the minute job, and the upgrade is answered submitted.
      await pushOrganizationAllowance(
        billing.budgetSources,
        billing.budget,
        scope.organizationId,
        deps.clock.now(),
      ).catch((error: unknown) => {
        logError(`the allowance of organization ${scope.organizationId} was not pushed`, error);
      });
    }
    return {
      status: "submitted" as const,
      paymentStatus: outcome.paymentStatus,
      paymentUrl: outcome.paymentUrl,
    };
  },
});

export const billingSchedulePlanChange = defineApiAction({
  kind: "api",
  name: "billing.schedulePlanChange",
  description:
    `Schedule a plan change of the subscription of ${selects} for the end of its current period: ` +
    "a plan of billing.plans with fewer emails. The current plan stays in force until then, and " +
    "billing.cancelPlanChange cancels it. A plan with more emails is an upgrade " +
    "(billing.previewUpgrade). " +
    "Scheduling the plan already scheduled answers it again, and another plan replaces it. " +
    "Refused with conflict for a subscription cancelled to end at renewal. Cancelling the " +
    "subscription in the customer portal drops the change, and undoing that does not restore it: " +
    "schedule it again." +
    ADMIN_ONLY,
  method: "POST",
  path: "/api/organization/billing/plan-change",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: WRITE_ERRORS,
  input: z.strictObject({ emailsPerMonth: emailsPerMonthField }),
  output: z.object({
    scheduledChange: z.object({ plan: planSchema, at: z.number().int() }),
  }),
  example: { emailsPerMonth: 10_000 },
  handler: async ({ scope, deps }, input) => {
    const billing = billingOf(deps);
    const subscription = inForce(await recordOf(billing, scope));
    if (subscription.endsAtRenewal) {
      throw new ActionError("conflict", "the subscription is cancelled to end at renewal");
    }
    const plan = planNamed(await plansOf(billing, scope.organizationId), input.emailsPerMonth);
    const current = currentPlan(subscription);
    if (plan.priceId === subscription.priceId) {
      throw new ActionError("validation_error", "the subscription is on this plan already", [
        { path: "emailsPerMonth", message: "must name another plan than the current one" },
      ]);
    }
    if (plan.emailsPerMonth >= current.emailsPerMonth) {
      throw new ActionError(
        "validation_error",
        "a plan with more emails is an upgrade: preview it",
        [{ path: "emailsPerMonth", message: "must be fewer than the current plan's" }],
      );
    }
    await recordSold(billing, plan, deps.clock.now());
    const outcome = await billing.processor
      .schedulePlanChange(referencesOf(subscription), plan.priceId)
      .catch((error: unknown) => {
        logError(`scheduling a plan change of organization ${scope.organizationId} threw`, error);
        return { status: "unknown" } as const;
      });
    if (outcome.status === "refused") throw processorFailed("accept the plan change");
    if (outcome.status === "unknown") {
      throw new ActionError(
        "payment_processor_failed",
        "the payment processor did not answer; schedule the change again",
      );
    }
    // Keyed by the schedule and its change, so scheduling the same change again records it once.
    await recordAction(deps, billing, scope, {
      id: `obh_${outcome.scheduleId}_${outcome.change.priceId}_${outcome.change.at}`,
      action: "plan_change_scheduled",
      reference: outcome.scheduleId,
    });
    return { scheduledChange: { plan: termsOf(plan), at: outcome.change.at } };
  },
});

export const billingCancelPlanChange = defineApiAction({
  kind: "api",
  name: "billing.cancelPlanChange",
  description:
    `Cancel the plan change scheduled for the subscription of ${selects}, so it renews on its ` +
    "current plan. With none scheduled it changes nothing and answers `cancelled: false`. " +
    "Cancelling the subscription itself is done in the customer portal (billing.portal)." +
    ADMIN_ONLY,
  method: "POST",
  path: "/api/organization/billing/plan-change/cancel",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: WRITE_ERRORS,
  input: z.strictObject({}),
  output: z.object({
    cancelled: z.boolean().describe("Whether a scheduled change was cancelled."),
  }),
  example: {},
  handler: async ({ scope, deps }) => {
    const billing = billingOf(deps);
    const subscription = inForce(await recordOf(billing, scope));
    const outcome = await billing.processor
      .cancelScheduledPlanChange(referencesOf(subscription))
      .catch((error: unknown) => {
        logError(`cancelling the plan change of organization ${scope.organizationId} threw`, error);
        return { status: "unknown" } as const;
      });
    if (outcome.status === "refused") throw processorFailed("cancel the plan change");
    if (outcome.status === "unknown") {
      throw new ActionError(
        "payment_processor_failed",
        "the payment processor did not answer; cancel the change again",
      );
    }
    if (outcome.status === "none") return { cancelled: false };
    await recordAction(deps, billing, scope, {
      id: deps.ids.next("obh"),
      action: "plan_change_cancelled",
      reference: null,
    });
    return { cancelled: true };
  },
});

export const billingPortal = defineApiAction({
  kind: "api",
  name: "billing.portal",
  description:
    `Open the payment processor's customer portal for the subscription of ${selects}: answers its ` +
    "URL, where an admin changes the payment method, reads invoices, and cancels the subscription " +
    "at the end of its period, which drops a scheduled plan change (undoing it does not restore " +
    "the change). While a renewal's payment is failing, adding a card there can pay its open " +
    "invoice right away, though the portal mentions only future payments. Plan changes are not " +
    "made there: they are billing.previewUpgrade and billing.schedulePlanChange. Refused with " +
    "conflict once the subscription ended." +
    ADMIN_ONLY,
  method: "POST",
  path: "/api/organization/billing/portal",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: WRITE_ERRORS,
  input: z.strictObject({}),
  output: z.object({ url: z.string().describe("The customer portal, to open in a browser.") }),
  example: {},
  handler: async ({ scope, deps }) => {
    const billing = billingOf(deps);
    const subscription = inForce(await recordOf(billing, scope));
    const outcome = await billing.processor
      .createPortalSession(
        referencesOf(subscription),
        organizationBillingPage(billing.returnOrigin, scope.organizationId),
      )
      .catch((error: unknown) => {
        logError(`opening the portal of organization ${scope.organizationId} threw`, error);
        return { status: "unknown" } as const;
      });
    if (outcome.status !== "created") throw processorFailed("open the customer portal");
    await recordAction(deps, billing, scope, {
      id: deps.ids.next("obh"),
      action: "portal_opened",
      reference: outcome.id,
    });
    return { url: outcome.url };
  },
});

/** The organization billing actions, in the order the reference lists them. */
export const organizationBillingActions: readonly ApiAction[] = [
  billingGet,
  billingHistory,
  billingPlans,
  billingCheckout,
  billingPreviewUpgrade,
  billingConfirmUpgrade,
  billingSchedulePlanChange,
  billingCancelPlanChange,
  billingPortal,
];
