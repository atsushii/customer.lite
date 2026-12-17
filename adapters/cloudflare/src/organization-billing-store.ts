// SPDX-License-Identifier: AGPL-3.0-only
import type {
  BillingHistoryEntry,
  OrganizationBillingStore,
  SubscriptionCheckoutReservation,
  SubscriptionInvoice,
  SubscriptionPlan,
  SubscriptionState,
  SubscriptionUpgradeQuote,
} from "@customer-lite/core";
import { UPGRADE_RETRY_WINDOW_MS } from "@customer-lite/core";
import {
  FIRST_PAID,
  IN_FORCE,
  LATEST_SUBSCRIPTION,
  NOT_REFUSED,
} from "./organization-subscriptions";

interface CheckoutRow {
  organization_id: string;
  attempt_id: string;
  price_id: string;
  user_id: string | null;
  expires_at: number;
  checkout_id: string | null;
}

const reservationOf = (row: CheckoutRow): SubscriptionCheckoutReservation => ({
  organizationId: row.organization_id,
  attemptId: row.attempt_id,
  priceId: row.price_id,
  userId: row.user_id,
  expiresAt: row.expires_at,
  checkoutId: row.checkout_id,
});

interface QuoteRow {
  quote_id: string;
  organization_id: string;
  subscription_id: string;
  user_id: string | null;
  from_price_id: string;
  to_price_id: string;
  amount_due_cents: number;
  currency: "usd";
  proration_at: number;
  expires_at: number;
}

const quoteOf = (row: QuoteRow): SubscriptionUpgradeQuote => ({
  quoteId: row.quote_id,
  organizationId: row.organization_id,
  subscriptionId: row.subscription_id,
  userId: row.user_id,
  fromPriceId: row.from_price_id,
  toPriceId: row.to_price_id,
  amountDueCents: row.amount_due_cents,
  currency: row.currency,
  prorationAt: row.proration_at,
  expiresAt: row.expires_at,
});

const QUOTE_COLUMNS = `quote_id, organization_id, subscription_id, user_id, from_price_id,
  to_price_id, amount_due_cents, currency, proration_at, expires_at`;

interface PriceRow {
  price_id: string;
  emails_per_month: number;
  interval: "month" | "year";
  amount_cents: number;
  currency: "usd";
}

const planOf = (row: PriceRow): SubscriptionPlan => ({
  priceId: row.price_id,
  emailsPerMonth: row.emails_per_month,
  interval: row.interval,
  amountCents: row.amount_cents,
  currency: row.currency,
});

interface SubscriptionRow {
  subscription_id: string;
  organization_id: string;
  customer_id: string;
  status: SubscriptionState["status"];
  price_id: string;
  renews_at: number | null;
  ends_at_renewal: number;
  ended_at: number | null;
  scheduled_price_id: string | null;
  scheduled_change_at: number | null;
}

interface RecordedInvoiceRow {
  invoice_id: string;
  price_id: string;
  status: SubscriptionInvoice["status"];
  payment_failed: number;
  line_start: number | null;
  line_end: number | null;
  lending_window_end: number | null;
  upgrade: number;
}

/** The column that marks each mail about an invoice as sent (ADR 0068). */
const MAIL_COLUMNS = {
  payment_failed: "payment_failed_mailed_at",
  lending_ended: "lending_ended_mailed_at",
} as const;

/** The earlier of two times, either of which may be null. */
const earlier = (a: string, b: string) => `min(coalesce(${a}, ${b}), coalesce(${b}, ${a}))`;

/**
 * The D1 control plane's billing records of organizations (ADR 0068). Every write that checks a
 * rule is one conditional statement or one batch, which D1 runs as a transaction, so concurrent
 * requests cannot pass it: one pending Checkout and one subscription in force per organization,
 * one claimed quote. Schema: migrations/control/0018 and 0023.
 */
