// SPDX-License-Identifier: AGPL-3.0-only
// The meta element with which the Worker says, in each dashboard page, that the installation
// enforces billing, which it does in cloud mode only (ADR 0068; docs/architecture.md, "Cloud and
// self-hosted editions"): present, with the content "true", only then. A self-hosted installation
// has no billing. Whether plans are sold is another matter, which the Billing page learns from
// `billing.get` (`payments_unavailable`). A copy of composition's `BILLING_META_NAME`, because the
// dashboard may not import the server's code; apps/workers/test/dashboard.test.ts fails when the
// two differ.

export const BILLING_META_NAME = "customer-lite-billing";
