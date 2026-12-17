// SPDX-License-Identifier: AGPL-3.0-only
import type { CreditCheckoutStore, RecordedCheckout } from "@customer-lite/core";
import { openWorkspaceExistsSql } from "./control-sql";

interface CheckoutRow {
  processor: string;
  checkout_id: string;
  organization_id: string;
  packs: number;
  credits: number;
  expires_at: number;
}

const toRecorded = (row: CheckoutRow): RecordedCheckout => ({
  processor: row.processor,
  checkoutId: row.checkout_id,
  organizationId: row.organization_id,
  packs: row.packs,
  credits: row.credits,
  expiresAt: row.expires_at,
});

const COLUMNS = "c.processor, c.checkout_id, c.organization_id, c.packs, c.credits, c.expires_at";

/**
 * The D1 control plane's record of credit-pack checkouts (ADR 0064), each sold to an organization
 * (ADR 0068, amendments of 2026-11-29 and 2026-12-06). Schema: migrations/control, 0022, 0027, and 0034.
 */
export function createD1CreditCheckoutStore(db: D1Database): CreditCheckoutStore {
  return {
    async organizationHasOpenWorkspace(organizationId) {
      const row = await db
        .prepare(`SELECT ${openWorkspaceExistsSql("?")} AS open`)
        .bind(organizationId)
        .first<{ open: number }>();
      return row?.open === 1;
    },

    async record(checkout) {
      // One batch, so the check of the organization's open workspaces and the insert are one
      // write: the close of its last open workspace sets `closed_at` either before it, which
      // refuses it, or after it, and the close finds it.
      const [, found] = await db.batch([
        db
          .prepare(
            `INSERT INTO credit_checkouts
               (processor, checkout_id, organization_id, expires_at, packs, credits)
             SELECT ?1, ?2, o.id, ?4, ?5, ?6 FROM organizations o
             WHERE o.id = ?3 AND ${openWorkspaceExistsSql("o.id")}
             ON CONFLICT (processor, checkout_id) DO NOTHING`,
          )
          .bind(
            checkout.processor,
            checkout.checkoutId,
            checkout.organizationId,
            checkout.expiresAt,
            checkout.packs,
            checkout.credits,
          ),
        db
          .prepare(
            `SELECT 1 AS found FROM credit_checkouts
             WHERE processor = ? AND checkout_id = ? AND organization_id = ?`,
          )
          .bind(checkout.processor, checkout.checkoutId, checkout.organizationId),
      ]);
      return (found?.results.length ?? 0) > 0 ? "recorded" : "organization_unavailable";
    },

    async openOfOrganizationsWithNoOpenWorkspace(processor, now, limit, of) {
      // Given a workspace, only its organization's: a missing link matches no checkout.
      const { results } = await db
        .prepare(
          `SELECT ${COLUMNS} FROM credit_checkouts c
           LEFT JOIN organization_workspaces link
             ON link.organization_id = c.organization_id AND link.workspace_id = ?1
           WHERE c.processor = ?2 AND c.expires_at > ?3
             AND (?1 IS NULL OR link.workspace_id IS NOT NULL)
             AND NOT ${openWorkspaceExistsSql("c.organization_id")}
           ORDER BY c.expires_at LIMIT ?4`,
        )
        .bind(of?.workspaceId ?? null, processor, now, limit)
        .all<CheckoutRow>();
      return results.map(toRecorded);
    },

    async find(processor, checkoutId) {
      const row = await db
        .prepare(
          `SELECT ${COLUMNS} FROM credit_checkouts c WHERE c.processor = ? AND c.checkout_id = ?`,
        )
        .bind(processor, checkoutId)
        .first<CheckoutRow>();
      return row === null ? null : toRecorded(row);
    },

    async markEnded(processor, checkoutId, at) {
      await db
        .prepare(
          `UPDATE credit_checkouts SET expires_at = ?3
           WHERE processor = ?1 AND checkout_id = ?2 AND expires_at > ?3`,
        )
        .bind(processor, checkoutId, at)
        .run();
    },

    async removeExpired(endedBy) {
      await db.prepare("DELETE FROM credit_checkouts WHERE expires_at <= ?").bind(endedBy).run();
    },
  };
}
