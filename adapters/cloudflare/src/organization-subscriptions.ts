// SPDX-License-Identifier: AGPL-3.0-only
// Which of an organization's subscriptions count (ADR 0068), as SQL fragments shared by the
// billing store, which writes them, and the budget sources, which read the allowance from them.
// Each takes the organization's ID as `?1`.

/** A subscription not refused as a second one: only such a subscription ever grants. */
export const NOT_REFUSED = "second_subscription = 0";

/** The organization's subscription in force: not ended and not refused. */
export const IN_FORCE = `organization_id = ?1 AND ended_at IS NULL AND ${NOT_REFUSED}`;

/**
 * The organization's latest subscription not refused, as a subquery of its ID: the one in force,
 * else the one that ended last.
 */
export const LATEST_SUBSCRIPTION = `SELECT subscription_id FROM organization_subscriptions
  WHERE organization_id = ?1 AND ${NOT_REFUSED}
  ORDER BY ended_at IS NULL DESC, ended_at DESC, subscription_id LIMIT 1`;

/**
 * The time of the organization's first paid invoice of a recorded price, of a subscription not
 * refused, as a scalar subquery; null while there is none.
 */
export const FIRST_PAID = `(SELECT min(i.paid_at) FROM subscription_invoices i
  JOIN organization_subscriptions s ON s.subscription_id = i.subscription_id
  JOIN subscription_prices p ON p.price_id = i.price_id
  WHERE s.organization_id = ?1 AND s.${NOT_REFUSED} AND i.paid_at IS NOT NULL)`;
