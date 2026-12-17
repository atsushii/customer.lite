// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
// Read as text, like the stylesheets below.
import favicon from "../public/favicon.svg?raw";
import componentsCss from "../src/ui/components.css?raw";
import tokensCss from "../src/ui/tokens.css?raw";

// The logo (DESIGN.md, "Logo"): three nodes on a rising diagonal, a ring, a diamond and a
// disc. public/favicon.svg is the one drawing: the browser shows it in the tab, and the
// stylesheet cuts the mark out of it, because the CSP allows no inline SVG.

const attribute = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const token = (name: string) => new RegExp(`--${name}: ([^;]+);`).exec(tokensCss)![1]!;
/** The declarations of the first rule that starts with `selector`. */
const rule = (css: string, selector: string) => css.slice(css.indexOf(selector)).split("}")[0]!;

describe("the logo", () => {
  it("is a ring, a diamond and a disc on a 32 grid", () => {
    expect(favicon).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 32 32">/);
    // Every element but the svg and its style: a container or a joining line would show here.
    const shapes = [...favicon.matchAll(/<(?!svg\b|style\b)\w+\b[^>]*>/g)].map(([tag]) =>
      [
        /^<(\w+)/.exec(tag)![1],
        ...["cx", "cy", "r", "d", "stroke-width"].map((name) => attribute(tag, name) ?? "-"),
        attribute(tag, "fill") === "none" ? "hollow" : "filled",
      ].join(" "),
    );
    expect(shapes).toEqual([
      "circle 6 26 4.5 - 3 hollow", // the ring: a draft
      "path - - - M16 9l7 7-7 7-7-7z - filled", // the diamond: awaiting approval
      "circle 26 6 6 - - filled", // the disc: live
    ]);
  });

  it("is cobalt in the tab, and periwinkle in a dark colour scheme", () => {
    // Cobalt is on the shapes themselves, so the mark is drawn even where a style is refused.
    const [shapes, dark] = favicon.split("@media (prefers-color-scheme: dark)");
    expect(dark, "a dark colour scheme rule").toBeDefined();
    expect(new Set(shapes!.match(/#[0-9a-f]{6}/g))).toEqual(new Set([token("brand-cobalt")]));
    expect(new Set(dark!.match(/#[0-9a-f]{6}/g))).toEqual(new Set([token("brand-periwinkle")]));
  });

  it("requests nothing", () => {
    const svg = favicon.replace('xmlns="http://www.w3.org/2000/svg"', "");
    expect(svg).not.toMatch(/https?:|\/\/|href=|src=|url\(|@import|<script|<image|<use/);
  });

  it("is cut out of the favicon by the stylesheet and painted in the accent", () => {
    const mark = rule(componentsCss, ".brand-mark {");
    expect(mark).toContain('mask: url("/favicon.svg") center / contain no-repeat;');
    expect(mark).toContain("background: var(--accent);");
    expect(mark).toMatch(/width: var\(--brand-mark-size\);\s+height: var\(--brand-mark-size\);/);
  });

  it("makes the link home as tall as the Menu button on a narrow screen", () => {
    const narrow = componentsCss.slice(
      componentsCss.indexOf("@media (max-width: 48rem) {\n  .shell {"),
    );
    expect(rule(narrow, "a.brand {")).toContain("min-height: 2.75rem;");
  });

  it("sits beside the name in the lockup's proportions, the name in the text's colour", () => {
    expect({
      size: token("brand-mark-size"),
      gap: token("brand-lockup-gap"),
      weight: token("brand-name-weight"),
      tracking: token("brand-name-tracking"),
    }).toEqual({ size: "1.25em", gap: "0.28em", weight: "600", tracking: "-0.012em" });
    const name = rule(componentsCss, ".brand {");
    for (const declaration of [
      "gap: var(--brand-lockup-gap);",
      "font-weight: var(--brand-name-weight);",
      "letter-spacing: var(--brand-name-tracking);",
      "color: var(--text);",
      "font-size: var(--text-lg);",
    ])
      expect(name).toContain(declaration);
    // Beside the name the mark is at least 20px, where its diamond still reads at 1x.
    expect(
      parseFloat(token("brand-mark-size")) * parseFloat(token("text-lg")) * 16,
    ).toBeGreaterThanOrEqual(20);
    // No other rule sets the lockup's type size.
    expect([...componentsCss.matchAll(/\.brand\s*\{[^}]*font-size/g)]).toHaveLength(1);
  });

  it("keeps the mark when colours are forced, in the text's system colour", () => {
    // Forced colours repaint a background, which is all a masked mark is.
    const forced = componentsCss.split("@media (forced-colors: active)")[1];
    expect(forced, "a forced-colors rule").toBeDefined();
    const mark = rule(forced!, ".brand-mark {");
    expect(mark).toContain("forced-color-adjust: none;");
    expect(mark).toContain("background: CanvasText;");
    // As a link, the name takes the link's system colour, and the mark with it.
    expect(rule(forced!, "a.brand .brand-mark {")).toContain("background: LinkText;");
    expect(rule(forced!, "a.brand:visited .brand-mark {")).toContain("background: VisitedText;");
  });
});
