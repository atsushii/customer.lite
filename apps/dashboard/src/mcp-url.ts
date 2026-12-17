// SPDX-License-Identifier: AGPL-3.0-only
import { MCP_URL_META_NAME } from "./mcp-url-meta";

/**
 * MCP's URL, which the dashboard cannot tell from its own origin once MCP has a
 * host of its own (ADR 0053): the one the page names, or, where it names none,
 * as in development, the page's own origin's `/mcp`.
 */
export function mcpUrl(): string {
  const named = document
    .querySelector(`meta[name="${MCP_URL_META_NAME}"]`)
    ?.getAttribute("content");
  return named || `${window.location.origin}/mcp`;
}

/** The command that adds Customer.lite's MCP to Claude Code; it signs in by OAuth, with no key. */
export function mcpAddCommand(): string {
  return `claude mcp add --transport http customer-lite ${mcpUrl()}`;
}
