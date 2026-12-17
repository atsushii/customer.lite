// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { allowedTracking, DEFAULT_TRACKING } from "../src/index";

// Which tracking a message may get (ADR 0046): every layer can only turn it off.

const html = "<p>Hi <a href='https://shop.example.test'>shop</a></p>";
const message = (overrides: Partial<Parameters<typeof allowedTracking>[0]> = {}) =>
  allowedTracking({
    project: DEFAULT_TRACKING,
    workflow: DEFAULT_TRACKING,
    step: { html },
    customerAttributes: {},
    stream: "marketing",
    ...overrides,
  });
const none = { opens: false, clicks: false };

describe("allowedTracking", () => {
  it("allows opens and clicks on a marketing HTML message of a project with the defaults", () => {
    expect(DEFAULT_TRACKING).toEqual({ opens: true, clicks: true });
    expect(message()).toEqual({ opens: true, clicks: true });
  });

  it("follows each of the project's settings", () => {
    expect(message({ project: { opens: false, clicks: true } })).toEqual({
      opens: false,
      clicks: true,
    });
    expect(message({ project: { opens: true, clicks: false } })).toEqual({
      opens: true,
      clicks: false,
    });
    expect(message({ project: none })).toEqual(none);
  });

  it("lets a send step turn each one off", () => {
    expect(message({ step: { html, tracking: { opens: false } } })).toEqual({
      opens: false,
      clicks: true,
    });
    expect(message({ step: { html, tracking: { clicks: false } } })).toEqual({
      opens: true,
      clicks: false,
    });
  });

  it("never lets a step turn on what its project turned off", () => {
    // The schema refuses `true`; the function does not rely on it.
    const step = { html, tracking: { opens: true, clicks: true } } as never;
    expect(message({ project: none, step })).toEqual(none);
  });

  it("lets the workflow's settings turn each one off for all its messages", () => {
    expect(message({ workflow: { opens: false, clicks: true } })).toEqual({
      opens: false,
      clicks: true,
    });
    expect(message({ workflow: { opens: true, clicks: false } })).toEqual({
      opens: true,
      clicks: false,
    });
  });

  it("turns off what either the workflow or its step turns off", () => {
    expect(
      message({
        workflow: { opens: false, clicks: true },
        step: { html, tracking: { clicks: false } },
      }),
    ).toEqual(none);
  });

  it("never lets a workflow turn on what its project turned off", () => {
    expect(message({ project: none, workflow: DEFAULT_TRACKING })).toEqual(none);
  });

  it("tracks nothing for a customer whose trackingOptOut is true", () => {
    expect(message({ customerAttributes: { trackingOptOut: true } })).toEqual(none);
  });

  it.each([
    ["false", false],
    ["null", null],
    ["absent", undefined],
  ])("tracks a customer whose trackingOptOut is %s", (_case, value) => {
    const customerAttributes: Record<string, boolean | null> =
      value === undefined ? {} : { trackingOptOut: value };
    expect(message({ customerAttributes })).toEqual(DEFAULT_TRACKING);
  });

  it.each([
    ["the string true", "true"],
    ["the string yes", "yes"],
    ["the string false", "false"],
    ["1", 1],
    ["0", 0],
    ["an empty string", ""],
  ])(
    "tracks nothing for a customer whose trackingOptOut is %s, stored before upsert refused it (#166)",
    (_case, value) => {
      expect(message({ customerAttributes: { trackingOptOut: value } })).toEqual(none);
    },
  );

  it("tracks nothing in text-only mail, which has no HTML part for a pixel or links", () => {
    expect(message({ step: {} })).toEqual(none);
  });

  it("never tracks transactional mail", () => {
    expect(message({ stream: "transactional" })).toEqual(none);
  });
});
