// SPDX-License-Identifier: AGPL-3.0-only
import { ManualClock } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { createInProcessEngagementDedupe } from "../src/engagement-dedupe";

// The tracker's dedupe on Node (ADR 0079, decision 19): an in-process map with expiry, best effort
// per process, the store the authority (ADR 0046).

describe("the in-process engagement dedupe", () => {
  it("claims a key once within its window, and again once the window has passed", async () => {
    const clock = new ManualClock(0);
    const dedupe = createInProcessEngagementDedupe(clock);
    expect(await dedupe.claim("click:msg:0", 10)).toBe(true);
    expect(await dedupe.claim("click:msg:0", 10)).toBe(false);
    expect(await dedupe.claim("click:msg:1", 10)).toBe(true);
    clock.advance(9_999);
    expect(await dedupe.claim("click:msg:0", 10)).toBe(false);
    clock.advance(1);
    expect(await dedupe.claim("click:msg:0", 10)).toBe(true);
    expect(await dedupe.claim("click:msg:0", 10)).toBe(false);
  });

  it("holds at most its limit of keys, dropping the oldest first", async () => {
    const clock = new ManualClock(0);
    const dedupe = createInProcessEngagementDedupe(clock, 2);
    expect(await dedupe.claim("a", 60)).toBe(true);
    expect(await dedupe.claim("b", 60)).toBe(true);
    expect(await dedupe.claim("c", 60)).toBe(true);
    // `a` made room for `c`: a repeat of it passes, as a repeat at another process would.
    expect(await dedupe.claim("c", 60)).toBe(false);
    expect(await dedupe.claim("a", 60)).toBe(true);
  });

  it("forgets the keys whose windows have passed", async () => {
    const clock = new ManualClock(0);
    const dedupe = createInProcessEngagementDedupe(clock, 2);
    await dedupe.claim("a", 1);
    await dedupe.claim("b", 1);
    clock.advance(1_000);
    // Both expired: `c` and `d` fit without dropping a key still in its window.
    expect(await dedupe.claim("c", 60)).toBe(true);
    expect(await dedupe.claim("d", 60)).toBe(true);
    expect(await dedupe.claim("c", 60)).toBe(false);
    expect(await dedupe.claim("d", 60)).toBe(false);
  });
});
