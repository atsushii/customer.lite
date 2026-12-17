// SPDX-License-Identifier: AGPL-3.0-only
import {
  unrestrictedApiAccess,
  type ControlStore,
  type ApiAccessEntitlement,
  type VerifiedGrant,
} from "@customer-lite/core";
import type { McpOAuthSettings, SignInOptions } from "../src/options";
import {
  cookieHeader,
  db,
  freshEmail,
  freshIp,
  harness,
  ORIGIN,
  signInWithCode,
  SINGLE_ORIGIN,
  userIdOf,
  type Harness,
} from "./harness";
import { controlPlane } from "./control-plane";

// MCP OAuth through the mount (ADR 0051), with the client's metadata document
// served by a stub network: a whole authorization as Claude Code makes it, and
// the requests of its parts. Placeholder values only.

export const RESOURCE = `${ORIGIN}/mcp`;
export const ISSUER = `${ORIGIN}/api/auth`;
export const CLIENT_ID = "https://client.example/oauth/client-metadata.json";
export const REDIRECT_URI = "http://127.0.0.1:33418/callback";

export const clientDocument = {
  client_id: CLIENT_ID,
  client_name: "Test Client",
  redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

export interface OAuthHarness extends Harness {
  /** The documents the stub network serves, by URL; anything else is a network error. */
  documents: Map<string, unknown>;
  /** Every URL that reached the network, with the `redirect` it asked for. */
  fetched: Array<{ url: string; redirect: RequestInit["redirect"] }>;
}

/**
 * Sign-in with MCP OAuth on, over the control plane's D1 database; MCP on the
 * app's origin unless `origins` says otherwise (ADR 0053).
 */
export function oauthHarness(
  overrides: Partial<SignInOptions> = {},
  control: ControlStore = controlPlane().controlStore(),
  origins: Pick<McpOAuthSettings, "mcpOrigin" | "ownOrigins"> = SINGLE_ORIGIN,
  apiAccess: ApiAccessEntitlement = unrestrictedApiAccess,
): OAuthHarness {
  const documents = new Map<string, unknown>([[CLIENT_ID, clientDocument]]);
  const fetched: OAuthHarness["fetched"] = [];
  const network = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetched.push({ url, redirect: init?.redirect });
    const document = documents.get(url);
    if (document === undefined) throw new TypeError("network error");
    if (document instanceof Response) return document;
    if (typeof document === "function") return (document as typeof fetch)(input, init);
    return Response.json(document, { headers: { "cache-control": "max-age=3600" } });
  }) as typeof fetch;
  const h = harness({
    mcpOAuth: { control, network, apiAccess, ...origins },
    ...overrides,
  });
  return Object.assign(h, { documents, fetched });
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;

/** Two workspaces: A with two projects, B with one. IDs are unique per call. */
export async function seedTenants() {
  const [a, b] = [`wsp_a_${unique()}`, `wsp_b_${unique()}`];
  const tenants = {
    workspaceA: a,
    workspaceB: b,
    a1: `prj_a1_${unique()}`,
    a2: `prj_a2_${unique()}`,
    b1: `prj_b1_${unique()}`,
  };
  const statements = [
    db().prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0), (?, 0)").bind(a, b),
    db()
      .prepare(
        "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0), (?, ?, 0), (?, ?, 0)",
      )
      .bind(tenants.a1, a, tenants.a2, a, tenants.b1, b),
  ];
  await db().batch(statements);
  return tenants;
}
export type Tenants = Awaited<ReturnType<typeof seedTenants>>;

export interface OAuthUser {
  cookie: string;
  userId: string;
  email: string;
}

/** A signed-in user, with `role` in workspace A. */
export async function newUser(
  h: Harness,
  tenants: Tenants,
  role: "admin" | "member" = "admin",
): Promise<OAuthUser> {
  const email = freshEmail("oauth");
  const signedIn = await signInWithCode(h, email);
  if (signedIn.status !== 200) throw new Error(`sign-in answered ${signedIn.status}`);
  const userId = await userIdOf(email);
  await db()
    .prepare(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 0)",
    )
    .bind(tenants.workspaceA, userId, role)
    .run();
  return { cookie: cookieHeader(signedIn), userId, email };
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

export interface AuthorizeParams {
  challenge: string;
  scope?: string;
  /** null leaves it out. */
  resource?: string | null;
  prompt?: string;
  method?: string;
  redirectUri?: string;
  clientId?: string;
}

export function authorizePath(p: AuthorizeParams): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId ?? CLIENT_ID,
    redirect_uri: p.redirectUri ?? REDIRECT_URI,
    state: "state-123",
    code_challenge: p.challenge,
    code_challenge_method: p.method ?? "S256",
  });
  if (p.scope !== undefined) q.set("scope", p.scope);
  if (p.resource !== null) q.set("resource", p.resource ?? RESOURCE);
  if (p.prompt) q.set("prompt", p.prompt);
  return `/api/auth/oauth2/authorize?${q}`;
}

