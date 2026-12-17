// SPDX-License-Identifier: AGPL-3.0-only
import {
  CONTRACT_OWN_HOSTS,
  describeOutboundHttp,
  type NetworkAnswer,
  type SeenRequest,
} from "@customer-lite/testing-contracts";
import { createNodeOutboundHttp } from "../src/index";

// The Node adapter over a stand-in for its network that behaves as fetch does: it follows a
// redirect unless asked not to, honours the abort signal, and streams a long body. The pinned
// network itself is tested on real sockets in pinned-fetch.test.ts and outbound-http.test.ts.

describeOutboundHttp("Node", (answer: (request: SeenRequest) => NetworkAnswer) => {
  const seen: SeenRequest[] = [];
  const body = { cancelled: false, chunksRead: 0 };
  const network = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const seenRequest: SeenRequest = {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
      redirect: init?.redirect,
    };
    seen.push(seenRequest);
    const answered = answer(seenRequest);
    if ("hang" in answered) {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
      });
    }
    if ("fail" in answered) throw new TypeError(answered.fail);
    const { status, location } = answered;
    if (location !== undefined && init?.redirect !== "manual") {
      return network(location, { ...init, method: "GET", body: null });
    }
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        body.chunksRead += 1;
        if (body.chunksRead > 1_000) controller.close();
        else controller.enqueue(new Uint8Array(1_024));
      },
      cancel() {
        body.cancelled = true;
      },
    });
    const isNullBody = status === 204 || (status >= 300 && status < 400);
    return new Response(isNullBody ? null : stream, {
      status,
      headers: location === undefined ? {} : { location },
    });
  };
  return {
    http: createNodeOutboundHttp({ ownHosts: CONTRACT_OWN_HOSTS, fetch: network, timeoutMs: 50 }),
    seen,
    body: () => body,
  };
});
