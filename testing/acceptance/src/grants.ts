// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiScope } from "@customer-lite/core";
import type { TestProject } from "./fixture";
import type { AcceptanceHarness } from "./harness";
import type { SessionUser, sessionFixture } from "./sessions";

const ORIGIN = "https://api.test";
const GRANT_CLIENT_ID = "https://client.test/oauth/metadata.json";
const REDIRECT_URI = "http://127.0.0.1:43210/callback";

/** A project whose `apiKey` is a grant's access token, so the fixture's MCP helpers call tools with it. */
export interface GrantHolder extends TestProject {
  grantId: string;
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

const sha256 = async (value: string) =>
  b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

/**
 * OAuth grants on `/mcp` (ADR 0051), made as a client makes them: authorize with the user's
 * session, the consent POST, and the code exchange, through the root with MCP OAuth on.
 */
export function grantFixture(
  harness: AcceptanceHarness,
  sessions: ReturnType<typeof sessionFixture>,
) {
  harness.oauthClients.publish(GRANT_CLIENT_ID, {
    client_id: GRANT_CLIENT_ID,
    client_name: "Test Client",
    redirect_uris: ["http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });

  let counter = 0;
  const ip = () => `198.18.0.${(++counter % 250) + 1}`;

  /** The user connects the test client to the project with these scopes; the grant's access token. */
  async function grantFor(
    user: SessionUser,
    project: TestProject,
    apiScopes: readonly ApiScope[] = ["read", "write", "send", "admin"],
  ): Promise<GrantHolder> {
    sessions.applySessionSettings();
    const before = await grantIdsOf(user);
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const query = new URLSearchParams({
      response_type: "code",
      client_id: GRANT_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: `${apiScopes.join(" ")} offline_access`,
      state: "s",
      code_challenge: await sha256(verifier),
      code_challenge_method: "S256",
      resource: `${ORIGIN}/mcp`,
    });
    const authorized = await harness.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/authorize?${query}`, {
        headers: { cookie: user.cookie, "cf-connecting-ip": ip() },
        redirect: "manual",
      }),
    );
    const page = new URL(authorized.headers.get("location") ?? "", ORIGIN);
    if (page.pathname !== "/oauth/consent")
      throw new Error(`authorize answered ${authorized.status}`);
    const consented = await harness.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/consent`, {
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
      }),
    );
    const body = (await consented.json()) as { url?: string; error?: string };
    if (body.url === undefined) throw new Error(`consent refused: ${body.error}`);
    const code = new URL(body.url).searchParams.get("code")!;
    const token = await harness.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip() },
        body: new URLSearchParams({
          client_id: GRANT_CLIENT_ID,
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: REDIRECT_URI,
          resource: `${ORIGIN}/mcp`,
        }).toString(),
      }),
    );
    if (token.status !== 200) throw new Error(`token ${token.status} ${await token.text()}`);
    const { access_token } = (await token.json()) as { access_token: string };
    const made = [...(await grantIdsOf(user))].filter((id) => !before.has(id));
    if (made.length !== 1) throw new Error(`expected one new grant, got ${made.length}`);
    return { ...project, apiKey: access_token, grantId: made[0]! };
  }

  /** The IDs of the user's grants, as `grants.list` shows them to the user's session. */
  async function grantIdsOf(user: SessionUser): Promise<Set<string>> {
    const listed = await sessions.asUser(user, "GET", "/api/grants");
    if (listed.status !== 200) throw new Error(`grants.list answered ${listed.status}`);
    return new Set((listed.body.grants as Array<{ id: string }>).map((g) => g.id));
  }

  return { grantFor };
}
