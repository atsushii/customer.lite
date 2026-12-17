// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createNodeOutboundHttp, createPinnedFetch } from "../src/index";
import { endlessBody, resolvingTo, startLocalReceiver, type LocalReceiver } from "./local-receiver";

// OutboundHttp on Node over the real pinned network and real sockets (ADR 0079 decision 20).

const PUBLIC = "93.184.215.14";
const request = {
  url: "https://hooks.example.test/in?team=1",
  headers: { "content-type": "application/json", "webhook-id": "whr_1" },
  body: '{"events":[]}',
};

let receiver: LocalReceiver;
beforeAll(async () => {
  receiver = await startLocalReceiver();
});
afterAll(() => receiver.close());
afterEach(() => {
  receiver.received.length = 0;
  receiver.opened.length = 0;
  receiver.respond((_request, response) => response.writeHead(204).end());
});

function adapter(addresses: readonly string[], timeoutMs?: number) {
  const resolve = resolvingTo(addresses);
  const http = createNodeOutboundHttp({
    ownHosts: ["app.example.test"],
    fetch: createPinnedFetch({ resolve, openSocket: receiver.openSocket }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { http, resolve };
}

describe("createNodeOutboundHttp on the pinned network", () => {
  it("posts once to the address it checked, with the URL's host as Host", async () => {
    const { http } = adapter([PUBLIC]);
    expect(await http.post(request)).toEqual({ status: 204, errorClass: null });
    expect(receiver.opened).toEqual([PUBLIC]);
    expect(receiver.received).toEqual([
      { method: "POST", host: "hooks.example.test", url: "/in?team=1", body: request.body },
    ]);
  });

  it.each([
    ["loopback", ["127.0.0.1"]],
    ["the cloud metadata address", ["169.254.169.254"]],
    ["a private address after a public one", [PUBLIC, "192.168.1.1"]],
    ["IPv4-mapped loopback", ["::ffff:127.0.0.1"]],
    ["a NAT64 private address", ["64:ff9b::a00:1"]],
  ])("answers network, sending nothing, when the host resolves to %s", async (_case, addresses) => {
    const { http } = adapter(addresses);
    expect(await http.post(request)).toEqual({ status: null, errorClass: "network" });
    expect(receiver.opened).toEqual([]);
    expect(receiver.received).toEqual([]);
  });

  it("refuses a URL the endpoint rule refuses before resolving it", async () => {
    const { http, resolve } = adapter([PUBLIC]);
    for (const url of [
      "https://127.0.0.1/in",
      "https://2130706433/in",
      "https://[::1]/in",
      "https://localhost/in",
    ]) {
      expect(await http.post({ ...request, url })).toEqual({
        status: null,
        errorClass: "url_refused",
      });
    }
    expect(resolve.calls).toEqual([]);
    expect(receiver.received).toEqual([]);
  });

  it("answers a redirect to a private range with its 3xx, following nothing", async () => {
    const { http } = adapter([PUBLIC]);
    receiver.respond((_request, response) =>
      response.writeHead(307, { location: "http://169.254.169.254/latest/meta-data/" }).end(),
    );
    expect(await http.post(request)).toEqual({ status: 307, errorClass: null });
    expect(receiver.received.map((r) => r.url)).toEqual(["/in?team=1"]);
  });

  it("gives up on a receiver that does not answer: timeout", async () => {
    const { http } = adapter([PUBLIC], 100);
    receiver.respond(() => {});
    expect(await http.post(request)).toEqual({ status: null, errorClass: "timeout" });
  });

  it("does not read the body: it closes the connection mid-stream", async () => {
    const { http } = adapter([PUBLIC]);
    receiver.respond((_request, response) => endlessBody(response));
    expect(await http.post(request)).toEqual({ status: 200, errorClass: null });
    await expect.poll(() => receiver.abandoned()).toBe(true);
  });
});
