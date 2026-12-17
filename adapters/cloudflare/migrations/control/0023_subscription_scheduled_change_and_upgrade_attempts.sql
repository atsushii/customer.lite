-- SPDX-License-Identifier: AGPL-3.0-only
-- The plan change a subscription has scheduled for the end of its period (ADR 0068), as the
-- newest read of the processor reports it: the price it moves to and when, both null when none is
-- scheduled. It changes no entitlement; the billing page shows it, and an upgrade is refused while
-- one is scheduled.
ALTER TABLE organization_subscriptions ADD COLUMN scheduled_price_id TEXT;
ALTER TABLE organization_subscriptions ADD COLUMN scheduled_change_at INTEGER;

-- When an upgrade quote's confirmation was first sent to the processor; null until then. From then
-- on its outcome may be an upgrade, so its admin can confirm it again, keyed by the quote, to
-- record the invoice the processor answers, also once the quote expired or a paid upgrade moved
-- the subscription off its from price (ADR 0068).
ALTER TABLE subscription_upgrade_quotes ADD COLUMN attempted_at INTEGER;
