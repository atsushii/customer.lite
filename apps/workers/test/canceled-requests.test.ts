// SPDX-License-Identifier: AGPL-3.0-only
import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signInUser } from "./session";
import {
  clientDocuments,
  envOverrides,
  fetchedClientDocuments,
  isolateEnv,
  slowClientDocuments,
} from "./worker";

// Sign-in is built once per environment, so the requests an isolate serves share it
// and its database instance (ADR 0040). A browser that reloads cancels its requests,
// and a request canceled in the middle of a query must not break the ones after it.

const ORIGIN = "https://api.test";

/** How long a later request may take before the test counts it as never answered. */
const ANSWER_WITHIN_MS = 3000;

/** The control database, except that the next query, once armed, answers only after a while. */
function slowControlDb() {
  let armed = false;
  let reached = false;
  const db = new Proxy(env.CONTROL_DB, {
    get(target, key) {
      if (key !== "prepare") return Reflect.get(target, key);
      return (query: string) => {
        if (!armed) return target.prepare(query);
        armed = false;
        reached = true;
        return {
          bind: (...values: unknown[]) => ({
            all: async () => {
              await new Promise((resolve) => setTimeout(resolve, 1000));
              return target
                .prepare(query)
                .bind(...values)
                .all();
            },
          }),
        };
      };
    },
  });
  // Polled, not settled by the slow request: a promise that request settled would run
  // the test's continuation in it, and the test cancels it.
  const slowNext = () => {
    armed = true;
    reached = false;
  };
  const untilReached = async () => {
    while (!reached) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  return { db, slowNext, untilReached };
}

/** The response, or "no answer" when none came in time. */
async function within(response: Promise<Response>): Promise<Response | "no answer"> {
  const timeout = new Promise<"no answer">((resolve) =>
    setTimeout(() => resolve("no answer"), ANSWER_WITHIN_MS),
  );
  return Promise.race([response, timeout]);
}

const statusOf = (answer: Response | "no answer") =>
  answer === "no answer" ? answer : answer.status;

/**
 * A signed-in user whose requests share one environment over a control database that can
 * stall; with `mcpOAuth`, MCP OAuth is on, whose plugin writes to the database while sign-in
 * initializes (ADR 0051).
 */
async function isolateWithSlowDb(name: string, { mcpOAuth = false } = {}) {
  const user = await signInUser(name);
  const control = slowControlDb();
  Object.assign(envOverrides, { CONTROL_DB: control.db });
  if (mcpOAuth) envOverrides.MCP_OAUTH = "true";
  isolateEnv.shared = true;
  const getSession = (signal?: AbortSignal) =>
    SELF.fetch(`${ORIGIN}/api/auth/get-session`, {
      headers: { cookie: user.cookie, "cf-connecting-ip": "203.0.113.200" },
      signal,
    });
  /** Starts a get-session whose first query is slow, and cancels it in the middle of that query. */
  const cancelInSlowQuery = async () => {
    control.slowNext();
    const reload = new AbortController();
    const canceled = getSession(reload.signal);
    await control.untilReached();
    reload.abort();
    await expect(canceled).rejects.toThrow();
  };
  /** The isolate still answers the user's session and their workspaces. */
  const expectAnswers = async () => {
    const session = await within(getSession());
    expect(statusOf(session)).toBe(200);
    expect(((await (session as Response).json()) as { user: { id: string } }).user.id).toBe(
      user.userId,
    );
    const workspaces = await within(
      SELF.fetch(`${ORIGIN}/api/workspaces`, { headers: { cookie: user.cookie } }),
    );
    expect(statusOf(workspaces)).toBe(200);
  };
  return { getSession, cancelInSlowQuery, expectAnswers };
}

it("answers a session's requests after one was canceled in the middle of a query", async () => {
  const isolate = await isolateWithSlowDb("canceled");
  // Sign-in is built and initialized for this environment.
  expect((await isolate.getSession()).status).toBe(200);

  await isolate.cancelInSlowQuery();
  await isolate.expectAnswers();
}, 15_000);

it("answers a session's requests after the first, which builds sign-in, was canceled", async () => {
  const isolate = await isolateWithSlowDb("canceled-first");
  // The first request of this environment builds sign-in; its first query is slow.
  await isolate.cancelInSlowQuery();
  await isolate.expectAnswers();
}, 15_000);

it("answers a session's requests after the first was canceled while sign-in initialized", async () => {
  const isolate = await isolateWithSlowDb("canceled-init", { mcpOAuth: true });
  // The first request of this environment builds sign-in; its first query, the OAuth
  // plugin's initialization, is slow, so the request is canceled before sign-in is ready.
  await isolate.cancelInSlowQuery();
  await isolate.expectAnswers();
}, 15_000);

/**
 * A signed-in user whose requests share one environment with MCP OAuth on, authorizing
 * clients identified by their metadata documents (CIMD, ADR 0051).
 */
async function isolateWithClients(name: string) {
  const user = await signInUser(name);
  envOverrides.MCP_OAUTH = "true";
  isolateEnv.shared = true;
  let ips = 0;
  /** A client whose document the stubbed network serves. */
  const client = (url: string) => {
    clientDocuments.set(url, {
      client_id: url,
      client_name: "Test Client",
      redirect_uris: ["http://127.0.0.1/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    return url;
  };
  const authorize = (clientId: string, signal?: AbortSignal) =>
    SELF.fetch(
      `${ORIGIN}/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: "http://127.0.0.1:43210/callback",
        scope: "read offline_access",
        state: "s",
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        code_challenge_method: "S256",
        resource: `${ORIGIN}/mcp`,
      })}`,
      {
        // One client IP per request, so the per-IP fetch limit never refuses one here.
        headers: { cookie: user.cookie, "cf-connecting-ip": `203.0.113.${++ips}` },
        redirect: "manual",
        signal,
      },
    );
  /** Whether the answer is the consent page the dashboard serves. */
  const isConsent = (answer: Response | "no answer") =>
    answer !== "no answer" &&
    answer.status === 302 &&
    new URL(answer.headers.get("location") ?? "", ORIGIN).pathname === "/oauth/consent";
  /** Waits until the stubbed network was asked for the document; fails after a while. */
  const untilFetched = async (clientId: string) => {
    const deadline = Date.now() + ANSWER_WITHIN_MS;
    while (!fetchedClientDocuments.includes(clientId)) {
      if (Date.now() > deadline) throw new Error(`${clientId} was never fetched`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  /** Starts an authorize whose document is slow, and cancels it in the middle of the fetch. */
  const cancelInFetch = async (clientId: string) => {
    slowClientDocuments.set(clientId, 1000);
    const reload = new AbortController();
    const canceled = authorize(clientId, reload.signal);
    await untilFetched(clientId);
    reload.abort();
    await expect(canceled).rejects.toThrow();
    slowClientDocuments.delete(clientId);
  };
  expect((await within(authorize(client("https://warm.test/metadata.json")))) !== "no answer").toBe(
    true,
  );
  return { client, authorize, isConsent, untilFetched, cancelInFetch };
}

describe("client metadata documents, with a request canceled while one was fetched", () => {
  afterEach(() => vi.restoreAllMocks());

  it("authorizes the client after its first authorize was canceled", async () => {
    const isolate = await isolateWithClients("canceled-cimd");
    const clientId = isolate.client("https://canceled.test/metadata.json");
    await isolate.cancelInFetch(clientId);
    expect(isolate.isConsent(await within(isolate.authorize(clientId)))).toBe(true);
  }, 15_000);

  it("serves other clients' documents from the cache while one is fetched", async () => {
    const isolate = await isolateWithClients("cimd-cache");
    const stored = isolate.client("https://stored.test/metadata.json");
    expect(isolate.isConsent(await isolate.authorize(stored))).toBe(true);
    const slow = isolate.client("https://slow.test/metadata.json");
    slowClientDocuments.set(slow, 1000);
    const pending = isolate.authorize(slow);
    await isolate.untilFetched(slow);
    expect(isolate.isConsent(await within(isolate.authorize(stored)))).toBe(true);
    expect(isolate.isConsent(await pending)).toBe(true);
    expect(fetchedClientDocuments.filter((url) => url === stored)).toEqual([stored]);
  }, 15_000);

  it("starts afresh once the canceled fetches have held cimd()'s permits too long", async () => {
    const isolate = await isolateWithClients("cimd-stuck");
    // cimd() 1.7.25 lets 4 fetches run at once per origin by default; each canceled one keeps
    // its permit, so a new client of that origin is refused meanwhile.
    for (const n of [1, 2, 3, 4]) {
      await isolate.cancelInFetch(isolate.client(`https://stuck.test/${n}/metadata.json`));
    }
    const next = isolate.client("https://stuck.test/5/metadata.json");
    expect((await within(isolate.authorize(next))) === "no answer").toBe(false);
    expect(fetchedClientDocuments).not.toContain(next);
    // Past 15 seconds: no resolution of a running request takes that long, so they were canceled.
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 15_000);
    expect(isolate.isConsent(await within(isolate.authorize(next)))).toBe(true);
  }, 30_000);
});
