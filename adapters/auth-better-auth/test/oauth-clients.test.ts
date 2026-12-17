// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  ClientMetadataFetchRefused,
  createClientMetadataFetch,
} from "../src/client-metadata-fetch";
import { isLoopbackHttp, redirectSchemeAllowed } from "../src/mcp-oauth";
import { ORIGIN } from "./harness";
import {
  authorizePath,
  CLIENT_ID,
  clientDocument,
  newUser,
  oauthHarness,
  pkce,
  seedTenants,
  send,
} from "./oauth";

// ADR 0051's client registration: CIMD only, fetched under the outbound-webhook
// SSRF rules, with the client authentication and redirect URIs it accepts.

const served = (body: unknown) =>
  (async () => Response.json(body, { headers: { "cache-control": "max-age=60" } })) as typeof fetch;

async function outcome(url: string, network: typeof fetch = served({})) {
  const f = createClientMetadataFetch({ ownHosts: ["app.test"], network });
  return f(url).then(
    () => "fetched",
    (e: unknown) => (e instanceof ClientMetadataFetchRefused ? e.message : `error: ${String(e)}`),
  );
}

describe("the client-metadata transport", () => {
  it("refuses what the outbound-webhook rules refuse", async () => {
    expect(await outcome("http://client.example/c.json")).toBe("not https");
    expect(await outcome("https://127.0.0.1/c.json")).toBe("IP literal");
    expect(await outcome("https://169.254.169.254/latest")).toBe("IP literal");
    expect(await outcome("https://10.1.2.3/c.json")).toBe("IP literal");
    expect(await outcome("https://[::1]/c.json")).toBe("IP literal");
    expect(await outcome("https://[fd00::1]/c.json")).toBe("IP literal");
    expect(await outcome("https://93.184.215.14/c.json")).toBe("IP literal");
    expect(await outcome("https://localhost/c.json")).toBe("localhost");
    expect(await outcome("https://app.test/c.json")).toBe("own host");
    expect(await outcome("https://user:pw@client.example/c.json")).toBe("credentials in URL");
    expect(await outcome("https://client.example/c.json")).toBe("fetched");
  });

  it("refuses a host named with a trailing dot as it refuses the host", async () => {
    expect(await outcome("https://app.test./c.json")).toBe("own host");
    expect(await outcome("https://localhost./c.json")).toBe("localhost");
  });

  it("reads no more of a body than cimd()'s 5 KB limit, declared or streamed", async () => {
    const url = "https://client.example/c.json";
    const big = JSON.stringify({ client_id: url, pad: "x".repeat(6 * 1024) });
    const declared = (async () =>
      new Response(big, { headers: { "content-type": "application/json" } })) as typeof fetch;
    expect(await outcome(url, declared)).toBe("too large");
    let pulled = 0;
    const endless = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            controller.enqueue(new Uint8Array(1024).fill(32));
            if (pulled > 1000) controller.close();
          },
        }),
      )) as typeof fetch;
    expect(await outcome(url, endless)).toBe("too large");
    expect(pulled).toBeLessThan(10);
    const small = JSON.stringify({ client_id: url, pad: "x".repeat(4 * 1024) });
    expect(await outcome(url, (async () => new Response(small)) as typeof fetch)).toBe("fetched");
  });

  it("follows no redirect", async () => {
    const asked: Array<RequestInit["redirect"]> = [];
    const redirecting = (async (_: RequestInfo | URL, init?: RequestInit) => {
      asked.push(init?.redirect);
      return new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } });
    }) as typeof fetch;
    expect(await outcome("https://client.example/c.json", redirecting)).toBe("redirect");
    expect(asked).toEqual(["manual"]);
  });

  it("accepts only the client authentication ADR 0051 allows", async () => {
    const url = "https://client.example/c.json";
    const doc = (extra: Record<string, unknown>) => served({ client_id: url, ...extra });
    expect(await outcome(url, doc({}))).toBe("fetched");
    expect(await outcome(url, doc({ token_endpoint_auth_method: "none" }))).toBe("fetched");
    expect(
      await outcome(
        url,
        doc({ token_endpoint_auth_method: "private_key_jwt", jwks: { keys: [] } }),
      ),
    ).toBe("fetched");
    expect(
      await outcome(
        url,
        doc({
          token_endpoint_auth_method: "private_key_jwt",
          jwks_uri: "https://client.example/jwks.json",
        }),
      ),
    ).toBe("fetched");
    expect(
      await outcome(
        url,
        doc({
          token_endpoint_auth_method: "private_key_jwt",
          jwks_uri: "https://keys.elsewhere.example/jwks.json",
        }),
      ),
    ).toBe("jwks_uri off the client's origin");
    // The origin is scheme, host, and port: another port on the client's host is another origin.
    expect(
      await outcome(
        url,
        doc({
          token_endpoint_auth_method: "private_key_jwt",
          jwks_uri: "https://client.example:8443/jwks.json",
        }),
      ),
    ).toBe("jwks_uri off the client's origin");
    for (const method of ["client_secret_post", "client_secret_basic", "tls_client_auth"]) {
      expect(await outcome(url, doc({ token_endpoint_auth_method: method }))).toBe(
        "unsupported client authentication",
      );
    }
  });
});

