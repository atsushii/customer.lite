// SPDX-License-Identifier: AGPL-3.0-only
import { serve, type ServerType } from "@hono/node-server";
import { HEALTH_PATH } from "@customer-lite/composition";

// What `api` and `tracker` share as HTTP services (ADR 0079, decision 17): `@hono/node-server` on
// their own ports, each request with its socket's address, and `/healthz` before any routing.

/** Serves a request from a client whose socket has `socketAddress`. */
export type ServiceFetch = (
  request: Request,
  socketAddress: string | undefined,
) => Promise<Response>;

/**
 * `/healthz`'s answer to `request`, or null for any other request: a fixed body, with no error,
 * version, or detail, from whether the database answers.
 */
export async function healthAnswer(
  request: Request,
  healthy: () => Promise<boolean>,
): Promise<Response | null> {
  const { method } = request;
  if (new URL(request.url).pathname !== HEALTH_PATH || (method !== "GET" && method !== "HEAD")) {
    return null;
  }
  const ok = await healthy();
  return new Response(method === "HEAD" ? null : ok ? "ok\n" : "unavailable\n", {
    status: ok ? 200 : 503,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Serves `fetch` over HTTP on `port`, each request with its socket's address. */
export function listen(
  fetch: ServiceFetch,
  port: number,
): Promise<{ port: number; close(): Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server: ServerType = serve(
      {
        fetch: (request: Request, env: { incoming: { socket: { remoteAddress?: string } } }) =>
          fetch(request, env.incoming.socket.remoteAddress),
        port,
      },
      (info) =>
        resolve({
          port: info.port,
          close: () => new Promise<void>((done) => server.close(() => done())),
        }),
    );
    server.once("error", reject);
  });
}
