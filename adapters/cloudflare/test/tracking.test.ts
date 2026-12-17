// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createCacheEngagementDedupe } from "../src/tracking";

// The tracker's edge deduplication on workerd's Cache API (ADR 0046).

describe("the tracker's edge dedupe", () => {
  it("passes a key the first time and drops it again within its window", async () => {
    const dedupe = createCacheEngagementDedupe(await caches.open("dedupe-test"));
    const key = `prj_1/msg_${crypto.randomUUID()}/click/0/direct`;
    expect(await dedupe.claim(key, 60)).toBe(true);
    expect(await dedupe.claim(key, 60)).toBe(false);
    expect(await dedupe.claim(`${key}x`, 60)).toBe(true);
  });
});
