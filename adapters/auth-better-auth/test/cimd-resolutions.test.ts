// SPDX-License-Identifier: AGPL-3.0-only
import type { ClientDiscovery } from "@better-auth/oauth-provider";
import { describe, expect, it } from "vitest";
import { separateResolutions, STUCK_RESOLUTION_MS } from "../src/cimd-resolutions";

// cimd()'s resolution over generations of instances (ADR 0051): none joins
// another request's resolution, which a canceled request leaves in flight.

type Resolve = ClientDiscovery["resolve"];

/** Generations whose resolutions settle when the test says; each records the clients it resolved. */
function generations() {
  const made: string[][] = [];
  const pending = new Map<string, () => void>();
  const newResolve = (): Resolve => {
    const resolved: string[] = [];
    made.push(resolved);
    return async (_ctx, clientId) => {
      resolved.push(clientId);
      await new Promise<void>((settle) => pending.set(clientId, settle));
      return { clientId } as never;
    };
  };
  const settle = (clientId: string) => pending.get(clientId)!();
  return { made, newResolve, settle };
}

const ctx = {} as never;
const stored = (clientId: string) => ({ clientId, stored: true }) as never;
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("separateResolutions", () => {
  it("resolves different clients on one generation, so they share its cache", async () => {
    const g = generations();
    const resolve = separateResolutions(g.newResolve, () => 0);
    const a = resolve(ctx, "a", null);
    const b = resolve(ctx, "b", null);
    await turn();
    g.settle("a");
    g.settle("b");
    await Promise.all([a, b]);
    expect(g.made).toEqual([["a", "b"]]);
  });

  it("serves a stored client as stored while a resolution of it is in flight", async () => {
    const g = generations();
    const resolve = separateResolutions(g.newResolve, () => 0);
    const first = resolve(ctx, "a", stored("a"));
    await turn();
    expect(await resolve(ctx, "a", stored("a"))).toEqual(stored("a"));
    expect(g.made).toEqual([["a"]]);
    g.settle("a");
    await first;
  });

  it("resolves a client not stored on a generation of its own while one is in flight", async () => {
    const g = generations();
    const resolve = separateResolutions(g.newResolve, () => 0);
    void resolve(ctx, "a", null);
    await turn();
    const second = resolve(ctx, "a", null);
    await turn();
    expect(g.made).toEqual([["a"], ["a"]]);
    g.settle("a");
    await second;
    // The first generation stays current.
    void resolve(ctx, "b", null);
    await turn();
    expect(g.made).toEqual([["a", "b"], ["a"]]);
  });

  it("starts a new current generation once a resolution has been in flight too long", async () => {
    const g = generations();
    let now = 1_000;
    const resolve = separateResolutions(g.newResolve, () => now);
    // Canceled: never settles.
    void resolve(ctx, "a", null);
    await turn();
    now += STUCK_RESOLUTION_MS - 1;
    void resolve(ctx, "b", null);
    await turn();
    expect(g.made).toEqual([["a", "b"]]);
    now += 1;
    void resolve(ctx, "c", null);
    await turn();
    expect(g.made).toEqual([["a", "b"], ["c"]]);
    void resolve(ctx, "d", null);
    await turn();
    expect(g.made).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });
});
