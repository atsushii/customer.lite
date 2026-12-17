// SPDX-License-Identifier: AGPL-3.0-only
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPinnedFetch, type OpenSocket, type Resolve } from "../src/index";

// The resolver-pinned network (ADR 0079 decision 20), on real sockets: a local server stands in
// for every receiver, and `openSocket` stands in for the last step, opening a TCP connection to
// the address the connector checked. It records that address and connects to the local server
// instead, so no test reaches the internet, and none needs a loopback address to be allowed.

const PUBLIC = "93.184.215.14";
const PUBLIC_V6 = "2606:4700:4700::1111";

interface Seen {
  method: string;
  host: string | undefined;
  url: string;
}

let server: Server;
let port: number;
const seen: Seen[] = [];
let respond: (request: IncomingMessage, response: ServerResponse) => void;

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push({ method: request.method!, host: request.headers.host, url: request.url! });
    respond(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

afterEach(() => {
  seen.length = 0;
  respond = (_request, response) => response.writeHead(204).end();
});
respond = (_request, response) => response.writeHead(204).end();

/** What `openSocket` was asked to connect to. */
interface Opened {
  hostname: string;
  servername: string | null | undefined;
  port: string;
}

function toLocalServer(opened: Opened[]): OpenSocket {
  return (options, callback) => {
    opened.push({
      hostname: options.hostname,
      servername: options.servername,
      port: options.port,
    });
    const socket: Socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => callback(null, socket));
    socket.once("error", (error) => callback(error, null));
  };
}

/** A resolver answering each call with the next of `answers`, the last one from then on. */
function answering(...answers: (readonly string[])[]): Resolve & { calls: string[] } {
  const calls: string[] = [];
  const resolve = async (hostname: string) => {
    calls.push(hostname);
    return answers[Math.min(calls.length - 1, answers.length - 1)]!;
  };
  return Object.assign(resolve, { calls });
}

