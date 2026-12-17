-- SPDX-License-Identifier: AGPL-3.0-only
-- An organization's subscription and its billing records (ADR 0068). Processor IDs (customer,
-- subscription, price, invoice, Checkout) are opaque references; no credential
-- and no hosted page's URL is stored. Nothing here is deleted by ADR 0064's purge: an organization
-- and its billing records outlive its workspaces, and a user referenced here is set to null when
-- ADR 0064 deletes them.

-- When the organization's first paid subscription invoice was recorded: the write that sets it
-- clears the operator's allowance, once, so a subscription that lapses later does not fall back
-- to an unpaid allowance.
ALTER TABLE organizations ADD COLUMN first_paid_at INTEGER;

-- Each price's terms, recorded by price ID when the control plane first offers it. A
-- subscription's allowance uses this record, so moving a lookup key to a new price changes
-- nothing for subscriptions on the old one; an invoice of a price with no record grants nothing.
CREATE TABLE subscription_prices (
  price_id TEXT PRIMARY KEY,
  emails_per_month INTEGER NOT NULL CHECK (emails_per_month > 0),
  interval TEXT NOT NULL CHECK (interval IN ('month', 'year')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);

-- Subscriptions as read back from the processor. An organization has at most one that has neither
-- ended nor been refused; a second one that completes anyway is kept refused for good, so it never
-- grants, and the caller cancels and refunds it. What a read replaces is written only by a read no
-- older than `read_at`; an end is never taken back.
CREATE TABLE organization_subscriptions (
  subscription_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  customer_id TEXT NOT NULL,
  second_subscription INTEGER NOT NULL DEFAULT 0 CHECK (second_subscription IN (0, 1)),
  status TEXT NOT NULL
    CHECK (status IN ('active', 'incomplete', 'payment_due', 'unpaid', 'paused', 'ended')),
  price_id TEXT NOT NULL,
  billing_cycle_anchor INTEGER NOT NULL,
  renews_at INTEGER,
  ends_at_renewal INTEGER NOT NULL CHECK (ends_at_renewal IN (0, 1)),
  ended_at INTEGER,
  read_at INTEGER NOT NULL,
  CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);

CREATE UNIQUE INDEX organization_subscriptions_in_force ON organization_subscriptions (organization_id)
WHERE ended_at IS NULL AND second_subscription = 0;

CREATE INDEX organization_subscriptions_by_organization ON organization_subscriptions (organization_id, second_subscription, ended_at);

-- The subscription's invoices, as facts: the paid, uncollectible, and void times are never taken
-- back, the first refund or dispute time is kept, a failed payment attempt stays read, and the
-- price, status, and line are the newest read's. For an invoice read awaiting payment, the end of
-- its lending window and the first read of the subscription as unpaid or paused, or its
-- collection as paused, are recorded once (ADR 0068). Each of the two mails ADR 0068 sends about
-- a renewal whose payment fails is marked once.
CREATE TABLE subscription_invoices (
  invoice_id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES organization_subscriptions (subscription_id),
  price_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'uncollectible', 'void')),
  paid_at INTEGER,
  marked_uncollectible_at INTEGER,
  voided_at INTEGER,
  payment_failed INTEGER NOT NULL DEFAULT 0 CHECK (payment_failed IN (0, 1)),
  reversed_at INTEGER,
  line_start INTEGER,
  line_end INTEGER,
  lending_window_end INTEGER,
  halted_at INTEGER,
  payment_failed_mailed_at INTEGER,
  lending_ended_mailed_at INTEGER,
  CHECK ((line_start IS NULL) = (line_end IS NULL))
);

CREATE INDEX subscription_invoices_by_subscription ON subscription_invoices (subscription_id);

-- The organization's one pending subscription Checkout, until it expires or its subscription is
-- recorded.
CREATE TABLE subscription_checkouts (
  organization_id TEXT PRIMARY KEY REFERENCES organizations (id),
  attempt_id TEXT NOT NULL UNIQUE,
  price_id TEXT NOT NULL,
  user_id TEXT REFERENCES users (id),
  expires_at INTEGER NOT NULL,
  checkout_id TEXT UNIQUE
);

-- Upgrade quotes, stored before the processor is asked to upgrade, with the invoice it returned.
-- At most one quote of an organization is claimed for confirmation at a time.
CREATE TABLE subscription_upgrade_quotes (
  quote_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  subscription_id TEXT NOT NULL,
  user_id TEXT REFERENCES users (id),
  from_price_id TEXT NOT NULL,
  to_price_id TEXT NOT NULL,
  amount_due_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  proration_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1)),
  invoice_id TEXT UNIQUE
);

CREATE INDEX subscription_upgrade_quotes_by_organization ON subscription_upgrade_quotes (organization_id);

-- Each billing action an organization admin took, with the processor reference it created or named.
CREATE TABLE organization_billing_history (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations (id),
  user_id TEXT REFERENCES users (id),
  action TEXT NOT NULL,
  reference TEXT,
  at INTEGER NOT NULL
);

CREATE INDEX organization_billing_history_by_organization ON organization_billing_history (organization_id, at);

-- ADR 0064's purge nulls the user of these rows; the indexes keep it from scanning them.
CREATE INDEX subscription_checkouts_by_user ON subscription_checkouts (user_id)
  WHERE user_id IS NOT NULL;
CREATE INDEX subscription_upgrade_quotes_by_user ON subscription_upgrade_quotes (user_id)
  WHERE user_id IS NOT NULL;
CREATE INDEX organization_billing_history_by_user ON organization_billing_history (user_id)
  WHERE user_id IS NOT NULL;
