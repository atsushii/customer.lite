// SPDX-License-Identifier: AGPL-3.0-only
import { MCP_OAUTH_META_NAME } from "./mcp-oauth-meta";

/**
 * Whether an assistant connects to MCP by signing in (MCP OAuth, ADR 0051), as the page
 * says. Where the page does not say so, as in development, it connects with a project
 * API key, which MCP takes with OAuth on as well.
 */
export function mcpOAuthOn(): boolean {
  return (
    document.querySelector(`meta[name="${MCP_OAUTH_META_NAME}"]`)?.getAttribute("content") ===
    "true"
  );
}
