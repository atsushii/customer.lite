// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiScope } from "@customer-lite/core";
import { env, SELF } from "cloudflare:test";
import type { TestProject } from "./fixture";
import { applySessionEnv, type SessionUser } from "./session";
import { clientDocuments, envOverrides } from "./worker";

// OAuth grants for the tests of `/mcp` (ADR 0051), made as a client makes
// them: authorize with the user's session, our consent POST, and the code
// exchange, through the Worker with MCP_OAUTH on. A grant holder is a
// TestProject whose `apiKey` is the access token, so the fixture's MCP helpers
// call tools with it.

const ORIGIN = "https://api.test";
export const GRANT_CLIENT_ID = "https://client.test/oauth/metadata.json";
const REDIRECT_URI = "http://127.0.0.1:43210/callback";

clientDocuments.set(GRANT_CLIENT_ID, {
  client_id: GRANT_CLIENT_ID,
  client_name: "Test Client",
  redirect_uris: ["http://127.0.0.1/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
});

/** Sessions, as `applySessionEnv`, and MCP OAuth on; call it in `beforeEach` with grants. */
export function applyGrantEnv(): void {
  applySessionEnv();
  envOverrides.MCP_OAUTH = "true";
}

export interface GrantHolder extends TestProject {
  grantId: string;
  refreshToken: string;
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

const sha256 = async (value: string) =>
  b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

let counter = 0;
const ip = () => `198.18.0.${(++counter % 250) + 1}`;

async function tokenRequest(form: Record<string, string>) {
  const response = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip() },
    body: new URLSearchParams({ client_id: GRANT_CLIENT_ID, ...form }).toString(),
  });
  if (response.status !== 200) throw new Error(`token ${response.status} ${await response.text()}`);
  return (await response.json()) as { access_token: string; refresh_token: string };
}

/** The grant an access token stands for, read from its row. */
async function grantIdOf(accessToken: string): Promise<string> {
  const row = await env.CONTROL_DB.prepare(
    "SELECT reference_id FROM oauth_access_tokens WHERE token = ?",
  )
    .bind(await sha256(accessToken.slice("cl_oat_".length)))
    .first<{ reference_id: string }>();
  if (row === null) throw new Error("no token row");
  return row.reference_id;
}

/**
 * The user connects a client to the project with these scopes, for `/mcp` on
 * `mcpOrigin` (ADR 0053); the access and refresh tokens it gets.
 */
export async function grantFor(
  user: SessionUser,
  project: TestProject,
  apiScopes: readonly ApiScope[] = ["read", "write", "send", "admin"],
  mcpOrigin = ORIGIN,
): Promise<GrantHolder> {
  applyGrantEnv();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: GRANT_CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: `${apiScopes.join(" ")} offline_access`,
    state: "s",
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
    resource: `${mcpOrigin}/mcp`,
  });
  const authorized = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie: user.cookie, "cf-connecting-ip": ip() },
    redirect: "manual",
  });
  const page = new URL(authorized.headers.get("location") ?? "", ORIGIN);
  if (page.pathname !== "/oauth/consent")
    throw new Error(`authorize answered ${authorized.status}`);
  const consented = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: {
      cookie: user.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
      "cf-connecting-ip": ip(),
    },
    body: JSON.stringify({
      accept: true,
      oauth_query: page.search.slice(1),
      project_id: project.projectId,
      scopes: apiScopes,
    }),
  });
  const body = (await consented.json()) as { url?: string; error?: string };
  if (body.url === undefined) throw new Error(`consent refused: ${body.error}`);
  const code = new URL(body.url).searchParams.get("code")!;
  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
    resource: `${mcpOrigin}/mcp`,
  });
  return {
    ...project,
    apiKey: tokens.access_token,
    refreshToken: tokens.refresh_token,
    grantId: await grantIdOf(tokens.access_token),
  };
}

/** The holder after a refresh: a new access token of the same grant. */
export async function refreshed(holder: GrantHolder): Promise<GrantHolder> {
  applyGrantEnv();
  const tokens = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: holder.refreshToken,
  });
  return { ...holder, apiKey: tokens.access_token, refreshToken: tokens.refresh_token };
}
