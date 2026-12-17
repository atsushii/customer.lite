// SPDX-License-Identifier: AGPL-3.0-only
// The meta element in which the Worker names MCP's URL in each dashboard page
// (ADR 0053). A copy of composition's `MCP_URL_META_NAME`, because the dashboard
// may not import the server's code; apps/workers/test/dashboard.test.ts fails when the two differ.

export const MCP_URL_META_NAME = "customer-lite-mcp-url";