describe("createPinnedFetch", () => {
  it("connects to the address it checked, keeping the host for the Host header and SNI", async () => {
    const opened: Opened[] = [];
    const resolve = answering([PUBLIC]);
    const fetch = createPinnedFetch({ resolve, openSocket: toLocalServer(opened) });
    const response = await fetch("https://hooks.example.test/in?x=1", {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(204);
    expect(resolve.calls).toEqual(["hooks.example.test"]);
    expect(opened).toEqual([{ hostname: PUBLIC, servername: "hooks.example.test", port: "" }]);
    expect(seen).toEqual([{ method: "POST", host: "hooks.example.test", url: "/in?x=1" }]);
  });

  it("connects to a public IPv6 address as it was resolved", async () => {
    const opened: Opened[] = [];
    const fetch = createPinnedFetch({
      resolve: answering([PUBLIC_V6]),
      openSocket: toLocalServer(opened),
    });
    expect((await fetch("https://hooks.example.test/in")).status).toBe(204);
    expect(opened.map((o) => o.hostname)).toEqual([PUBLIC_V6]);
  });

  it("tries the checked addresses in order when one does not connect", async () => {
    const opened: Opened[] = [];
    const toServer = toLocalServer(opened);
    const fetch = createPinnedFetch({
      resolve: answering([PUBLIC_V6, PUBLIC]),
      openSocket: (options, callback) => {
        if (options.hostname === PUBLIC_V6) {
          opened.push({ hostname: PUBLIC_V6, servername: options.servername, port: options.port });
          callback(new Error("ENETUNREACH"), null);
        } else {
          toServer(options, callback);
        }
      },
    });
    expect((await fetch("https://hooks.example.test/in")).status).toBe(204);
    expect(opened.map((o) => o.hostname)).toEqual([PUBLIC_V6, PUBLIC]);
  });

  describe("refuses the connection, opening no socket", () => {
    it.each([
      ["loopback", ["127.0.0.1"]],
      ["the cloud metadata address", ["169.254.169.254"]],
      ["192.0.0.192", ["192.0.0.192"]],
      ["0.0.0.0", ["0.0.0.0"]],
      ["IPv6 loopback", ["::1"]],
      ["IPv4-mapped loopback", ["::ffff:127.0.0.1"]],
      ["NAT64 of loopback", ["64:ff9b::7f00:1"]],
      ["6to4 of a private address", ["2002:a00:1::1"]],
      ["Teredo", ["2001:0:4136:e378:8000:63bf:f7f7:f7f7"]],
      ["a zone ID", ["fe80::1%lo0"]],
      ["a mixed answer, public first", [PUBLIC, "10.0.0.1"]],
      ["a mixed answer, private first", ["10.0.0.1", PUBLIC]],
      ["a mixed IPv4 and IPv6 answer", [PUBLIC, "fd00::1"]],
      ["no address", []],
    ])("when the host resolves to %s", async (_case, addresses) => {
      const opened: Opened[] = [];
      const fetch = createPinnedFetch({
        resolve: answering(addresses),
        openSocket: toLocalServer(opened),
      });
      await expect(fetch("https://hooks.example.test/in")).rejects.toThrow();
      expect(opened).toEqual([]);
      expect(seen).toEqual([]);
    });

    it("when the resolver fails", async () => {
      const opened: Opened[] = [];
      const fetch = createPinnedFetch({
        resolve: async () => {
          throw new Error("ENOTFOUND");
        },
        openSocket: toLocalServer(opened),
      });
      await expect(fetch("https://hooks.example.test/in")).rejects.toThrow();
      expect(opened).toEqual([]);
    });

    it.each([
      ["IPv4 loopback", "https://127.0.0.1/in"],
      ["decimal IPv4", "https://2130706433/in"],
      ["octal IPv4", "https://0177.0.0.1/in"],
      ["hex IPv4", "https://0x7f.1/in"],
      ["short IPv4", "https://127.1/in"],
      ["the cloud metadata address", "http://169.254.169.254/latest/meta-data/"],
      ["IPv6 loopback", "https://[::1]/in"],
      ["IPv4-mapped IPv6", "https://[::ffff:127.0.0.1]/in"],
      ["NAT64 IPv6", "https://[64:ff9b::a9fe:a9fe]/in"],
    ])(
      "for a URL whose host is an address literal: %s, without resolving it",
      async (_case, url) => {
        const opened: Opened[] = [];
        const resolve = answering([PUBLIC]);
        const fetch = createPinnedFetch({ resolve, openSocket: toLocalServer(opened) });
        await expect(fetch(url)).rejects.toThrow();
        expect(resolve.calls).toEqual([]);
        expect(opened).toEqual([]);
      },
    );

    it("for localhost with the platform's own resolver", async () => {
      const opened: Opened[] = [];
      const fetch = createPinnedFetch({ openSocket: toLocalServer(opened) });
      await expect(fetch(`http://localhost:${port}/in`)).rejects.toThrow();
      expect(opened).toEqual([]);
    });

    it("for an IPv6 zone ID in the URL", async () => {
      const fetch = createPinnedFetch({
        resolve: answering([PUBLIC]),
        openSocket: toLocalServer([]),
      });
      await expect(fetch("https://[fe80::1%25lo0]/in")).rejects.toThrow();
      expect(seen).toEqual([]);
    });
  });

  it("connects to a public address literal without resolving it", async () => {
    const opened: Opened[] = [];
    const resolve = answering(["10.0.0.1"]);
    const fetch = createPinnedFetch({ resolve, openSocket: toLocalServer(opened) });
    expect((await fetch(`https://${PUBLIC}/in`)).status).toBe(204);
    expect(resolve.calls).toEqual([]);
    expect(opened).toEqual([{ hostname: PUBLIC, servername: undefined, port: "" }]);
  });

  it("cannot be moved by a rebinding resolver: each connection resolves once and goes where it checked", async () => {
    // A rebinding name answers a public address to the check, then loopback to the connection.
    const opened: Opened[] = [];
    const resolve = answering([PUBLIC], ["127.0.0.1"]);
    const fetch = createPinnedFetch({ resolve, openSocket: toLocalServer(opened) });
    respond = (_request, response) => response.writeHead(204, { connection: "close" }).end();
    expect((await fetch("https://rebind.example.test/a")).status).toBe(204);
    expect(opened.map((o) => o.hostname)).toEqual([PUBLIC]);
    // The next connection resolves again, sees loopback, and is refused.
    await expect(fetch("https://rebind.example.test/b")).rejects.toThrow();
    expect(resolve.calls).toEqual(["rebind.example.test", "rebind.example.test"]);
    expect(opened.map((o) => o.hostname)).toEqual([PUBLIC]);
    expect(seen.map((s) => s.url)).toEqual(["/a"]);
  });

  it("never follows a redirect, even when asked to, so no hop goes unchecked", async () => {
    const opened: Opened[] = [];
    const fetch = createPinnedFetch({
      resolve: async (hostname) =>
        hostname === "metadata.example.test" ? ["169.254.169.254"] : [PUBLIC],
      openSocket: toLocalServer(opened),
    });
    for (const location of [
      "https://metadata.example.test/latest",
      "http://169.254.169.254/latest",
      "https://hooks.example.test/elsewhere",
    ]) {
      respond = (_request, response) => response.writeHead(302, { location }).end();
      const response = await fetch("https://hooks.example.test/in", { redirect: "follow" });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(location);
    }
    expect(seen.map((s) => s.url)).toEqual(["/in", "/in", "/in"]);
    expect(new Set(opened.map((o) => o.hostname))).toEqual(new Set([PUBLIC]));
  });

  it("ignores the HTTP proxy environment variables and the global dispatcher", async () => {
    const proxied: string[] = [];
    const proxy = createServer((request, response) => {
      proxied.push(request.url!);
      response.writeHead(502).end();
    });
    proxy.on("connect", (request, socket) => {
      proxied.push(`CONNECT ${request.url}`);
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const variables = [
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "http_proxy",
      "https_proxy",
      "all_proxy",
    ];
    const saved = Object.fromEntries(variables.map((name) => [name, process.env[name]]));
    const savedDispatcher = getGlobalDispatcher();
    try {
      for (const name of variables) process.env[name] = proxyUrl;
      delete process.env.NO_PROXY;
      delete process.env.no_proxy;
      setGlobalDispatcher(new EnvHttpProxyAgent());
      const opened: Opened[] = [];
      const fetch = createPinnedFetch({
        resolve: answering([PUBLIC]),
        openSocket: toLocalServer(opened),
      });
      expect((await fetch("https://hooks.example.test/in")).status).toBe(204);
      expect((await fetch("http://hooks.example.test/in")).status).toBe(204);
      expect(proxied).toEqual([]);
      expect(opened.map((o) => o.hostname)).toEqual([PUBLIC, PUBLIC]);
    } finally {
      setGlobalDispatcher(savedDispatcher);
      for (const name of variables) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
      proxy.closeAllConnections();
      await new Promise((resolve) => proxy.close(resolve));
    }
  });

  it("takes only a URL, so no Request object can carry options past it", async () => {
    const fetch = createPinnedFetch({
      resolve: answering([PUBLIC]),
      openSocket: toLocalServer([]),
    });
    await expect(fetch(new Request("https://hooks.example.test/in"))).rejects.toThrow(TypeError);
    expect(seen).toEqual([]);
  });
});
