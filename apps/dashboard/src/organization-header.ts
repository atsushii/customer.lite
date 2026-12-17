// SPDX-License-Identifier: AGPL-3.0-only
// The header that names the organization of a session's `organization` action (ADR 0068).
// A copy of core's `ORGANIZATION_HEADER`, because the dashboard may not import core;
// apps/workers/test/dashboard.test.ts fails when the two differ.

export const ORGANIZATION_HEADER = "Customer-Lite-Organization";
