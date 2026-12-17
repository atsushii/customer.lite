// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import componentsCss from "../src/ui/components.css?raw";
import { declarationsOf } from "./css";

describe("a link that opens in a new tab", () => {
  it("sets the new-tab mark apart from the words, and keeps it visible on a button", () => {
    // A margin, not a space, since a flex link such as Help's drops a trailing space.
    expect(declarationsOf(componentsCss, ".web-link-mark")).toMatch(/margin-left:\s*0\.25em;/);
    // The muted colour would vanish on a primary button such as Contact support.
    expect(declarationsOf(componentsCss, ".button .web-link-mark")).toMatch(/color:\s*inherit;/);
  });
});
