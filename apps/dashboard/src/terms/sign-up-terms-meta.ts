// SPDX-License-Identifier: AGPL-3.0-only
// The meta elements in which the Worker names, in each dashboard page, the Terms of Service a
// sign-up accepts (ADR 0071): their version and the two pages the sign-in page's box links to,
// all three where the installation asks for Terms, none where it does not. Copies of
// composition's `TERMS_META_NAMES`, because the dashboard may not import the server's code;
// apps/workers/test/terms.test.ts fails when they differ.

export const TERMS_VERSION_META_NAME = "customer-lite-terms-version";
export const TERMS_URL_META_NAME = "customer-lite-terms-url";
export const PRIVACY_URL_META_NAME = "customer-lite-privacy-url";
