// SPDX-License-Identifier: AGPL-3.0-only
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";

// Rendering and tracking one message must fit a Workers isolate, whose 128 MB also hold the rest
// of the store's work (ADR 0072): each case runs in a worker with that heap, half of it taken. The reviewer's inputs: 150 and 200 tags, in one href, in an href with an origin, and as a
// link's text.
const TAG = "{{customer.x}}";
const LIMIT = 10_000;
/** Live memory beside the message's. */
const BALLAST_MB = 64;

// Node 26 removed the flag, and core does not load with type stripping alone; CI runs Node 24.
const TRANSFORMS_TYPES = process.allowedNodeEnvironmentFlags.has("--experimental-transform-types");

describe.skipIf(!TRANSFORMS_TYPES)("in a Workers isolate's 128 MB heap", () => {
  const run = (html: string, x: string) =>
    new Promise<unknown>((done, fail) => {
      const worker = new Worker(resolve(import.meta.dirname, "render-in-heap.mjs"), {
        workerData: { html, x, ballastMb: BALLAST_MB },
        // Core has a parameter property, which stripping types alone does not read.
        execArgv: ["--experimental-transform-types", "--no-warnings"],
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
      });
      worker.once("message", done);
      worker.once("error", fail);
    });
  const quotes = '"'.repeat(LIMIT);

  it.each([
    ["200 tags in an https href", `<a href="https://e.example/?${TAG.repeat(200)}">A</a>`, quotes],
    ["200 tags in an href after a path", `<a href="/${TAG.repeat(200)}">A</a>`, quotes],
    ["200 tags as link text", `<a href="https://e.example/">${TAG.repeat(200)}</a>`, quotes],
    ["200 tags in text", `<p>${TAG.repeat(200)}</p>`, quotes],
    ["200 https hrefs", `<a href="https://e.example/?${TAG}">A</a>`.repeat(200), quotes],
    [
      "200 tags in one spaced href",
      `<a href="https://e.example/?${TAG.repeat(200)}">A</a>`,
      "\u4e00 ".repeat(LIMIT / 2),
    ],
    [
      "200 tags in one href of lone surrogates",
      `<a href="https://e.example/?${TAG.repeat(200)}">A</a>`,
      "\ud800 ".repeat(LIMIT / 2),
    ],
    [
      "200 tags in one text of controls",
      `<p>${TAG.repeat(200)}</p>`,
      "\u4e00\u0001".repeat(LIMIT / 2),
    ],
    ["200 spaced hrefs", `<a href="/?${TAG}&">A</a>`.repeat(200), " ".repeat(LIMIT)],
  ])("%s end as too large, without exhausting it", async (_, html, x) => {
    expect(await run(html, x)).toBe("oversized");
  });

  // No scheme ends in the part of these URLs that is judged, so their tags output nothing.
  it.each([
    ["150 tags in an href", `<a href="${TAG.repeat(150)}">A</a>`, quotes],
    ["200 tags in an href", `<a href="${TAG.repeat(200)}">A</a>`, quotes],
    ["200 hrefs", `<a href="${TAG}">A</a>`.repeat(200), quotes],
    [
      "200 tags of line breaks in an href",
      `<a href="${TAG.repeat(200)}">A</a>`,
      "\n".repeat(LIMIT),
    ],
    // Just under the bound.
    ["an https href", `<a href="https://e.example/?${TAG.repeat(8)}">A</a>`, quotes],
    ["a link's text", `<a href="https://e.example/">${TAG.repeat(8)}</a>`, quotes],
    ["49 https hrefs", `<a href="https://e.example/${TAG}">A</a>`.repeat(49), "v".repeat(LIMIT)],
    ["9 values of &", `<a href="https://e.example/">${TAG.repeat(9)}</a>`, "&".repeat(LIMIT)],
  ])("%s are rendered and tracked, without exhausting it", async (_, html, x) => {
    expect(await run(html, x)).toBe("tracked");
  });
});
