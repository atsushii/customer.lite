// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import componentsCss from "../src/ui/components.css?raw";
import { declarationsOf } from "./css";

describe("a table's frame", () => {
  // A visually hidden name in a cell is placed absolutely: without a positioned frame it is placed
  // against the page, outside the frame's scroll, and widens the page on a phone.
  it("is the box its cells' hidden text is placed in, so a table scrolls inside it and not the page", () => {
    const frame = declarationsOf(componentsCss, ".table-wrap");
    expect(frame).toMatch(/overflow-x:\s*auto;/);
    expect(frame).toMatch(/position:\s*relative;/);
  });
});
