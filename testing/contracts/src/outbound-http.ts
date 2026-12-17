// SPDX-License-Identifier: AGPL-3.0-only
import type { OutboundHttp } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The OutboundHttp contract (ADR 0009, ADR 0059): one POST per call to a URL the endpoint rule
// takes, checked before every attempt; a redirect answered with its own status, never followed;
// a timeout; the response body cancelled, never read; and every error reduced to its class.

/** The hosts the adapter under contract is built with as the installation's own. */
export const CONTRACT_OWN_HOSTS = ["app.example.test", "api.example.test"] as const;

/** One request as the network beneath the adapter saw it. */
export interface SeenRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  /** The redirect mode the adapter asked for. */
  redirect: string | undefined;
}

/**
 * How the stand-in network answers a request: a status (with a `location` for a redirect, which
 * it follows unless told not to, as a platform's fetch does, and a body it counts reads of), no
 * answer at all until the adapter gives up, or a thrown network error whose text holds a URL and
 * an address.
 */
export type NetworkAnswer =
  | { status: number; location?: string }
  | { hang: true }
  | { fail: "network error to https://hooks.example.test/in for ada@example.test" };

/** The adapter over a stand-in network, and what the network saw. */
export interface OutboundHttpUnderTest {
  http: OutboundHttp;
  seen: SeenRequest[];
  /** Whether the body of the last answer was cancelled, and how many chunks of it were read. */
  body(): { cancelled: boolean; chunksRead: number };
}

/**
 * Builds the adapter with `CONTRACT_OWN_HOSTS` as its own hosts and a timeout of at most a
 * second, over a stand-in for the platform's network that answers each request with `answer`
 * and streams a long body.
 */
export type OutboundHttpHarness = (
  answer: (request: SeenRequest) => NetworkAnswer,
) => OutboundHttpUnderTest;

const request = {
  url: "https://hooks.example.test/in?team=1",
  headers: { "content-type": "application/json", "webhook-id": "whr_1" },
  body: '{"events":[]}',
};

export function describeOutboundHttp(runtime: string, harness: OutboundHttpHarness): void {
  describe(`OutboundHttp contract on ${runtime}`, () => {
    it("posts the body and headers once to the URL, and answers the receiver's status", async () => {
      const t = harness(() => ({ status: 204 }));
      expect(await t.http.post(request)).toEqual({ status: 204, errorClass: null });
      expect(t.seen).toHaveLength(1);
      expect(t.seen[0]).toMatchObject({
        url: request.url,
        method: "POST",
        body: request.body,
        headers: request.headers,
      });
    });

    it("answers any status as it came, 4xx and 5xx included", async () => {
      for (const status of [400, 404, 413, 429, 500, 503]) {
        expect(await harness(() => ({ status })).http.post(request)).toEqual({
          status,
          errorClass: null,
        });
      }
    });

    it("never follows a redirect: it answers the 3xx", async () => {
      for (const status of [301, 302, 307, 308]) {
        const t = harness((seen) =>
          seen.url.startsWith("https://elsewhere.example.test")
            ? { status: 200 }
            : { status, location: "https://elsewhere.example.test/in" },
        );
        expect(await t.http.post(request)).toEqual({ status, errorClass: null });
        expect(t.seen.map((s) => s.url)).toEqual([request.url]);
        expect(t.seen[0]!.redirect).toBe("manual");
      }
    });

    it("refuses, sending nothing, every URL the endpoint rule refuses", async () => {
      const t = harness(() => ({ status: 200 }));
      for (const url of [
        "http://hooks.example.test/in",
        "https://hooks.example.test:8443/in",
        "https://user:pass@hooks.example.test/in",
        "https://localhost/in",
        "https://hooks.localhost./in",
        "https://127.0.0.1/in",
        "https://[::1]/in",
        "https://app.example.test/in",
        "https://API.example.test./in",
        "not a url",
      ]) {
        expect({ url, ...(await t.http.post({ ...request, url })) }).toEqual({
          url,
          status: null,
          errorClass: "url_refused",
        });
      }
      expect(t.seen).toEqual([]);
    });

    it("gives up on a receiver that does not answer: timeout", async () => {
      const t = harness(() => ({ hang: true }));
      expect(await t.http.post(request)).toEqual({ status: null, errorClass: "timeout" });
    });

    it("reduces a network failure to its class, never its text", async () => {
      const t = harness(() => ({
        fail: "network error to https://hooks.example.test/in for ada@example.test",
      }));
      expect(await t.http.post(request)).toEqual({ status: null, errorClass: "network" });
    });

    it("cancels the response body instead of reading it", async () => {
      const t = harness(() => ({ status: 200 }));
      expect(await t.http.post(request)).toEqual({ status: 200, errorClass: null });
      expect(t.body().cancelled).toBe(true);
      expect(t.body().chunksRead).toBeLessThan(4);
    });
  });
}
