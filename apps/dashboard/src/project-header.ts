// SPDX-License-Identifier: AGPL-3.0-only
// The header that names the project of a session's `project` action (ADR 0041).
// A copy of core's `PROJECT_HEADER`, because the dashboard may not import core;
// apps/workers/test/dashboard.test.ts fails when the two differ.

export const PROJECT_HEADER = "Customer-Lite-Project";