/** A request through the mount, with a JSON or form body, from a fixed client IP. */
export async function send(
  h: Harness,
  path: string,
  init: {
    method?: string;
    json?: unknown;
    form?: Record<string, string>;
    cookie?: string;
    origin?: string | null;
    contentType?: string;
    /** The client IP; a fresh one when unset. */
    ip?: string;
    /** More request headers, such as a fetch's `Accept` or `Sec-Fetch-Mode`. */
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const headers = new Headers({ ...init.headers, "cf-connecting-ip": init.ip ?? freshIp() });
  if (init.cookie) headers.set("cookie", init.cookie);
  let body: string | undefined;
  if (init.json !== undefined) {
    headers.set("content-type", init.contentType ?? "application/json");
    if (init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
    body = JSON.stringify(init.json);
  } else if (init.form !== undefined) {
    headers.set("content-type", init.contentType ?? "application/x-www-form-urlencoded");
    body = new URLSearchParams(init.form).toString();
  }
  return h.signIn.fetch(
    new Request(path.startsWith("http") ? path : `${ORIGIN}${path}`, {
      method: init.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
      redirect: "manual",
    }),
  );
}

/** The redirect's target, resolved against our origin. */
export function locationOf(response: Response): URL {
  const location = response.headers.get("location");
  if (location === null) throw new Error(`expected a redirect, got ${response.status}`);
  return new URL(location, ORIGIN);
}

/** The signed query the authorize endpoint put on the consent page's URL. */
export function consentQuery(response: Response): string {
  const url = locationOf(response);
  if (url.pathname !== "/oauth/consent") throw new Error(`expected the consent page, got ${url}`);
  return url.search.slice(1);
}

export async function consentTo(
  h: Harness,
  user: OAuthUser,
  oauthQuery: string,
  choice: { project: string; scopes: string[] },
): Promise<Response> {
  return send(h, "/api/auth/oauth2/consent", {
    cookie: user.cookie,
    json: {
      accept: true,
      oauth_query: oauthQuery,
      project_id: choice.project,
      scopes: choice.scopes,
    },
  });
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: string;
}

export interface Connection {
  code: string;
  verifier: string;
  tokens: TokenResponse;
  grant: VerifiedGrant;
  callback: URL;
}

export function exchange(
  h: Harness,
  code: string,
  verifier: string,
  extra: Record<string, string> = {},
) {
  return send(h, "/api/auth/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      resource: RESOURCE,
      ...extra,
    },
  });
}

/** A whole authorization: authorize, consent, code, token; the grant its access token stands for. */
export async function connect(
  h: Harness,
  user: OAuthUser,
  choice: { project: string; scopes?: string[]; scope?: string; clientId?: string },
): Promise<Connection> {
  const { verifier, challenge } = await pkce();
  const clientId = choice.clientId ?? CLIENT_ID;
  const authorized = await send(
    h,
    authorizePath({ challenge, scope: choice.scope ?? "read write offline_access", clientId }),
    { cookie: user.cookie },
  );
  const consented = await consentTo(h, user, consentQuery(authorized), {
    project: choice.project,
    scopes: choice.scopes ?? ["read", "write"],
  });
  if (consented.status !== 200) {
    throw new Error(`consent ${consented.status} ${await consented.text()}`);
  }
  const callback = new URL(((await consented.json()) as { url: string }).url);
  const code = callback.searchParams.get("code");
  if (code === null) throw new Error(`no code in ${callback}`);
  const token = await exchange(h, code, verifier, { client_id: clientId });
  if (token.status !== 200) throw new Error(`token ${token.status} ${await token.text()}`);
  const tokens = (await token.json()) as TokenResponse;
  const grant = await h.signIn.grantVerifier!.verify(tokens.access_token);
  if (grant === null) throw new Error("the access token stands for no live grant");
  return { code, verifier, tokens, grant, callback };
}

export function refresh(h: Harness, refreshToken: string, extra: Record<string, string> = {}) {
  return send(h, "/api/auth/oauth2/token", {
    form: {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
      resource: RESOURCE,
      ...extra,
    },
  });
}

export function revoke(h: Harness, token: string, clientId = CLIENT_ID) {
  return send(h, "/api/auth/oauth2/revoke", { form: { token, client_id: clientId } });
}

/** The grant an access token stands for, or null. */
export const grantOf = (h: Harness, accessToken: string) =>
  h.signIn.grantVerifier!.verify(accessToken);

/** Every value of every control-plane table, one line per row, for the scan for raw secrets. */
export async function dumpTables(): Promise<string> {
  const tables = await db()
    .prepare(
      controlPlane().dialect === "postgres"
        ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'control'"
        : "SELECT name FROM sqlite_master WHERE type = 'table'",
    )
    .all<{ name: string }>();
  const out: string[] = [];
  for (const { name } of tables.results) {
    if (name.startsWith("_cf") || name.startsWith("sqlite_") || name === "d1_migrations") continue;
    const rows = await db().prepare(`SELECT * FROM "${name}"`).all();
    for (const row of rows.results) out.push(`${name}: ${JSON.stringify(row)}`);
  }
  return out.join("\n");
}

/** The unkeyed SHA-256, base64url, of a value: how the plugin stores tokens and codes. */
export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return b64url(new Uint8Array(digest));
}
