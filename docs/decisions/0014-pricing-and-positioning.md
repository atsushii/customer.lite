# 0014. Single-plan pricing by emails per month, and dated positioning against Customer.io

- Status: Accepted
- Date: 2026-11-08
- Supersedes: [0001](0001-positioning-and-pricing.md)

## Context

Customer.lite targets indie developers and small SaaS teams, at small scale, looking for an alternative to Customer.io. The positioning was decided after comparing Customer.io Essentials' published prices (checked 2026-11-07); those figures, and the estimated cost of sending an email and ingesting an event on the managed service that the prices were set against, are kept in the private repository's notes (`docs/cloud/cost-model.md`), which the open-source edition leaves out. Events, not emails, are the main platform cost driver.

## Decision

- **One plan with every feature.** Unlimited profiles under fair use. The price is set by an emails-per-month slider:

  | Emails/month | Price/month |
  | --- | --- |
  | 10k | $9 |
  | 20k | $15 |
  | 35k | $19 |
  | 50k | $29 |
  | 75k | $39 |
  | 100k | $55 |
  | 150k | $79 |
  | 200k | $99 |
  | 300k | $149 |
  | 450k | $219 |
  | 600k | $279 |
  | 800k | $369 |
  | 1M | $449 |

  Steps above 1M are not set yet; beyond the top step the page says "email us".
- **Events** are capped at about 8× the plan's emails, with the behaviour past the cap in [ADR 0013](0013-workspace-budget-and-plan-limits.md). There are no overage charges.
- **Yearly billing** gives two months free.
- **No free tier, no trial, no developer mode.** The minimum is $9/month.
- **No enterprise plan**, no sales process, no invoicing.
- **Dedicated IP add-on** at high volume, about $40/month.
- **Positioning:** against Customer.io and similar services. Any public price comparison names the scenario and the date the competitor's price was checked, and never claims an advantage in every scenario; under the amendment of 2026-11-20 none is published. Publicly, Customer.lite is described by how it differs: one plan with every feature, priced by emails sent, with unlimited profiles under fair use. The comparisons behind this positioning, with their scenarios and figures, are kept in the private repository's notes.
- AI assistance comes from the user's own assistant through MCP. The MVP has no in-product LLM and no LLM cost.

## Consequences

- Metering and limits follow [ADR 0012](0012-unknown-outcomes-and-metering.md) and [ADR 0013](0013-workspace-budget-and-plan-limits.md).
- Price comparisons are re-checked and re-dated when published or updated.
- Open: refund policy (a draft is in the managed service's Terms of Service, section 5, pending legal review); price steps above 1M; whether workflow runs need their own fair-use limit.

Amendment (2026-11-20, the maintainer's decision): no public price comparison against competitors is published, on the public site or elsewhere. The rules above for dated, scenario-bound comparisons apply only if that decision changes.

Amendment (2026-11-22, the maintainer's decision): Customer.io's prices and the priced scenarios that were in this ADR's Context and Positioning moved to the private repository's notes, so the public repository carries no competitor price, following the amendment of 2026-11-20. The decision above is unchanged.

Amendment (2026-11-22, the maintainer's decision): the comparative wording that was in this ADR's Context and Positioning (who costs less in which scenario) moved to the private repository's notes, so the public repository makes no claim about who costs less. Unlike the amendment above, this one rewords the decision: Positioning is now stated as how Customer.lite differs, as the amendment of 2026-11-20 requires. Its intent is unchanged, and the notes keep its original wording.

Amendment (2026-11-26, [ADR 0063](0063-budget-before-billing-and-credits.md); the maintainer's decision of 2026-11-26): beside the plan, a workspace can buy a credit pack (an organization since [ADR 0068](0068-organization-billing-and-plan-changes.md)'s amendment of 2026-11-29: credits belong to the organization) of 10,000 emails for $10, paid in advance through Stripe. Credits expire after 180 days, pending legal confirmation before any is sold. (For production, ADR 0063's amendment of 2026-12-06, "credit packs in production", settles it.) Nothing is charged automatically past the allowance, so "no overage charges" stands. How credits are used, carried over, and lost is in ADR 0063 (Proposed).

Amendment (2026-11-27, pending [ADR 0068](0068-organization-billing-and-plan-changes.md), Proposed): plans are subscriptions of an organization through Stripe, at most one per organization, with the annual price (two months free) set in the Stripe Price, never in code. "No invoicing" means no manual or sales-negotiated invoices; the invoices Stripe issues automatically for a subscription are allowed. An annual plan's allowance stays monthly, in months anchored to the subscription's billing cycle anchor (decided by the maintainer, 2026-11-27; ADR 0068 defines them); a change between monthly and annual billing takes effect at the end of the subscription period. The plan's prices, the credit pack, and "no overage charges" are unchanged.

Amendment (2026-11-28, [ADR 0068](0068-organization-billing-and-plan-changes.md), "Monthly plans only at launch"; the maintainer's decision of 2026-11-28): only monthly plans are sold at launch. Yearly billing, two months free, is offered later, set in Stripe Prices; until then the site and `cloud/config/pricing.json` show no yearly price.

Amendment (2026-12-06, decided on the maintainer's behalf): no dedicated IP add-on is sold now; it is revisited when a customer needs one at high volume. Until then the Decision's "Dedicated IP add-on at high volume, about $40/month" is not offered, and every workspace sends from the provider's shared infrastructure ([ADR 0024](0024-ses-and-sender-protection.md)). Offering one needs a new amendment with its price.

Amendment (2026-12-18, the maintainer's decision): the cost estimates that were in this ADR's Context (the platform's cost per email and per event) moved to the private repository's notes, so the public repository carries no internal cost estimate. The decision above is unchanged.
