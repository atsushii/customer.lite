// SPDX-License-Identifier: AGPL-3.0-only
// The meta element with which the Worker says, in each dashboard page, that MCP OAuth is
// on (ADR 0051): present, with the content "true", only when it is. A copy of composition's
// `MCP_OAUTH_META_NAME`, because the dashboard may not import the server's code;
// apps/workers/test/dashboard.test.ts fails when the two differ.

export const MCP_OAUTH_META_NAME = "customer-lite-mcp-oauth";
