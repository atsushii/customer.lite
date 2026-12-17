// SPDX-License-Identifier: AGPL-3.0-only
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import type { OpenSocket, Resolve } from "../src/index";

// A local HTTP server standing in for every receiver, and an `openSocket` that records the
// address the pinned connector checked and connects to that server instead, so no test reaches
// the internet and none needs a loopback address to be allowed.

export interface Received {
  method: string;
  host: string | undefined;
  url: string;
  body: string;
}

export interface LocalReceiver {
  port: number;
  received: Received[];
  /** The addresses `openSocket` was asked to connect to. */
  opened: string[];
  /** Whether the last response's connection closed before its body ended. */
  abandoned(): boolean;
  respond(handler: (request: IncomingMessage, response: ServerResponse) => void): void;
  openSocket: OpenSocket;
  close(): Promise<void>;
}

export async function startLocalReceiver(): Promise<LocalReceiver> {
  const received: Received[] = [];
  const opened: string[] = [];
  let abandoned = false;
  let handler = (_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(204).end();
  };
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    received.push({
      method: request.method!,
      host: request.headers.host,
      url: request.url!,
      body: Buffer.concat(chunks).toString(),
    });
    abandoned = false;
    response.on("close", () => {
      if (!response.writableFinished) abandoned = true;
    });
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    received,
    opened,
    abandoned: () => abandoned,
    respond(next) {
      handler = next;
    },
    openSocket(options, callback) {
      opened.push(options.hostname);
      const socket = connect({ host: "127.0.0.1", port });
      socket.once("connect", () => callback(null, socket));
      socket.once("error", (error) => callback(error, null));
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A resolver that answers every host with `addresses`, recording the hosts it was asked for. */
export function resolvingTo(addresses: readonly string[]): Resolve & { calls: string[] } {
  const calls: string[] = [];
  return Object.assign(
    async (hostname: string) => {
      calls.push(hostname);
      return addresses;
    },
    { calls },
  );
}

/** A response body that never ends: 1 KB chunks for as long as anyone reads. */
export function endlessBody(response: ServerResponse): void {
  response.writeHead(200, { "content-type": "application/json" });
  const timer = setInterval(() => {
    if (response.destroyed) clearInterval(timer);
    else response.write(Buffer.alloc(1_024, 0x20));
  }, 1);
  response.on("close", () => clearInterval(timer));
}
