// SPDX-License-Identifier: AGPL-3.0-only
import type {
  AllowanceInvoice,
  BudgetSourceStore,
  CreditGrant,
  EmailAllowance,
  EmailAllowanceChange,
  OrganizationAllowanceSources,
} from "@customer-lite/core";
import { purchaseGrantKeyPrefix } from "@customer-lite/core";
import { openWorkspaceExistsSql, ORGANIZATION_OF_WORKSPACE } from "./control-sql";
import { LATEST_SUBSCRIPTION } from "./organization-subscriptions";

interface InvoiceRow {
  invoice_id: string;
  paid_at: number | null;
  failed_at: number | null;
  reversed_at: number | null;
  lending_window_end: number | null;
  halted_at: number | null;
  line_start: number | null;
  line_end: number | null;
  emails_per_month: number;
  interval: "month" | "year";
  quote_id: string | null;
  proration_at: number | null;
  previous_emails_per_month: number | null;
}

/**
 * An invoice as the allowance computation takes it; null for an upgrade's invoice whose previous
 * price has no record, which then adds nothing and is never a base.
 */
function invoiceOf(row: InvoiceRow): AllowanceInvoice | null {
  let upgrade: AllowanceInvoice["upgrade"] = null;
  if (row.quote_id !== null) {
    if (row.proration_at === null || row.previous_emails_per_month === null) return null;
    upgrade = {
      prorationAt: row.proration_at,
      previousEmailsPerMonth: row.previous_emails_per_month,
    };
  }
  return {
    invoiceId: row.invoice_id,
    paidAt: row.paid_at,
    failedAt: row.failed_at,
    reversedAt: row.reversed_at,
    lendingWindowEnd: row.lending_window_end,
    haltedAt: row.halted_at,
    plan: { emailsPerMonth: row.emails_per_month, interval: row.interval },
    subscriptionLine:
      row.line_start === null || row.line_end === null
        ? null
        : { start: row.line_start, end: row.line_end },
    upgrade,
  };
}

/**
 * The D1 control plane's budget sources (ADR 0063, ADR 0068): each organization's credit grants
 * and allowance, the operator's with its changes and the paid one's facts. An allowance change,
 * its version increment, and its audit row are one batch, which D1 runs as a transaction; a
 * credit grant is one statement, conditional on its organization having an open workspace and on
 * its key. It
 * reads the subscription records that the D1 `OrganizationBillingStore` writes, and that store
 * clears the operator's allowance at the first paid invoice, so both run on one database.
 * Schema: migrations/control/0016 to 0018, 0021, 0027, and 0035.
 */
