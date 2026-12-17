// SPDX-License-Identifier: AGPL-3.0-only
// Sign-in and sessions with Better Auth (ADR 0040). The only package that imports `better-auth`.
export { isAdmitted, type Allowlist } from "./allowlist";
export { createAuthorizationServerStore } from "./authorization-server-store";
export type { SignInOptions, SqlDialect } from "./options";
export { METADATA_PATHS } from "./oauth-routes";
export { MCP_PROTECTED_RESOURCE_METADATA_PATH, mcpProtectedResourceMetadataUrl } from "./mcp-oauth";
export { createRateLimitStore, type RateLimitRule, type RateLimitStore } from "./rate-limits";
export { AUTH_BASE_PATH, AUTH_ROUTES, type AuthRoute } from "./routes";
export { createSignIn, type SignInAdapter } from "./sign-in";
export { SITEVERIFY_URL, type TurnstileSettings } from "./turnstile";
