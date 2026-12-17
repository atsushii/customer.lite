// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { blockedProjectsFromConfig } from "../src/index";

// TRACKER_BLOCKED_PROJECTS (ADR 0055): the projects whose sent links the tracker
// stops answering. An entry that cannot be read blocks nothing and is reported;
// the others stay blocked, so a typo never unblocks a project closed for abuse.

function read(value: string | undefined) {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const blocked = blockedProjectsFromConfig(value);
  const lines = logged.mock.calls.map((args) => args.join(" "));
  logged.mockRestore();
  return { blocked: [...blocked], lines };
}

describe("blockedProjectsFromConfig", () => {
  it("blocks nothing when unset or empty", () => {
    for (const value of [undefined, "", " "])
      expect(read(value)).toEqual({ blocked: [], lines: [] });
  });

  it("reads comma-separated project IDs, with spaces around them", () => {
    expect(read("prj_a, prj_b ,prj_c")).toEqual({
      blocked: ["prj_a", "prj_b", "prj_c"],
      lines: [],
    });
  });

  it.each([
    ["an ID with a space inside", "prj_a, prj b, prj_c", 2, ["prj_a", "prj_c"]],
    ["an empty entry", "prj_a,,prj_c", 2, ["prj_a", "prj_c"]],
    ["a separator it does not know", "prj_a;prj_b", 1, []],
    ["an ID with a character no generated ID has", "prj_a/../b,prj_c", 1, ["prj_c"]],
  ])(
    "keeps blocking the readable entries, and reports %s by position, never by value",
    (_case, value, entry, blocked) => {
      const result = read(value);
      expect(result.blocked).toEqual(blocked);
      expect(result.lines).toEqual([
        `TRACKER_BLOCKED_PROJECTS entry ${entry} is not a project ID; it blocks nothing`,
      ]);
      for (const line of result.lines) expect(line).not.toContain("prj");
    },
  );
});
