// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CLIENT_METADATA_MAX_BYTES, createGuardedGet, createPinnedFetch } from "../src/index";
import { endlessBody, resolvingTo, startLocalReceiver, type LocalReceiver } from "./local-receiver";

// The guarded GET Better Auth's CIMD fetch runs on (ADR 0079 decision 20, ADR 0051): the pinned
// network, no redirect, and the body capped at cimd()'s limit, on real sockets.

const PUBLIC = "93.184.215.14";
const DOCUMENT_URL = "https://client.example.test/oauth/client.json";

let receiver: LocalReceiver;
beforeAll(async () => {
  receiver = await startLocalReceiver();
});
afterAll(() => receiver.close());
afterEach(() => {
  receiver.received.length = 0;
  receiver.opened.length = 0;
});

function guardedGet(addresses: readonly string[] = [PUBLIC], timeoutMs?: number) {
  return createGuardedGet({
    fetch: createPinnedFetch({ resolve: resolvingTo(addresses), openSocket: receiver.openSocket }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function answer(status: number, body: string, headers: Record<string, string> = {}) {
  receiver.respond((_request, response) => response.writeHead(status, headers).end(body));
}

describe("createGuardedGet", () => {
  it("answers a document within the limit with its status, headers, and body", async () => {
    const document = JSON.stringify({ client_id: DOCUMENT_URL, client_name: "Example" });
    answer(200, document, { "content-type": "application/json" });
    const response = await guardedGet()(DOCUMENT_URL);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe(document);
    expect(receiver.opened).toEqual([PUBLIC]);
    expect(receiver.received).toMatchObject([{ method: "GET", host: "client.example.test" }]);
  });

  it("answers a document of exactly the limit", async () => {
    answer(200, "x".repeat(CLIENT_METADATA_MAX_BYTES));
    expect((await (await guardedGet()(DOCUMENT_URL)).text()).length).toBe(
      CLIENT_METADATA_MAX_BYTES,
    );
  });

  it("refuses a body over the limit that its content-length declares", async () => {
    answer(200, "x".repeat(CLIENT_METADATA_MAX_BYTES + 1));
    await expect(guardedGet()(DOCUMENT_URL)).rejects.toThrow();
  });

  it("refuses a body that streams past the limit, closing the connection", async () => {
    receiver.respond((_request, response) => endlessBody(response));
    await expect(guardedGet()(DOCUMENT_URL)).rejects.toThrow();
    await expect.poll(() => receiver.abandoned()).toBe(true);
  });

  it("answers a redirect with its 3xx, following nothing", async () => {
    answer(302, "", { location: "http://169.254.169.254/latest/meta-data/" });
    const response = await guardedGet()(DOCUMENT_URL);
    expect(response.status).toBe(302);
    expect(receiver.received).toHaveLength(1);
  });

  it("answers a 304 with no body, for cimd()'s revalidation", async () => {
    answer(304, "");
    const response = await guardedGet()(DOCUMENT_URL);
    expect(response.status).toBe(304);
    expect(response.body).toBeNull();
  });

  it("refuses a host that resolves to a private address, sending nothing", async () => {
    await expect(guardedGet(["10.0.0.1"])(DOCUMENT_URL)).rejects.toThrow();
    expect(receiver.received).toEqual([]);
  });

  it("refuses any method but GET, sending nothing", async () => {
    await expect(guardedGet()(DOCUMENT_URL, { method: "POST", body: "{}" })).rejects.toThrow(
      TypeError,
    );
    expect(receiver.received).toEqual([]);
  });

  it("gives up on a server that does not answer", async () => {
    receiver.respond(() => {});
    await expect(guardedGet([PUBLIC], 100)(DOCUMENT_URL)).rejects.toThrow();
  });

  it("stops when the caller aborts", async () => {
    receiver.respond(() => {});
    const controller = new AbortController();
    const pending = guardedGet()(DOCUMENT_URL, { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toThrow();
  });
});
