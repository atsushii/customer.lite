// SPDX-License-Identifier: AGPL-3.0-only
import { ManualClock } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { cacheOnceInitialized } from "../src/cache-once-initialized";

// Sign-in's per-environment cache (ADR 0051): built once, shared only once
// initialized, and built anew a cooldown after its initialization failed.

interface Built {
  n: number;
  initialized: Promise<void>;
}

function builder() {
  const outcomes: Array<"fail" | "ok" | "pending"> = [];
  let built = 0;
  const build = () => {
    built += 1;
    const outcome = outcomes.shift() ?? "ok";
    const initialized =
      outcome === "fail"
        ? Promise.reject(new Error("init"))
        : outcome === "pending"
          ? new Promise<void>(() => {})
          : Promise.resolve();
    return { n: built, initialized };
  };
  return { outcomes, build, built: () => built };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("cacheOnceInitialized", () => {
  it("builds once per key while initialization succeeds", async () => {
    const clock = new ManualClock(1_000);
    const cache = cacheOnceInitialized<object, Built>(30_000);
    const b = builder();
    const key = {};
    expect(cache(key, clock, b.build).n).toBe(1);
    await settle();
    clock.advance(60_000);
    expect(cache(key, clock, b.build).n).toBe(1);
    expect(cache({}, clock, b.build).n).toBe(2);
  });

  it("keeps a failed build through the cooldown, then the next request builds anew and succeeds", async () => {
    const clock = new ManualClock(1_000);
    const cache = cacheOnceInitialized<object, Built>(30_000);
    const b = builder();
    b.outcomes.push("fail", "fail");
    const key = {};
    expect(cache(key, clock, b.build).n).toBe(1);
    await settle();
    // A persistent failure does not rebuild on every request.
    clock.advance(29_999);
    expect(cache(key, clock, b.build).n).toBe(1);
    clock.advance(1);
    expect(cache(key, clock, b.build).n).toBe(2);
    await settle();
    // The second failure starts its own cooldown.
    clock.advance(29_999);
    expect(cache(key, clock, b.build).n).toBe(2);
    clock.advance(1);
    const third = cache(key, clock, b.build);
    expect(third.n).toBe(3);
    await expect(third.initialized).resolves.toBeUndefined();
    await settle();
    clock.advance(60_000);
    expect(cache(key, clock, b.build).n).toBe(3);
    expect(b.built()).toBe(3);
  });

  it("does not share a build that is still initializing; the first to initialize is kept", async () => {
    const clock = new ManualClock(1_000);
    const cache = cacheOnceInitialized<object, Built>(30_000);
    const b = builder();
    // The first build's request was canceled: its initialization never settles.
    b.outcomes.push("pending");
    const key = {};
    expect(cache(key, clock, b.build).n).toBe(1);
    await settle();
    expect(cache(key, clock, b.build).n).toBe(2);
    await settle();
    expect(cache(key, clock, b.build).n).toBe(2);
    expect(b.built()).toBe(2);
  });

  it("keeps an initialized build when a concurrent one fails", async () => {
    const clock = new ManualClock(1_000);
    const cache = cacheOnceInitialized<object, Built>(30_000);
    const b = builder();
    let failSecond!: (error: Error) => void;
    const key = {};
    const first = cache(key, clock, b.build);
    const second = cache(key, clock, () => ({
      n: 99,
      initialized: new Promise<void>((_, reject) => (failSecond = reject)),
    }));
    expect([first.n, second.n]).toEqual([1, 99]);
    await settle();
    failSecond(new Error("init"));
    await settle();
    expect(cache(key, clock, b.build).n).toBe(1);
    expect(b.built()).toBe(1);
  });

  it("answers with the failed build while the build after its cooldown initializes", async () => {
    const clock = new ManualClock(1_000);
    const cache = cacheOnceInitialized<object, Built>(30_000);
    const b = builder();
    b.outcomes.push("fail", "pending");
    const key = {};
    expect(cache(key, clock, b.build).n).toBe(1);
    await settle();
    clock.advance(30_000);
    expect(cache(key, clock, b.build).n).toBe(2);
    await settle();
    // Build 2 is still initializing: the failed one answers for another cooldown.
    clock.advance(29_999);
    expect(cache(key, clock, b.build).n).toBe(1);
    clock.advance(1);
    expect(cache(key, clock, b.build).n).toBe(3);
    await settle();
    expect(cache(key, clock, b.build).n).toBe(3);
    expect(b.built()).toBe(3);
  });

  it("keeps no build that threw; the next lookup builds anew", () => {
    const clock = new ManualClock(1_000);
    const cache = cacheOnceInitialized<object, Built>(30_000);
    const b = builder();
    const key = {};
    expect(() =>
      cache(key, clock, () => {
        throw new Error("setting");
      }),
    ).toThrow("setting");
    expect(cache(key, clock, b.build).n).toBe(1);
  });
});
