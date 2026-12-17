// SPDX-License-Identifier: AGPL-3.0-only
// The meta elements in which the Worker names, in each dashboard page, the links Help offers:
// where the docs are published, the changelog, the status page, and how to reach a person; and,
// beside Help rather than in it, the source code of the version the installation runs (ADR 0027).
// Each is present only when the installation configures it. Copies of composition's
// `HELP_LINK_META_NAMES`, because the dashboard may not import the server's code;
// apps/workers/test/dashboard.test.ts fails when they differ.

export const DOCS_URL_META_NAME = "customer-lite-docs-url";
export const CHANGELOG_URL_META_NAME = "customer-lite-changelog-url";
export const STATUS_URL_META_NAME = "customer-lite-status-url";
export const CONTACT_URL_META_NAME = "customer-lite-contact-url";
export const SOURCE_URL_META_NAME = "customer-lite-source-url";
