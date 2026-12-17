// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildConnector } from "undici";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPinnedFetch, createSystemResolve, type OpenSocket } from "../src/index";

// The parts of the pinned network that ship, on real sockets with no internet: the system
// resolver against a local DNS server, and undici's own TLS connector given the checked address.

const PUBLIC = "93.184.215.14";

/** A DNS server on a local UDP port: an A answer of `PUBLIC` for `name`, nothing else, or silence. */
async function startDnsServer(
  mode: "answer" | "silent",
): Promise<{ address: string; close(): void }> {
  const socket: UdpSocket = createSocket("udp4");
  socket.on("message", (query, peer) => {
    if (mode === "silent") return;
    // Header (12 bytes), then the question: labels, a zero, type and class.
    let end = 12;
    while (query[end] !== 0) end += query[end]! + 1;
    const question = query.subarray(12, end + 5);
    const type = query.readUInt16BE(end + 1);
    const header = Buffer.from(query.subarray(0, 12));
    header.writeUInt16BE(0x8180, 2); // response, recursion desired and available, no error
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(type === 1 ? 1 : 0, 6);
    header.writeUInt32BE(0, 8);
    const answer =
      type === 1
        ? Buffer.concat([
            Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4]),
            Buffer.from(PUBLIC.split(".").map(Number)),
          ])
        : Buffer.alloc(0);
    socket.send(Buffer.concat([header, question, answer]), peer.port, peer.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return {
    address: `127.0.0.1:${(socket.address() as AddressInfo).port}`,
    close: () => socket.close(),
  };
}

describe("createSystemResolve", () => {
  it("answers every address the DNS server gives", async () => {
    const dns = await startDnsServer("answer");
    try {
      const resolve = createSystemResolve({ servers: [dns.address] });
      expect(await resolve("hooks.example.test")).toEqual([PUBLIC]);
    } finally {
      dns.close();
    }
  });

  it("gives up on a DNS server that does not answer", async () => {
    const dns = await startDnsServer("silent");
    try {
      const resolve = createSystemResolve({ servers: [dns.address], timeoutMs: 100 });
      const started = performance.now();
      await expect(resolve("hooks.example.test")).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(2_000);
    } finally {
      dns.close();
    }
  });
});

describe("undici's TLS connector on the checked address", () => {
  let directory: string;
  let server: Server;
  let port: number;
  let certificate: string;
  const serverNames: (string | false | null)[] = [];

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "node-http-tls-"));
    const key = join(directory, "key.pem");
    const cert = join(directory, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "1",
        "-subj",
        "/CN=hooks.example.test",
        "-addext",
        "subjectAltName=DNS:hooks.example.test",
      ],
      { stdio: "ignore" },
    );
    certificate = readFileSync(cert, "utf8");
    server = createServer({ key: readFileSync(key), cert: certificate }, (request, response) => {
      response.writeHead(204).end();
    });
    server.on("secureConnection", (socket) => serverNames.push(socket.servername));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  });

  /** undici's connector trusting the test certificate, sent to the local server once checked. */
  function realConnector(opened: string[]): OpenSocket {
    const connector = buildConnector({ ca: certificate, allowH2: false });
    return (options, callback) => {
      opened.push(options.hostname);
      connector({ ...options, hostname: "127.0.0.1", port: String(port) }, callback);
    };
  }

  it("verifies the certificate against the URL's host, sent as the server name", async () => {
    const opened: string[] = [];
    const fetch = createPinnedFetch({
      resolve: async () => [PUBLIC],
      openSocket: realConnector(opened),
    });
    expect((await fetch("https://hooks.example.test/in")).status).toBe(204);
    expect(opened).toEqual([PUBLIC]);
    expect(serverNames.at(-1)).toBe("hooks.example.test");
  });

  it("refuses a certificate for another host", async () => {
    const fetch = createPinnedFetch({
      resolve: async () => [PUBLIC],
      openSocket: realConnector([]),
    });
    await expect(fetch("https://other.example.test/in")).rejects.toThrow();
  });
});