export function createD1OrganizationBillingStore(db: D1Database): OrganizationBillingStore {
  return {
    async subscriptionOf(organizationId) {
      const row = await db
        .prepare(
          `SELECT organization_id, customer_id, subscription_id FROM organization_subscriptions
           WHERE ${IN_FORCE}`,
        )
        .bind(organizationId)
        .first<{ organization_id: string; customer_id: string; subscription_id: string }>();
      return row === null
        ? null
        : {
            organizationId: row.organization_id,
            customerId: row.customer_id,
            subscriptionId: row.subscription_id,
          };
    },

    async recordPrice(plan, recordedAt) {
      const { meta } = await db
        .prepare(
          `INSERT INTO subscription_prices
             (price_id, emails_per_month, interval, amount_cents, currency, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (price_id) DO NOTHING`,
        )
        .bind(
          plan.priceId,
          plan.emailsPerMonth,
          plan.interval,
          plan.amountCents,
          plan.currency,
          recordedAt,
        )
        .run();
      if (meta.changes > 0) return "recorded";
      const row = await db
        .prepare(
          `SELECT emails_per_month, interval, amount_cents, currency FROM subscription_prices
           WHERE price_id = ?`,
        )
        .bind(plan.priceId)
        .first<{
          emails_per_month: number;
          interval: string;
          amount_cents: number;
          currency: string;
        }>();
      return row !== null &&
        row.emails_per_month === plan.emailsPerMonth &&
        row.interval === plan.interval &&
        row.amount_cents === plan.amountCents &&
        row.currency === plan.currency
        ? "unchanged"
        : "conflict";
    },

    async reserveCheckout(reservation, now) {
      // The insert takes the slot when it is free or its reservation has expired, unless a
      // subscription is in force; the reads after it, in the same transaction, say why not.
      const [inserted, subscription, pending] = await db.batch([
        db
          .prepare(
            `INSERT INTO subscription_checkouts
               (organization_id, attempt_id, price_id, user_id, expires_at, checkout_id)
             SELECT ?1, ?2, ?3, ?4, ?5, NULL
             WHERE NOT EXISTS (SELECT 1 FROM organization_subscriptions WHERE ${IN_FORCE})
             ON CONFLICT (organization_id) DO UPDATE SET
               attempt_id = excluded.attempt_id, price_id = excluded.price_id,
               user_id = excluded.user_id, expires_at = excluded.expires_at, checkout_id = NULL
             WHERE subscription_checkouts.expires_at <= ?6
             RETURNING *`,
          )
          .bind(
            reservation.organizationId,
            reservation.attemptId,
            reservation.priceId,
            reservation.userId,
            reservation.expiresAt,
            now,
          ),
        db
          .prepare(`SELECT 1 AS found FROM organization_subscriptions WHERE ${IN_FORCE}`)
          .bind(reservation.organizationId),
        db
          .prepare("SELECT * FROM subscription_checkouts WHERE organization_id = ?")
          .bind(reservation.organizationId),
      ]);
      const reserved = inserted?.results[0] as CheckoutRow | undefined;
      if (reserved !== undefined)
        return { outcome: "reserved", reservation: reservationOf(reserved) };
      if ((subscription?.results.length ?? 0) > 0) return { outcome: "subscribed" };
      const row = pending?.results[0] as CheckoutRow | undefined;
      if (row === undefined) throw new Error("the Checkout reservation was neither made nor found");
      return { outcome: "pending", reservation: reservationOf(row) };
    },

    async recordCheckoutId(organizationId, attemptId, checkoutId) {
      const { meta } = await db
        .prepare(
          `UPDATE subscription_checkouts SET checkout_id = ?
           WHERE organization_id = ? AND attempt_id = ?`,
        )
        .bind(checkoutId, organizationId, attemptId)
        .run();
      return meta.changes > 0 ? "recorded" : "gone";
    },

    async releaseRefusedCheckout(organizationId, attemptId) {
      await db
        .prepare(
          `DELETE FROM subscription_checkouts
           WHERE organization_id = ? AND attempt_id = ? AND checkout_id IS NULL`,
        )
        .bind(organizationId, attemptId)
        .run();
    },

    async releaseExpiredCheckout(organizationId, attemptId) {
      await db
        .prepare(
          `DELETE FROM subscription_checkouts
           WHERE organization_id = ? AND attempt_id = ? AND checkout_id IS NOT NULL`,
        )
        .bind(organizationId, attemptId)
        .run();
    },

    async recordSubscriptionState(state, { readAt, lendingWindow }) {
      if (state.status === "ended" && state.endedAt === null) {
        throw new TypeError(`subscription ${state.subscriptionId} is ended with no end time`);
      }
      /** The subscription is recorded for this organization and not refused, as SQL. */
      const recordedHere = `EXISTS (SELECT 1 FROM organization_subscriptions
        WHERE subscription_id = ?2 AND organization_id = ?1 AND ${NOT_REFUSED})`;
      /** This read is no older than the last one recorded of the subscription, as SQL. */
      const newest = `?3 >= (SELECT read_at FROM organization_subscriptions WHERE subscription_id = ?2)`;
      const invoices = JSON.stringify(
        state.invoices.map((i) => ({
          invoiceId: i.invoiceId,
          priceId: i.priceId,
          status: i.status,
          paidAt: i.paidAt,
          markedUncollectibleAt: i.markedUncollectibleAt,
          voidedAt: i.voidedAt,
          paymentFailed: i.paymentFailed ? 1 : 0,
          reversedAt: i.reversedAt,
          lineStart: i.subscriptionLine?.start ?? null,
          lineEnd: i.subscriptionLine?.end ?? null,
        })),
      );
      // Unpaid or paused halts lending whatever `collectionHalted` says.
      const halted =
        state.collectionHalted || state.status === "unpaid" || state.status === "paused";
      const org = state.organizationId;
      const sub = state.subscriptionId;
      const old = "organization_subscriptions";
      const newer = `excluded.read_at >= ${old}.read_at`;
      const replaced = (column: string) =>
        `${column} = CASE WHEN ${newer} THEN excluded.${column} ELSE ${old}.${column} END`;
      // The mark of the organization's first paid invoice: it changes a row only in the one write
      // that records that payment, which `firstPaid` reports (ADR 0080).
      const markFirstPaid = db
        .prepare(
          `UPDATE organizations SET first_paid_at = ${FIRST_PAID}
           WHERE id = ?1 AND first_paid_at IS NULL AND ${FIRST_PAID} IS NOT NULL`,
        )
        .bind(org);
      const statements = [
        // A new subscription is refused for good when another is in force, unless it ended at or
        // before that one started (an earlier one read late); a known one is updated unless it
        // was refused. What a read replaces takes the newer read; an end is never taken back; a
        // start only moves earlier, and a row with none is read by its anchor (migration 0026).
        // Only for an organization this installation has; its `WHERE` also lets SQLite parse the
        // upsert after a SELECT.
        db
          .prepare(
            `INSERT INTO organization_subscriptions
               (subscription_id, organization_id, customer_id, second_subscription, status,
                price_id, billing_cycle_anchor, renews_at, ends_at_renewal, ended_at, read_at,
                scheduled_price_id, scheduled_change_at, started_at)
             SELECT ?2, ?1, ?4,
               EXISTS (SELECT 1 FROM organization_subscriptions
                 WHERE ${IN_FORCE} AND subscription_id <> ?2
                   AND (?10 IS NULL OR ?10 > coalesce(started_at, billing_cycle_anchor))),
               CASE WHEN ?10 IS NULL THEN ?5 ELSE 'ended' END, ?6, ?7, ?8, ?9, ?10, ?3, ?11, ?12,
               ?13
             WHERE EXISTS (SELECT 1 FROM organizations WHERE id = ?1)
             ON CONFLICT (subscription_id) DO UPDATE SET
               ${[
                 "customer_id",
                 "price_id",
                 "billing_cycle_anchor",
                 "renews_at",
                 "ends_at_renewal",
                 "scheduled_price_id",
                 "scheduled_change_at",
               ]
                 .map(replaced)
                 .join(", ")},
               ended_at = coalesce(${old}.ended_at, excluded.ended_at),
               started_at = min(
                 coalesce(${old}.started_at, excluded.started_at),
                 coalesce(excluded.started_at, ${old}.started_at)
               ),
               status = CASE WHEN coalesce(${old}.ended_at, excluded.ended_at) IS NOT NULL
                          THEN 'ended'
                        WHEN ${newer} THEN excluded.status ELSE ${old}.status END,
               read_at = max(${old}.read_at, excluded.read_at)
             WHERE ${old}.organization_id = excluded.organization_id AND ${old}.${NOT_REFUSED}`,
          )
          .bind(
            org,
            sub,
            readAt,
            state.customerId,
            state.status,
            state.priceId,
            state.billingCycleAnchor,
            state.renewsAt,
            state.endsAtRenewal ? 1 : 0,
            state.endedAt,
            state.scheduledChange?.priceId ?? null,
            state.scheduledChange?.at ?? null,
            state.startedAt,
          ),
        // Its invoices as facts: the paid, uncollectible, and void times are never taken back,
        // the first refund or dispute time is kept, and a failed attempt stays read; the rest
        // takes the newest read. An invoice read awaiting payment keeps the lending window's end
        // it was first read with, from its period's start, and the first read of the
        // subscription as halted.
        db
          .prepare(
            `INSERT INTO subscription_invoices
               (invoice_id, subscription_id, price_id, status, paid_at, marked_uncollectible_at,
                voided_at, payment_failed, reversed_at, line_start, line_end, lending_window_end,
                halted_at)
             SELECT v.invoice_id, ?2, v.price_id, v.status, v.paid_at, v.marked_uncollectible_at,
               v.voided_at, v.payment_failed, v.reversed_at, v.line_start, v.line_end,
               CASE WHEN v.paid_at IS NULL THEN v.line_start + ?5 END,
               CASE WHEN v.paid_at IS NULL AND ?6 = 1 THEN ?3 END
             FROM (
               SELECT json_extract(j.value, '$.invoiceId') AS invoice_id,
                 json_extract(j.value, '$.priceId') AS price_id,
                 json_extract(j.value, '$.status') AS status,
                 json_extract(j.value, '$.paidAt') AS paid_at,
                 json_extract(j.value, '$.markedUncollectibleAt') AS marked_uncollectible_at,
                 json_extract(j.value, '$.voidedAt') AS voided_at,
                 json_extract(j.value, '$.paymentFailed') AS payment_failed,
                 json_extract(j.value, '$.reversedAt') AS reversed_at,
                 json_extract(j.value, '$.lineStart') AS line_start,
                 json_extract(j.value, '$.lineEnd') AS line_end
               FROM json_each(?4) j
             ) v
             WHERE ${recordedHere}
             ON CONFLICT (invoice_id) DO UPDATE SET
               ${["price_id", "status", "line_start", "line_end"]
                 .map(
                   (c) =>
                     `${c} = CASE WHEN ${newest} THEN excluded.${c} ELSE subscription_invoices.${c} END`,
                 )
                 .join(", ")},
               paid_at = coalesce(subscription_invoices.paid_at, excluded.paid_at),
               payment_failed = max(subscription_invoices.payment_failed, excluded.payment_failed),
               lending_window_end = coalesce(
                 subscription_invoices.lending_window_end, excluded.lending_window_end
               ),
               ${["marked_uncollectible_at", "voided_at", "reversed_at", "halted_at"]
                 .map((c) => `${c} = ${earlier(`subscription_invoices.${c}`, `excluded.${c}`)}`)
                 .join(", ")}
             WHERE subscription_invoices.subscription_id = excluded.subscription_id`,
          )
          .bind(org, sub, readAt, invoices, lendingWindow, halted ? 1 : 0),
        // The Checkout it completes, only while it is in force: a late event about an ended
        // subscription leaves a newer Checkout pending.
        db
          .prepare(
            `DELETE FROM subscription_checkouts WHERE organization_id = ?1
               AND EXISTS (SELECT 1 FROM organization_subscriptions
                           WHERE subscription_id = ?2 AND ${IN_FORCE})`,
          )
          .bind(org, sub),
        // The claim of an upgrade of this subscription ends once the newest read shows its price.
        db
          .prepare(
            `UPDATE subscription_upgrade_quotes SET claimed = 0
             WHERE organization_id = ?1 AND subscription_id = ?2 AND to_price_id = ?4
               AND claimed = 1 AND ${recordedHere} AND ${newest}`,
          )
          .bind(org, sub, readAt, state.priceId),
        // The first paid invoice of a recorded price clears the operator's allowance, once (ADR
        // 0068): the change and its audit row, then the mark that it happened. An allowance
        // already null changes nothing, and its audit insert finds the last change's version
        // taken; so does one the operator set after that payment, recorded only later.
        db
          .prepare(
            `UPDATE organizations SET email_allowance = NULL,
               email_allowance_version = email_allowance_version + 1
             WHERE id = ?1 AND first_paid_at IS NULL AND email_allowance IS NOT NULL
               AND ${FIRST_PAID} IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM organization_allowance_changes c
                               WHERE c.organization_id = ?1 AND c.changed_at > ${FIRST_PAID})`,
          )
          .bind(org),
        db
          .prepare(
            `INSERT INTO organization_allowance_changes
               (organization_id, version, allowance, changed_at)
             SELECT id, email_allowance_version, email_allowance, ${FIRST_PAID}
             FROM organizations
             WHERE id = ?1 AND first_paid_at IS NULL AND email_allowance_version > 0
               AND ${FIRST_PAID} IS NOT NULL
             ON CONFLICT (organization_id, version) DO NOTHING`,
          )
          .bind(org),
        markFirstPaid,
        db
          .prepare(
            `SELECT EXISTS (SELECT 1 FROM organizations WHERE id = ?1) AS known,
               s.organization_id, s.second_subscription
             FROM (SELECT 1) LEFT JOIN organization_subscriptions s ON s.subscription_id = ?2`,
          )
          .bind(org, sub),
      ];
      const results = await db.batch(statements);
      const firstPaid = results[statements.indexOf(markFirstPaid)]!.meta.changes > 0;
      const row = results.at(-1)?.results[0] as {
        known: number;
        organization_id: string | null;
        second_subscription: number | null;
      };
      // With no row, an unknown organization was written nothing: the subscription's insert
      // requires it, the invoice and quote writes the subscription's row (`recordedHere`), and the
      // rest filter by it. A subscription another organization holds was left as it was, and
      // fails, also when the organization this read names is unknown.
      if (row.organization_id === null && row.known === 0)
        return { outcome: "unknown_organization" };
      if (row.organization_id !== org) {
        throw new Error(`subscription ${sub} belongs to another organization`);
      }
      return row.second_subscription === 1
        ? { outcome: "second_subscription" }
        : { outcome: "recorded", firstPaid };
    },

    async markInvoiceMail(organizationId, invoiceId, mail, at) {
      const column = MAIL_COLUMNS[mail];
      const { meta } = await db
        .prepare(
          `UPDATE subscription_invoices SET ${column} = ?3
           WHERE invoice_id = ?2 AND ${column} IS NULL
             AND subscription_id IN (
               SELECT subscription_id FROM organization_subscriptions WHERE organization_id = ?1
             )`,
        )
        .bind(organizationId, invoiceId, at)
        .run();
      return meta.changes > 0;
    },

    async releaseInvoiceMail(organizationId, invoiceId, mail, at) {
      const column = MAIL_COLUMNS[mail];
      await db
        .prepare(
          `UPDATE subscription_invoices SET ${column} = NULL
           WHERE invoice_id = ?2 AND ${column} = ?3
             AND subscription_id IN (
               SELECT subscription_id FROM organization_subscriptions WHERE organization_id = ?1
             )`,
        )
        .bind(organizationId, invoiceId, at)
        .run();
    },

    async recordUpgradeQuote(quote) {
      await db
        .prepare(
          `INSERT INTO subscription_upgrade_quotes (${QUOTE_COLUMNS})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (quote_id) DO NOTHING`,
        )
        .bind(
          quote.quoteId,
          quote.organizationId,
          quote.subscriptionId,
          quote.userId,
          quote.fromPriceId,
          quote.toPriceId,
          quote.amountDueCents,
          quote.currency,
          quote.prorationAt,
          quote.expiresAt,
        )
        .run();
    },

    async recordUpgradeInvoice(organizationId, quoteId, invoiceId) {
      const [, , read] = await db.batch([
        db
          .prepare(
            `UPDATE subscription_upgrade_quotes SET invoice_id = ?3
             WHERE quote_id = ?2 AND organization_id = ?1 AND invoice_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM subscription_upgrade_quotes WHERE invoice_id = ?3)
               AND NOT EXISTS (
                 SELECT 1 FROM subscription_invoices i WHERE i.invoice_id = ?3
                   AND (i.subscription_id <> subscription_upgrade_quotes.subscription_id
                        OR i.line_start < subscription_upgrade_quotes.proration_at)
               )`,
          )
          .bind(organizationId, quoteId, invoiceId),
        // The allowance push due now, in the same transaction as the record that changes what it
        // computes; the version moves too, so a push whose version was taken before the record
        // cannot record itself done. Due at 0, as migration 0021 marks one, so the minute job
        // takes it first: a paid upgrade waits on it.
        db
          .prepare(
            `UPDATE organizations
             SET allowance_push_version = allowance_push_version + 1, allowance_push_due_at = 0
             WHERE id = ?1 AND EXISTS (
               SELECT 1 FROM subscription_upgrade_quotes
               WHERE quote_id = ?2 AND organization_id = ?1 AND invoice_id = ?3)`,
          )
          .bind(organizationId, quoteId, invoiceId),
        db
          .prepare(
            "SELECT invoice_id FROM subscription_upgrade_quotes WHERE quote_id = ? AND organization_id = ?",
          )
          .bind(quoteId, organizationId),
      ]);
      const row = read?.results[0] as { invoice_id: string | null } | undefined;
      if (row === undefined) return "not_found";
      return row.invoice_id === invoiceId ? "recorded" : "conflict";
    },

    async claimUpgradeQuote(organizationId, quoteId, userId, now) {
      // A quote priced before an upgrade that was invoiced since: its proration would count again
      // what that one added, so even an attempted one is never confirmed again.
      const pricedBeforeInvoiced = (q: string) => `EXISTS (
        SELECT 1 FROM subscription_upgrade_quotes u
        WHERE u.organization_id = ?1 AND u.subscription_id = ${q}.subscription_id
          AND u.quote_id <> ${q}.quote_id AND u.invoice_id IS NOT NULL
          AND u.proration_at >= ${q}.proration_at)`;
      // A quote is stale once its subscription is not on its from price, or once it was priced
      // before an upgrade invoiced since.
      const stale = (q: string) => `(
        NOT EXISTS (SELECT 1 FROM organization_subscriptions s
                    WHERE s.subscription_id = ${q}.subscription_id AND s.organization_id = ?1
                      AND s.price_id = ${q}.from_price_id AND s.ended_at IS NULL)
        OR ${pricedBeforeInvoiced(q)})`;
      // One statement: claimed only by its own admin and before its invoice is recorded; before
      // it expires or is stale, while no other quote of the organization holds an unexpired
      // claim, or, once its confirmation was attempted, for the retry window from the attempt.
      const claimed = await db
        .prepare(
          `UPDATE subscription_upgrade_quotes SET claimed = 1
           WHERE quote_id = ?2 AND organization_id = ?1 AND user_id = ?3 AND invoice_id IS NULL
             AND (
               (attempted_at IS NOT NULL AND attempted_at > ?4 - ?5
                 AND NOT ${pricedBeforeInvoiced("subscription_upgrade_quotes")})
               OR (expires_at > ?4 AND NOT ${stale("subscription_upgrade_quotes")}
                 AND NOT EXISTS (
                   SELECT 1 FROM subscription_upgrade_quotes o
                   WHERE o.organization_id = ?1 AND o.quote_id <> ?2 AND o.claimed = 1
                     AND o.expires_at > ?4
                 ))
             )
           RETURNING ${QUOTE_COLUMNS}, attempted_at`,
        )
        .bind(organizationId, quoteId, userId, now, UPGRADE_RETRY_WINDOW_MS)
        .first<QuoteRow & { attempted_at: number | null }>();
      if (claimed !== null) {
        const quote = quoteOf(claimed);
        return claimed.attempted_at === null
          ? { outcome: "claimed", quote }
          : { outcome: "claimed", quote, attempted: true };
      }
      const row = await db
        .prepare(
          `SELECT q.expires_at, q.invoice_id, ${stale("q")} AS stale
           FROM subscription_upgrade_quotes q
           WHERE q.quote_id = ?2 AND q.organization_id = ?1 AND q.user_id = ?3`,
        )
        .bind(organizationId, quoteId, userId)
        .first<{ expires_at: number; invoice_id: string | null; stale: number }>();
      if (row === null) return { outcome: "not_found" };
      if (row.invoice_id !== null) return { outcome: "used" };
      if (row.expires_at <= now || row.stale === 1) return { outcome: "expired" };
      return { outcome: "another_in_progress" };
    },

    async markUpgradeAttempted(organizationId, quoteId, now) {
      await db
        .prepare(
          `UPDATE subscription_upgrade_quotes SET attempted_at = coalesce(attempted_at, ?3)
           WHERE quote_id = ?2 AND organization_id = ?1`,
        )
        .bind(organizationId, quoteId, now)
        .run();
    },

    async releaseUpgradeQuote(organizationId, quoteId) {
      await db
        .prepare(
          "UPDATE subscription_upgrade_quotes SET claimed = 0 WHERE quote_id = ? AND organization_id = ?",
        )
        .bind(quoteId, organizationId)
        .run();
    },

    async recordBillingAction(entry) {
      await db
        .prepare(
          `INSERT INTO organization_billing_history (id, organization_id, user_id, action, reference, at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
        )
        .bind(entry.id, entry.organizationId, entry.userId, entry.action, entry.reference, entry.at)
        .run();
    },

    async billingRecordOf(organizationId) {
      // One batch, which D1 runs as one transaction, so the record is read at one instant.
      const [organization, checkoutPrice, subscription, invoices, prices] = await db.batch([
        db
          .prepare(
            `SELECT
               (SELECT count(*) FROM organization_workspaces WHERE organization_id = ?1)
                 AS workspace_count,
               (SELECT expires_at FROM subscription_checkouts WHERE organization_id = ?1)
                 AS checkout_expires_at
             FROM organizations WHERE id = ?1`,
          )
          .bind(organizationId),
        db
          .prepare(
            `SELECT p.* FROM subscription_prices p JOIN subscription_checkouts c
               ON p.price_id = c.price_id
             WHERE c.organization_id = ?`,
          )
          .bind(organizationId),
        db
          .prepare(
            `SELECT * FROM organization_subscriptions
             WHERE subscription_id = (${LATEST_SUBSCRIPTION})`,
          )
          .bind(organizationId),
        db
          .prepare(
            `SELECT i.invoice_id, i.price_id, i.status, i.payment_failed, i.line_start, i.line_end,
               i.lending_window_end,
               EXISTS (SELECT 1 FROM subscription_upgrade_quotes q
                       WHERE q.organization_id = ?1 AND q.invoice_id = i.invoice_id) AS upgrade
             FROM subscription_invoices i
             WHERE i.subscription_id = (${LATEST_SUBSCRIPTION})
             ORDER BY i.line_start IS NULL, i.line_start, i.invoice_id`,
          )
          .bind(organizationId),
        db
          .prepare(
            `SELECT p.* FROM subscription_prices p JOIN organization_subscriptions s
               ON p.price_id IN (s.price_id, s.scheduled_price_id)
             WHERE s.subscription_id = (${LATEST_SUBSCRIPTION})`,
          )
          .bind(organizationId),
      ]);
      const row = organization?.results[0] as
        { workspace_count: number; checkout_expires_at: number | null } | undefined;
      if (row === undefined) return null;
      const plans = new Map(
        ((prices?.results ?? []) as PriceRow[]).map((p) => [p.price_id, planOf(p)]),
      );
      const sub = subscription?.results[0] as SubscriptionRow | undefined;
      const checkoutPlan = checkoutPrice?.results[0] as PriceRow | undefined;
      return {
        organizationId,
        workspaceCount: row.workspace_count,
        pendingCheckout:
          row.checkout_expires_at === null
            ? null
            : {
                expiresAt: row.checkout_expires_at,
                plan: checkoutPlan === undefined ? null : planOf(checkoutPlan),
              },
        subscription:
          sub === undefined
            ? null
            : {
                organizationId: sub.organization_id,
                customerId: sub.customer_id,
                subscriptionId: sub.subscription_id,
                status: sub.status,
                priceId: sub.price_id,
                plan: plans.get(sub.price_id) ?? null,
                renewsAt: sub.renews_at,
                endsAtRenewal: sub.ends_at_renewal === 1,
                endedAt: sub.ended_at,
                scheduledChange:
                  sub.scheduled_price_id === null || sub.scheduled_change_at === null
                    ? null
                    : {
                        priceId: sub.scheduled_price_id,
                        at: sub.scheduled_change_at,
                        plan: plans.get(sub.scheduled_price_id) ?? null,
                      },
                invoices: ((invoices?.results ?? []) as RecordedInvoiceRow[]).map((i) => ({
                  invoiceId: i.invoice_id,
                  priceId: i.price_id,
                  status: i.status,
                  paymentFailed: i.payment_failed === 1,
                  subscriptionLine:
                    i.line_start === null || i.line_end === null
                      ? null
                      : { start: i.line_start, end: i.line_end },
                  lendingWindowEnd: i.lending_window_end,
                  upgrade: i.upgrade === 1,
                })),
              },
      };
    },

    async billingHistoryOf(organizationId, limit) {
      const { results } = await db
        .prepare(
          `SELECT id, organization_id AS organizationId, user_id AS userId, action, reference, at
           FROM organization_billing_history WHERE organization_id = ?
           ORDER BY at DESC, id DESC LIMIT ?`,
        )
        .bind(organizationId, limit)
        .all<BillingHistoryEntry>();
      return results;
    },
  };
}
