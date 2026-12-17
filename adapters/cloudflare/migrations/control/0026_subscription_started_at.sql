-- SPDX-License-Identifier: AGPL-3.0-only
-- When each subscription started (ADR 0068), as the processor reports it: no change of plan or
-- interval moves it, unlike the billing cycle anchor, and the second-subscription rule reads it.
-- A row recorded before this column takes its anchor, which is never earlier than its start, so
-- the rule refuses no more than it did; the row's next read lowers it to the true start. A row an
-- older Worker writes after this runs, with no start, is read by its anchor.
ALTER TABLE organization_subscriptions ADD COLUMN started_at INTEGER;
UPDATE organization_subscriptions SET started_at = billing_cycle_anchor;
