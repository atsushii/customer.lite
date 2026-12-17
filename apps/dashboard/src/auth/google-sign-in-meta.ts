// SPDX-License-Identifier: AGPL-3.0-only
// The meta element in which the Worker says, in each dashboard page, that the installation offers
// sign-in with Google (ADR 0040): "true" where its Google client is configured, absent where it is
// not. A copy of composition's `GOOGLE_SIGN_IN_META_NAME`, because the dashboard may not import the
// server's code; apps/workers/test/dashboard.test.ts fails when they differ.

export const GOOGLE_SIGN_IN_META_NAME = "customer-lite-google-sign-in";