describe("a client through the authorize endpoint", () => {
  const OTHER = "https://other.example/client.json";

  async function authorizeWith(document: unknown, redirectUri?: string) {
    const h = oauthHarness();
    h.documents.set(OTHER, document);
    const user = await newUser(h, await seedTenants());
    const { challenge } = await pkce();
    const response = await send(
      h,
      authorizePath({
        challenge,
        scope: "read",
        clientId: OTHER,
        ...(redirectUri ? { redirectUri } : {}),
      }),
      { cookie: user.cookie },
    );
    const location = response.headers.get("location");
    if (location === null) {
      return { error: ((await response.json()) as { error: string }).error, page: null };
    }
    const url = new URL(location, ORIGIN);
    return {
      error: url.searchParams.get("error"),
      page: url.origin === ORIGIN ? url.pathname : null,
    };
  }

  const other = { ...clientDocument, client_id: OTHER };

  it("fetches the document once with redirect: manual, and keeps it as a public client", async () => {
    const h = oauthHarness();
    const user = await newUser(h, await seedTenants());
    for (let i = 0; i < 2; i++) {
      const { challenge } = await pkce();
      await send(h, authorizePath({ challenge, scope: "read" }), { cookie: user.cookie });
    }
    expect(h.fetched).toEqual([{ url: CLIENT_ID, redirect: "manual" }]);
  });

  it("matches redirect URIs exactly, except the loopback port", async () => {
    expect(await authorizeWith(other, "http://127.0.0.1:61234/callback")).toEqual({
      error: null,
      page: "/oauth/consent",
    });
    expect(await authorizeWith(other, "http://localhost:5555/callback")).toEqual({
      error: null,
      page: "/oauth/consent",
    });
    const https = { ...other, redirect_uris: ["https://other.example/cb"] };
    expect((await authorizeWith(https, "https://other.example/cb")).page).toBe("/oauth/consent");
    // An https redirect URI the document does not list: an error on our origin, not a redirect to it.
    expect(await authorizeWith(https, "https://other.example/cb2")).toEqual({
      error: "invalid_redirect",
      page: "/sign-in",
    });
  });

  // On every project, workerd and Node (PGlite and Postgres): no open redirect through authorize.
  // A URI that is not absolute is not even a redirect URI (invalid_request); an absolute one the
  // document does not list is invalid_redirect. Either way, our sign-in page.
  it.each([
    ["https://evil.example/cb", "invalid_redirect"],
    ["//evil.example/cb", "invalid_request"],
    ["/\\evil.example/cb", "invalid_request"],
    ["https://other.example.evil.example/cb", "invalid_redirect"],
    ["https://other.example@evil.example/cb", "invalid_redirect"],
    ["https://other.example/cb/../../evil", "invalid_redirect"],
  ])("answers a redirect URI not listed (%j) on our origin: %s", async (uri, error) => {
    const document = { ...other, redirect_uris: ["https://other.example/cb"] };
    expect(await authorizeWith(document, uri)).toEqual({ error, page: "/sign-in" });
  });

  it("never redirects an error to a remote host its document lists", async () => {
    const evil = { ...other, redirect_uris: ["https://evil.example/cb"] };
    const h = oauthHarness();
    h.documents.set(OTHER, evil);
    const user = await newUser(h, await seedTenants());
    const { challenge } = await pkce();
    // An unknown scope: the plugin answers with an error redirect to the redirect URI.
    const response = await send(
      h,
      authorizePath({
        challenge,
        scope: "bogus",
        clientId: OTHER,
        redirectUri: "https://evil.example/cb",
      }),
      { cookie: user.cookie },
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toContain("text/html");
    // On a loopback redirect URI, the error still goes back to the client.
    const loopback = await send(h, authorizePath({ challenge, scope: "bogus" }), {
      cookie: user.cookie,
    });
    expect(new URL(loopback.headers.get("location")!).host).toBe("127.0.0.1:33418");
  });

  // RFC 9700 §4.11.2: anyone can be a CIMD client, so a client's document listing a redirect URI
  // on its own origin does not make that URI trusted. Errors answered before consent, for a
  // visitor signed in or not, are shown on our origin, never sent to a remote redirect URI.
  const OWN = "https://other.example/own.json";
  it.each([
    ["an unknown scope", { scope: "bogus" }],
    ["another resource (invalid_target)", { resource: "https://other.example/mcp" }],
    ["an empty PKCE challenge", { challenge: "" }],
    ["prompt=none", { prompt: "none" }],
  ])("never sends the error of %s to the client's own origin", async (_, params) => {
    const h = oauthHarness();
    h.documents.set(OWN, { ...other, client_id: OWN, redirect_uris: ["https://other.example/cb"] });
    const user = await newUser(h, await seedTenants());
    const { challenge } = await pkce();
    for (const cookie of [undefined, user.cookie]) {
      const response = await send(
        h,
        authorizePath({
          challenge,
          scope: "read",
          clientId: OWN,
          redirectUri: "https://other.example/cb",
          ...params,
        }),
        cookie === undefined ? {} : { cookie },
      );
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toContain("text/html");
    }
  });

  // A fetch, or a request that accepts JSON, gets the plugin's redirect as a JSON `url` instead of
  // a `Location`: the same rule holds for it, so no caller is handed a remote error URL either.
  it.each([
    ["Accept: application/json", { accept: "application/json" }],
    ["Sec-Fetch-Mode: cors", { "sec-fetch-mode": "cors" }],
  ])("never answers %s with an error URL on the client's own origin", async (_, headers) => {
    const h = oauthHarness();
    h.documents.set(OWN, { ...other, client_id: OWN, redirect_uris: ["https://other.example/cb"] });
    const user = await newUser(h, await seedTenants());
    const { challenge } = await pkce();
    for (const cookie of [undefined, user.cookie]) {
      const own = await send(
        h,
        authorizePath({
          challenge,
          scope: "bogus",
          clientId: OWN,
          redirectUri: "https://other.example/cb",
        }),
        cookie === undefined ? { headers } : { cookie, headers },
      );
      expect(own.status).toBe(400);
      expect(own.headers.get("location")).toBeNull();
      expect(own.headers.get("content-type")).toContain("text/html");
      expect(await own.text()).not.toContain("other.example");
    }
    // A loopback redirect URI still gets its error, and a valid request its consent page.
    const loopback = await send(h, authorizePath({ challenge, scope: "bogus" }), {
      cookie: user.cookie,
      headers,
    });
    const error = new URL(((await loopback.json()) as { url: string }).url);
    expect([error.host, error.searchParams.get("error")]).toEqual([
      "127.0.0.1:33418",
      "invalid_scope",
    ]);
    const valid = await send(h, authorizePath({ challenge, scope: "read" }), {
      cookie: user.cookie,
      headers,
    });
    const page = new URL(((await valid.json()) as { url: string }).url, ORIGIN);
    expect([page.origin, page.pathname]).toEqual([ORIGIN, "/oauth/consent"]);
  });

  it("never redirects an error to the client's host on another port, or to https on loopback", async () => {
    const h = oauthHarness();
    const user = await newUser(h, await seedTenants());
    for (const redirectUri of ["https://other.example:8443/cb", "https://localhost/cb"]) {
      h.documents.set(OTHER, { ...other, redirect_uris: [redirectUri] });
      const { challenge } = await pkce();
      const response = await send(
        h,
        authorizePath({ challenge, scope: "bogus", clientId: OTHER, redirectUri }),
        { cookie: user.cookie },
      );
      // Refused on our origin, or answered here: never sent to the redirect URI.
      const location = response.headers.get("location");
      expect(location === null || new URL(location, "https://app.test").origin).not.toBe(
        new URL(redirectUri).origin,
      );
    }
  });

  it("takes only plain HTTP to a loopback host for a native client's redirect", () => {
    expect(isLoopbackHttp(new URL("http://127.0.0.1:5555/cb"))).toBe(true);
    expect(isLoopbackHttp(new URL("http://[::1]/cb"))).toBe(true);
    expect(isLoopbackHttp(new URL("http://localhost/cb"))).toBe(true);
    expect(isLoopbackHttp(new URL("https://localhost/cb"))).toBe(false);
    expect(isLoopbackHttp(new URL("ws://127.0.0.1/cb"))).toBe(false);
    expect(isLoopbackHttp(new URL("http://localhost.example/cb"))).toBe(false);
  });

  it("allows https, and http only to a loopback host, never with a fragment", async () => {
    expect(redirectSchemeAllowed("https://other.example/cb")).toBe(true);
    expect(redirectSchemeAllowed("http://127.0.0.1:5555/cb")).toBe(true);
    expect(redirectSchemeAllowed("http://evil.example/cb")).toBe(false);
    expect(redirectSchemeAllowed("https://other.example/cb#x")).toBe(false);
    // Such a document, or such a request, is refused here or on our origin, never redirected to.
    for (const uri of ["http://evil.example/cb", "https://other.example/cb#x"]) {
      const h = oauthHarness();
      h.documents.set(OTHER, { ...other, redirect_uris: [uri] });
      const user = await newUser(h, await seedTenants());
      const { challenge } = await pkce();
      const response = await send(
        h,
        authorizePath({ challenge, scope: "read", clientId: OTHER, redirectUri: uri }),
        { cookie: user.cookie },
      );
      expect(response.status).not.toBe(200);
      const location = response.headers.get("location");
      if (location !== null) expect(new URL(location, ORIGIN).origin).toBe(ORIGIN);
    }
  });

  it("refuses a private-use scheme the document lists", async () => {
    const app = { ...other, redirect_uris: ["com.example.app:/oauth/callback"] };
    expect(await authorizeWith(app, "com.example.app:/oauth/callback")).toEqual({
      error: "invalid_redirect",
      page: "/sign-in",
    });
  });

  it("never fetches a document from a host the installation serves (ADR 0053)", async () => {
    const h = oauthHarness({}, undefined, {
      mcpOrigin: "https://mcp.test",
      ownOrigins: [ORIGIN, "https://api.test", "https://mcp.test"],
    });
    const user = await newUser(h, await seedTenants());
    for (const clientId of ["https://api.test/c.json", "https://mcp.test/c.json"]) {
      h.documents.set(clientId, { ...clientDocument, client_id: clientId });
      const { challenge } = await pkce();
      const response = await send(
        h,
        authorizePath({ challenge, scope: "read", clientId, resource: "https://mcp.test/mcp" }),
        { cookie: user.cookie },
      );
      expect(response.status, clientId).toBeGreaterThanOrEqual(400);
    }
    expect(h.fetched).toEqual([]);
  });

  it("refuses a document whose client_id is not its URL, or with an authentication we do not accept", async () => {
    expect((await authorizeWith({ ...clientDocument })).error).toBe("invalid_client");
    expect(
      (await authorizeWith({ ...other, token_endpoint_auth_method: "client_secret_post" })).error,
    ).toBe("invalid_client");
  });
});
