// SPDX-License-Identifier: AGPL-3.0-only
// The meta element in which the Worker names, in each dashboard page, the site key of Cloudflare
// Turnstile's widget, where the installation configures Turnstile (ADR 0040). A copy of
// composition's `TURNSTILE_SITE_KEY_META_NAME`, because the dashboard may not import the server's
// code; apps/workers/test/dashboard.test.ts fails when they differ.

export const TURNSTILE_SITE_KEY_META_NAME = "customer-lite-turnstile-site-key";
