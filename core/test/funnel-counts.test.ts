// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { countFunnelStep, FUNNEL_STEPS, noFunnelCounts, type FunnelStep } from "../src/index";

// The sign-up funnel counts (ADR 0080): a count is a step and its time only, and counting never
// throws into its caller.

afterEach(() => vi.restoreAllMocks());

describe("countFunnelStep", () => {
  it("hands the implementation the step and the time, and nothing else", () => {
    const calls: unknown[][] = [];
    countFunnelStep(
      { count: (...args: unknown[]) => void calls.push(args) },
      "account_created",
      42,
    );
    expect(calls).toEqual([["account_created", 42]]);
  });

  it("logs a failing implementation by the step, never throwing", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      countFunnelStep(
        {
          count: () => {
            throw new Error("the dataset is gone");
          },
        },
        "checkout_started",
        42,
      ),
    ).not.toThrow();
    expect(log.mock.calls.flat().join(" ")).toContain("checkout_started");
  });

  it("logs an implementation's rejected promise by the step, never leaving it unhandled", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const asynchronous = { count: async () => Promise.reject(new Error("the dataset is gone")) };
    expect(() => countFunnelStep(asynchronous, "subscription_active", 42)).not.toThrow();
    await vi.waitFor(() =>
      expect(log.mock.calls.flat().join(" ")).toContain("subscription_active"),
    );
  });

  it("counts nothing by default", () => {
    for (const step of FUNNEL_STEPS) expect(() => noFunnelCounts.count(step, 0)).not.toThrow();
  });

  it("names the six steps in funnel order", () => {
    expect(FUNNEL_STEPS).toEqual<FunnelStep[]>([
      "sign_in_page_served",
      "sign_in_started",
      "account_created",
      "workspace_created",
      "checkout_started",
      "subscription_active",
    ]);
  });
});
