// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createFetchOutboundHttp } from "../src/index";

// What only the Workers target does: Cloudflare's 530 is a network failure (ADR 0059, amendment
// of 2026-11-25).

const request = {
  url: "https://hooks.example.test/in",
  headers: { "content-type": "application/json" },
  body: '{"events":[]}',
};

function answering(status: number, body = "error code: 1016") {
  const cancelled = { value: false };
  const http = createFetchOutboundHttp({
    ownHosts: [],
    fetch: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(body));
          },
          cancel() {
            cancelled.value = true;
          },
        }),
        { status },
      ),
  });
  return { http, cancelled };
}

describe("fetch OutboundHttp on Workers", () => {
  it("reads Cloudflare's 530, a host it could not resolve, as a network failure", async () => {
    const { http, cancelled } = answering(530);
    expect(await http.post(request)).toEqual({ status: null, errorClass: "network" });
    expect(cancelled.value).toBe(true);
  });

  it.each([500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 529, 599])(
    "answers %i as the receiver's status, as every other 5xx, Cloudflare's 52x included",
    async (status) => {
      expect(await answering(status, "").http.post(request)).toEqual({ status, errorClass: null });
    },
  );
});
