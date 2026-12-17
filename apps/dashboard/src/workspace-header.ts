// SPDX-License-Identifier: AGPL-3.0-only
// The header that names the workspace of a session's `workspace` action (ADR 0041).
// A copy of core's `WORKSPACE_HEADER`, because the dashboard may not import core;
// apps/workers/test/dashboard.test.ts fails when the two differ.

export const WORKSPACE_HEADER = "Customer-Lite-Workspace";
