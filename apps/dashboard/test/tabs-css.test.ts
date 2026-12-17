// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
// Read as text, like the logo's stylesheet test.
import componentsCss from "../src/ui/components.css?raw";
import { declarationsOf, TOUCH } from "./css";

// What the workflow page's tabs and its summary figures need from the stylesheet
// (DESIGN.md, "Workflows and Workflow"), which jsdom does not lay out.

describe("the tabs' stylesheet", () => {
  it("makes its tabs 44px tall on narrow screens and on touch", () => {
    expect(declarationsOf(componentsCss, '.tabs [role="tab"]')).toMatch(/min-height:\s*2\.25rem;/);
    expect(declarationsOf(componentsCss, '.tabs [role="tab"]', TOUCH)).toMatch(
      /min-height:\s*2\.75rem;/,
    );
  });

  it("marks the selected tab in weight 600 over a rule in the accent", () => {
    expect(declarationsOf(componentsCss, '.tabs [role="tab"]')).toMatch(
      /border-bottom:\s*2px solid transparent;/,
    );
    const selected = declarationsOf(componentsCss, '.tabs [role="tab"][aria-selected="true"]');
    expect(selected).toMatch(/border-bottom-color:\s*var\(--accent\);/);
    expect(selected).toMatch(/font-weight:\s*600;/);
  });

  it("scrolls the line of tabs inside itself, never the page", () => {
    const line = declarationsOf(componentsCss, ".tabs");
    expect(line).toMatch(/overflow-x:\s*auto;/);
    expect(line).toMatch(/min-width:\s*0;/);
    expect(declarationsOf(componentsCss, '.tabs [role="tab"]')).toMatch(/white-space:\s*nowrap;/);
  });

  it("does not lay out a hidden panel", () => {
    expect(declarationsOf(componentsCss, ".tab-panel")).toMatch(/display:\s*grid;/);
    expect(declarationsOf(componentsCss, ".tab-panel[hidden]")).toMatch(/display:\s*none;/);
  });
});

describe("the summary's figure links' stylesheet", () => {
  // As a figure linked to its messages among the Delivery figures (messages.test.tsx).
  it("lets a finger press a figure over 44px, without making its line taller", () => {
    const figure = declarationsOf(componentsCss, ".summary-figures .figure-link", TOUCH);
    expect(figure).toMatch(/position:\s*relative;/);
    expect(figure).not.toMatch(/display:|min-height:/);
    const area = declarationsOf(componentsCss, ".summary-figures .figure-link::after", TOUCH);
    expect(area).toMatch(/height:\s*2\.75rem;/);
    expect(area).toMatch(/position:\s*absolute;/);
  });
});