export function createD1BudgetSourceStore(db: D1Database): BudgetSourceStore {
  interface GrantRow {
    id: string;
    organization_id: string;
    amount: number;
    granted_at: number;
    expires_at: number;
    origin: CreditGrant["source"];
    payment_reference: string | null;
    idempotency_key: string;
    voided: number;
  }
  const allowanceOf = async (organizationId: string): Promise<EmailAllowance | null> => {
    const row = await db
      .prepare("SELECT email_allowance, email_allowance_version FROM organizations WHERE id = ?")
      .bind(organizationId)
      .first<{ email_allowance: number | null; email_allowance_version: number }>();
    return row === null
      ? null
      : { version: row.email_allowance_version, allowance: row.email_allowance };
  };
  const grantOf = (row: GrantRow): CreditGrant => {
    // Before control migration 0035 a grant has no voided units: fail rather than push NaN.
    if (typeof row.voided !== "number") {
      throw new Error("credit_grants has no voided column: apply control migration 0035");
    }
    return grantFields(row);
  };
  const grantFields = (row: GrantRow): CreditGrant => ({
    id: row.id,
    organizationId: row.organization_id,
    amount: row.amount,
    grantedAt: row.granted_at,
    expiresAt: row.expires_at,
    source: row.origin,
    paymentReference: row.payment_reference,
    idempotencyKey: row.idempotency_key,
    voided: row.voided,
  });
  return {
    async recordCreditGrant(grant) {
      // Inserted only for an organization with an open workspace, and only under a key not
      // taken: one statement, so two requests with one key record one grant, and the close of
      // its last open workspace or a purge start is never passed.
      const { meta } = await db
        .prepare(
          `INSERT INTO credit_grants
             (id, organization_id, amount, granted_at, expires_at, origin, payment_reference,
              idempotency_key)
           SELECT ?, o.id, ?, ?, ?, ?, ?, ? FROM organizations o
           WHERE o.id = ? AND ${openWorkspaceExistsSql("o.id")}
           ON CONFLICT (idempotency_key) DO NOTHING`,
        )
        .bind(
          grant.id,
          grant.amount,
          grant.grantedAt,
          grant.expiresAt,
          grant.source,
          grant.paymentReference,
          grant.idempotencyKey,
          grant.organizationId,
        )
        .run();
      if (meta.changes > 0) return { outcome: "granted", grant: { ...grant, voided: 0 } };
      // A key this organization already holds answers by that key whatever the state of its
      // workspaces, so a purchase granted before a close and resent after it keeps its grant.
      const existing = await db
        .prepare("SELECT * FROM credit_grants WHERE idempotency_key = ?")
        .bind(grant.idempotencyKey)
        .first<GrantRow>();
      if (existing?.organization_id === grant.organizationId) {
        return existing.amount === grant.amount
          ? { outcome: "duplicate", grant: grantOf(existing) }
          : { outcome: "conflict" };
      }
      // A free key was refused by the organization's state. A key another organization holds
      // conflicts, unless this organization could not have taken a grant anyway.
      if (existing === null) return { outcome: "organization_unavailable" };
      const open = await db
        .prepare(`SELECT ${openWorkspaceExistsSql("?")} AS open`)
        .bind(grant.organizationId)
        .first<{ open: number }>();
      return open?.open === 1 ? { outcome: "conflict" } : { outcome: "organization_unavailable" };
    },

    async setEmailAllowance(organizationId, allowance, changedAt) {
      // `IS NOT` compares nulls too, so writing the current value changes nothing and records
      // no change. The audit row reads the row the first statement wrote, in the same batch, and
      // the answer is what this batch wrote, not what a later writer did.
      const [updated] = await db.batch<{
        email_allowance: number | null;
        email_allowance_version: number;
      }>([
        db
          .prepare(
            `UPDATE organizations SET email_allowance = ?1,
               email_allowance_version = email_allowance_version + 1
             WHERE id = ?2 AND email_allowance IS NOT ?1
             RETURNING email_allowance, email_allowance_version`,
          )
          .bind(allowance, organizationId),
        db
          .prepare(
            `INSERT INTO organization_allowance_changes
               (organization_id, version, allowance, changed_at)
             SELECT id, email_allowance_version, email_allowance, ?
             FROM organizations
             WHERE id = ? AND email_allowance_version > 0
             ON CONFLICT (organization_id, version) DO NOTHING`,
          )
          .bind(changedAt, organizationId),
      ]);
      const row = updated?.results[0];
      if (row !== undefined) {
        return { version: row.email_allowance_version, allowance: row.email_allowance };
      }
      // Nothing changed: the value was the current one, or the organization does not exist.
      return allowanceOf(organizationId);
    },

    async emailAllowanceOf(organizationId) {
      // One batch, which D1 runs as one transaction, so the allowance, its changes, and the
      // workspaces are read at one instant.
      const [allowance, changes, workspaces] = await db.batch([
        db
          .prepare(
            "SELECT email_allowance, email_allowance_version FROM organizations WHERE id = ?",
          )
          .bind(organizationId),
        db
          .prepare(
            `SELECT version, allowance, changed_at FROM organization_allowance_changes
             WHERE organization_id = ? ORDER BY version`,
          )
          .bind(organizationId),
        db
          .prepare(
            `SELECT workspace_id FROM organization_workspaces
             WHERE organization_id = ? ORDER BY workspace_id`,
          )
          .bind(organizationId),
      ]);
      const row = allowance?.results[0] as
        { email_allowance: number | null; email_allowance_version: number } | undefined;
      if (row === undefined) return null;
      const changeRows = (changes?.results ?? []) as {
        version: number;
        allowance: number | null;
        changed_at: number;
      }[];
      const workspaceRows = (workspaces?.results ?? []) as { workspace_id: string }[];
      return {
        current: { version: row.email_allowance_version, allowance: row.email_allowance },
        changes: changeRows.map((r): EmailAllowanceChange => ({
          version: r.version,
          allowance: r.allowance,
          changedAt: r.changed_at,
        })),
        workspaceIds: workspaceRows.map((r) => r.workspace_id),
      };
    },

    async organizationOf(workspaceId) {
      const row = await db
        .prepare(ORGANIZATION_OF_WORKSPACE)
        .bind(workspaceId)
        .first<{ organization_id: string }>();
      return row?.organization_id ?? null;
    },

    async purchaseGrantOf(processor, paymentReference) {
      // By the key's prefix, compared whole, so one processor's name never matches another's.
      const prefix = purchaseGrantKeyPrefix(processor);
      const row = await db
        .prepare(
          `SELECT * FROM credit_grants
           WHERE payment_reference = ?1 AND origin = 'purchase'
             AND substr(idempotency_key, 1, length(?2)) = ?2
           ORDER BY granted_at, id LIMIT 1`,
        )
        .bind(paymentReference, prefix)
        .first<GrantRow>();
      return row === null ? null : grantOf(row);
    },

    async raiseCreditGrantVoided(creditGrantId, voided, at) {
      // One batch, so the raise and the read back are one transaction.
      const [raised, held] = await db.batch([
        db
          .prepare(
            "UPDATE credit_grants SET voided = ?2, voided_at = ?3 WHERE id = ?1 AND voided < ?2",
          )
          .bind(creditGrantId, voided, at),
        db.prepare("SELECT voided FROM credit_grants WHERE id = ?").bind(creditGrantId),
      ]);
      const row = (held?.results as { voided: number }[] | undefined)?.[0];
      if (row === undefined) return null;
      return { voided: row.voided, grew: (raised?.meta.changes ?? 0) > 0 };
    },

    async creditGrantsOf(organizationId, now) {
      // One batch, so the organization's existence and its grants are read at one instant.
      const [organization, grants] = await db.batch([
        db.prepare("SELECT 1 AS found FROM organizations WHERE id = ?").bind(organizationId),
        db
          .prepare(
            `SELECT * FROM credit_grants WHERE organization_id = ? AND expires_at > ?
             ORDER BY expires_at, id`,
          )
          .bind(organizationId, now),
      ]);
      if (organization?.results.length === 0) return null;
      return (grants?.results as GrantRow[]).map(grantOf);
    },

    async allowanceSourcesOf(organizationId): Promise<OrganizationAllowanceSources | null> {
      // One batch, which D1 runs as one transaction, so the operator's allowance and the
      // subscription's facts are read at one instant.
      const [organization, subscription, invoices] = await db.batch([
        db.prepare("SELECT email_allowance FROM organizations WHERE id = ?1").bind(organizationId),
        db
          .prepare(
            `SELECT billing_cycle_anchor, ended_at FROM organization_subscriptions
             WHERE subscription_id = (${LATEST_SUBSCRIPTION})`,
          )
          .bind(organizationId),
        // Its invoices of a recorded price, paid or not, with the earlier of their uncollectible
        // and void times and, for an upgrade's invoice, its quote's instant and the previous
        // price's emails.
        db
          .prepare(
            `SELECT i.invoice_id, i.paid_at, i.reversed_at, i.line_start, i.line_end,
                    min(coalesce(i.marked_uncollectible_at, i.voided_at),
                        coalesce(i.voided_at, i.marked_uncollectible_at)) AS failed_at,
                    i.lending_window_end, i.halted_at,
                    p.emails_per_month, p.interval,
                    q.quote_id, q.proration_at, f.emails_per_month AS previous_emails_per_month
             FROM subscription_invoices i
             JOIN subscription_prices p ON p.price_id = i.price_id
             LEFT JOIN subscription_upgrade_quotes q
               ON q.invoice_id = i.invoice_id AND q.organization_id = ?1
                 AND q.subscription_id = i.subscription_id
             LEFT JOIN subscription_prices f ON f.price_id = q.from_price_id
             WHERE i.subscription_id = (${LATEST_SUBSCRIPTION})
             ORDER BY i.invoice_id`,
          )
          .bind(organizationId),
      ]);
      const org = organization?.results[0] as { email_allowance: number | null } | undefined;
      if (org === undefined) return null;
      const sub = subscription?.results[0] as
        { billing_cycle_anchor: number; ended_at: number | null } | undefined;
      return {
        operatorAllowance: org.email_allowance,
        subscription:
          sub === undefined
            ? null
            : {
                billingCycleAnchor: sub.billing_cycle_anchor,
                endedAt: sub.ended_at,
                invoices: (invoices?.results as InvoiceRow[])
                  .map(invoiceOf)
                  .filter((i) => i !== null),
              },
      };
    },

    async advanceAllowanceVersion(organizationId, now) {
      const row = await db
        .prepare(
          `UPDATE organizations SET allowance_push_version = max(?2, allowance_push_version + 1),
             allowance_push_due_at = ?2
           WHERE id = ?1 RETURNING allowance_push_version`,
        )
        .bind(organizationId, now)
        .first<{ allowance_push_version: number }>();
      return row?.allowance_push_version ?? null;
    },

    async recordAllowancePushed(organizationId, version, nextPushAt) {
      await db
        .prepare(
          `UPDATE organizations SET allowance_push_due_at = ?3
           WHERE id = ?1 AND allowance_push_version = ?2`,
        )
        .bind(organizationId, version, nextPushAt)
        .run();
    },

    async dueAllowancePushes(now, limit) {
      const { results } = await db
        .prepare(
          `SELECT id FROM organizations
           WHERE allowance_push_due_at IS NOT NULL AND allowance_push_due_at <= ?
           ORDER BY allowance_push_due_at, id LIMIT ?`,
        )
        .bind(now, limit)
        .all<{ id: string }>();
      return results.map((r) => r.id);
    },

    async listOrganizationIds() {
      const { results } = await db
        .prepare("SELECT id FROM organizations ORDER BY id")
        .all<{ id: string }>();
      return results.map((r) => r.id);
    },

    async listWorkspaceIds() {
      const { results } = await db
        .prepare("SELECT id FROM workspaces ORDER BY id")
        .all<{ id: string }>();
      return results.map((r) => r.id);
    },
  };
}
