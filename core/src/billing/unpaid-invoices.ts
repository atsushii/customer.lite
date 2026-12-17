// SPDX-License-Identifier: AGPL-3.0-only
import type { RecordedInvoice, RecordedSubscription } from "../extensions/organization-billing";

// What a subscription's unpaid invoices bill, as `billing.get` says it (ADR 0068). It decides
// nothing about sending: which renewal lends, and whether a payment grants emails, is the
// allowance's (`budget/allowance.ts`), whose renewal is narrower, as it renews a paid period. A
// renewal here may follow a period that was never paid, and then lends nothing.

/** What an invoice bills; `other` when that cannot be told. */
export type InvoiceKind = "first" | "renewal" | "upgrade" | "other";

/**
 * What the invoice bills: the first period, a renewal, or an upgrade, which is recorded as one or,
 * read before that record, bills the rest of a period it starts inside.
 */
function invoiceKind(invoice: RecordedInvoice, all: readonly RecordedInvoice[]): InvoiceKind {
  if (invoice.upgrade) return "upgrade";
  const line = invoice.subscriptionLine;
  if (line === null) return "other";
  const earlier = all.flatMap((i) => i.subscriptionLine ?? []).filter((l) => l.start < line.start);
  if (earlier.length === 0) return "first";
  const around = earlier.filter((l) => line.start < l.end);
  if (around.length === 0) return "renewal";
  return around.some((l) => l.end === line.end) ? "upgrade" : "other";
}

/**
 * The subscription's invoices that are not paid, oldest period first. An ended subscription's
 * drafts are left out: nobody can pay a draft.
 */
export const unpaidInvoicesOf = ({ status, invoices }: RecordedSubscription) =>
  invoices
    .filter((i) => i.status === "open" || (i.status === "draft" && status !== "ended"))
    .map((invoice) => ({ invoice, kind: invoiceKind(invoice, invoices) }));
