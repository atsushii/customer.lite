// SPDX-License-Identifier: AGPL-3.0-only
import { ManualClock } from "@customer-lite/core/testing";
import {
  createFakeSubscriptionProcessor,
  describeSubscriptionProcessor,
} from "@customer-lite/testing-contracts";
import type { SubscriptionPlan } from "@customer-lite/core";

// The fake subscription processor the billing tests use passes the contract the Stripe adapter
// runs too (ADR 0068), so what the tests show of the billing actions holds against either: with an
// upgrade's invoice paid at once, and left awaiting payment.

const plans = {
  monthly: plan("price_monthly_20k", 20_000, "month", 2_000),
  higher: plan("price_monthly_50k", 50_000, "month", 4_500),
  annual: plan("price_annual_20k", 20_000, "year", 20_000),
};

function plan(
  priceId: string,
  emailsPerMonth: number,
  interval: "month" | "year",
  amountCents: number,
): SubscriptionPlan {
  return { priceId, emailsPerMonth, interval, amountCents, currency: "usd" };
}

for (const upgradePayment of ["paid", "pending"] as const) {
  describeSubscriptionProcessor(`fake, its upgrades ${upgradePayment}`, () => {
    const clock = new ManualClock(Date.UTC(2027, 0, 20, 9));
    const fake = createFakeSubscriptionProcessor({
      clock,
      plans: Object.values(plans),
      upgradePayment,
    });
    let organizations = 0;
    return {
      processor: fake.processor,
      plans,
      now: () => clock.now(),
      async subscribe(p) {
        const created = await fake.processor.createSubscriptionCheckout({
          reservation: {
            organizationId: `org_fake_${++organizations}`,
            attemptId: `att_fake_${organizations}`,
            priceId: p.priceId,
            userId: "usr_fake",
            expiresAt: clock.now() + 3_600_000,
            checkoutId: null,
          },
          successUrl: "https://app.example.test/billing",
          cancelUrl: "https://app.example.test/billing",
        });
        if (created.status !== "created") throw new Error("no Checkout");
        return fake.referencesOf(fake.completeCheckout(created.id));
      },
      async payCheckout(checkoutId) {
        fake.completeCheckout(checkoutId);
      },
      async cancelAtRenewal(subscription) {
        fake.cancelAtRenewal(subscription.subscriptionId);
      },
      async endNow(subscription) {
        fake.endNow(subscription.subscriptionId);
      },
      async openRenewal(subscription) {
        const state = await fake.processor.subscriptionState(subscription.subscriptionId);
        if (state?.renewsAt == null) throw new Error("no renewal");
        clock.set(state.renewsAt);
        fake.openRenewal(subscription.subscriptionId);
      },
      async payInvoice(invoiceId) {
        fake.payInvoice(invoiceId);
      },
    };
  });
}
