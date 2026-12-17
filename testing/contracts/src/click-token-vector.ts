// SPDX-License-Identifier: AGPL-3.0-only
import {
  linkTracking,
  rewriteTrackedLinks,
  signClickToken,
  signOpenToken,
  trackingKeyRing,
  verifyClickToken,
  verifyOpenToken,
  type ClickTokenClaims,
  type OpenTokenClaims,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// A frozen click token (#144, ADR 0020): one literal token signed once, with its
// claims. Every target's runtime must verify it to exactly these claims, and sign
// these claims to exactly this token. A runtime whose URL parser, JSON, base64url,
// or HMAC writes anything differently fails here, in CI, instead of turning sent
// links into 404s after a deploy. Never re-generate it: a change here means links
// already in inboxes stop working.

// An obviously fake key, for this vector only: never a real secret.
const VECTOR_KEY = { kid: "vector", secret: "test-only-frozen-vector-key-000000000000" };

const VECTOR_CLAIMS: ClickTokenClaims = {
  projectId: "prj_0123456789abcdef0123456789abcdef",
  messageId: "msg_0123456789abcdef0123456789abcdef",
  linkIndex: 7,
  // Percent-encoded UTF-8, a query, and a fragment, in the form the URL parser writes.
  url: "https://shop.example.test/caf%C3%A9/pricing?plan=pro&q=a%20b#top",
};

const VECTOR_TOKEN =
  "eyJraWQiOiJ2ZWN0b3IiLCJ0IjoiYyIsInByb2plY3RfaWQiOiJwcmpfMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYiLCJtZXNzYWdlX2lkIjoibXNnXzAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIiwibGlua19pbmRleCI6NywidXJsIjoiaHR0cHM6Ly9zaG9wLmV4YW1wbGUudGVzdC9jYWYlQzMlQTkvcHJpY2luZz9wbGFuPXBybyZxPWElMjBiI3RvcCJ9.RoaRnHqJm5pxZYJq9Wxv04XaYTW72wdMk42LCfU81S0";

// A frozen open token (ADR 0046), for the same reason: pixels already in inboxes.
const OPEN_VECTOR_CLAIMS: OpenTokenClaims = {
  projectId: VECTOR_CLAIMS.projectId,
  messageId: VECTOR_CLAIMS.messageId,
};

const OPEN_VECTOR_TOKEN =
  "eyJraWQiOiJ2ZWN0b3IiLCJ0IjoibyIsInByb2plY3RfaWQiOiJwcmpfMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYiLCJtZXNzYWdlX2lkIjoibXNnXzAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIn0.JQftsyQzlwg6-gGILRJflWAaTVEPVSm92VI6C6X44do";

/** Runs the frozen vectors on the runtime of the calling test suite. */
export function describeFrozenClickToken(runtime: string): void {
  describe(`the frozen click token on ${runtime} (#144)`, () => {
    const keys = trackingKeyRing([VECTOR_KEY]);

    it("verifies to exactly its claims", () => {
      expect(verifyClickToken(keys, VECTOR_TOKEN)).toEqual(VECTOR_CLAIMS);
    });

    it("signs its claims to exactly the frozen token", () => {
      expect(signClickToken(keys, VECTOR_CLAIMS)).toBe(VECTOR_TOKEN);
    });

    // The step a runtime's URL serializer could change: an href as an author writes it, to the
    // URL its token holds.
    it.each([
      [
        "an upper-case host and a non-ASCII path",
        "https://SHOP.Example.test/café/pricing?plan=pro#top",
        "https://shop.example.test/caf%C3%A9/pricing?plan=pro#top",
      ],
      ["an internationalized host", "https://例え.jp/a", "https://xn--r8jz45g.jp/a"],
      [
        "a default port and a dot segment",
        "https://shop.example.test:443/a/../b",
        "https://shop.example.test/b",
      ],
    ])("reads %s into exactly the frozen URL", (_case, href, url) => {
      const tracking = linkTracking({
        keys,
        trackingOrigin: "https://track.example.test",
        appOrigin: "https://app.example.test",
        otherServedOrigins: [],
      });
      const { links } = rewriteTrackedLinks(
        { text: "", html: `<a href="${href}">Shop</a>` },
        tracking,
        { projectId: VECTOR_CLAIMS.projectId, messageId: VECTOR_CLAIMS.messageId },
      );
      expect(links).toEqual([{ index: 0, url }]);
    });

    it("verifies the frozen open token to exactly its claims, and signs them to exactly it", () => {
      expect(verifyOpenToken(keys, OPEN_VECTOR_TOKEN)).toEqual(OPEN_VECTOR_CLAIMS);
      expect(signOpenToken(keys, OPEN_VECTOR_CLAIMS)).toBe(OPEN_VECTOR_TOKEN);
      // Each route takes only its own type of token.
      expect(verifyClickToken(keys, OPEN_VECTOR_TOKEN)).toBeNull();
      expect(verifyOpenToken(keys, VECTOR_TOKEN)).toBeNull();
    });
  });
}
