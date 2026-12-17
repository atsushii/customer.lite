// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
// Read as text: vitest.config.ts keeps these two stylesheets' content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";
import tokensCss from "../src/ui/tokens.css?raw";

// The colour rules of DESIGN.md, measured on the values in tokens.css: text reaches 7:1 on
// every surface the components put it on, and a control's boundary reaches 3:1 (WCAG 1.4.11),
// in the light and the dark scheme. A rule in components.css that sets both a text colour and
// a background is measured as written; text that inherits its colour or its background is in
// the lists below, which a new pairing of that kind joins.

type Scheme = "light" | "dark";
const SCHEMES: readonly Scheme[] = ["light", "dark"];

const declarations = new Map(
  [...tokensCss.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map(([, name, value]) => [name, value]),
);

/** The two arguments of `light-dark(a, b)`, split at the comma outside any nested function. */
function lightDarkArguments(value: string): [string, string] {
  const inner = value.slice("light-dark(".length, -1);
  let depth = 0;
  for (const [index, character] of [...inner].entries()) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (character === "," && depth === 0)
      return [inner.slice(0, index).trim(), inner.slice(index + 1).trim()];
  }
  throw new Error(`light-dark() needs two arguments: ${value}`);
}

/** A token's colour in one scheme as `#rrggbb`, following `light-dark()` and `var()`. */
function colour(token: string, scheme: Scheme): string {
  const resolve = (value: string): string => {
    if (/^#[0-9a-f]{6}$/i.test(value)) return value;
    if (value.startsWith("light-dark(")) {
      const [light, dark] = lightDarkArguments(value);
      return resolve(scheme === "light" ? light : dark);
    }
    const reference = /^var\((--[\w-]+)\)$/.exec(value);
    if (reference?.[1] !== undefined) return colour(reference[1], scheme);
    throw new Error(`${token} is not a colour the test can read: ${value}`);
  };
  const value = declarations.get(token);
  if (value === undefined) throw new Error(`tokens.css does not define ${token}`);
  return resolve(value.trim());
}

/** WCAG 2 relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG 2 contrast ratio of two `#rrggbb` colours. */
function contrast(first: string, second: string): number {
  const [lighter = 0, darker = 0] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Every pairing that falls short of `minimum`, as "light --danger on --surface: 6.57". */
function shortfalls(pairs: Record<string, readonly string[]>, minimum: number): string[] {
  return SCHEMES.flatMap((scheme) =>
    Object.entries(pairs).flatMap(([foreground, backgrounds]) =>
      backgrounds.flatMap((background) => {
        const ratio = contrast(colour(foreground, scheme), colour(background, scheme));
        return ratio >= minimum
          ? []
          : [`${scheme} ${foreground} on ${background}: ${ratio.toFixed(2)}`];
      }),
    ),
  );
}

/** The text colour and the background of each rule in components.css that sets both from tokens. */
function pairsSetTogether(): Record<string, string[]> {
  const pairs: Record<string, string[]> = {};
  for (const [, declarations] of componentsCss.matchAll(/\{([^{}]*)\}/g)) {
    const foreground = /(?:^|[;\s])color:\s*var\((--[\w-]+)\)/.exec(declarations ?? "")?.[1];
    const background = /background(?:-color)?:\s*var\((--[\w-]+)\)/.exec(declarations ?? "")?.[1];
    if (foreground !== undefined && background !== undefined)
      (pairs[foreground] ??= []).push(background);
  }
  return pairs;
}

// The content, what surrounds it (the navigation), a muted box (a note, inline code, the
// tint of author text, which takes the colour of the words around it).
const SURFACES = ["--surface", "--surface-quiet", "--surface-muted"];
// A notice, an alert and what waits for a person: boxes that hold sentences, links and hints.
const TINTS = ["--success-soft", "--danger-soft", "--waiting-soft"];

describe("the colour scheme", () => {
  it("follows the system unless a theme was chosen, which every light-dark() token follows", () => {
    const rule = (selector: string) =>
      new RegExp(`^${selector.replace(/[[\]]/g, "\\$&")} \\{[^}]*color-scheme: ([^;]+);`, "m").exec(
        tokensCss,
      )?.[1];
    expect(rule(":root")).toBe("light dark");
    expect(rule(':root[data-theme="light"]')).toBe("light");
    expect(rule(':root[data-theme="dark"]')).toBe("dark");
  });

  it("is never read from the system directly, which would ignore a chosen theme", () => {
    expect(tokensCss + componentsCss).not.toMatch(/prefers-color-scheme/);
  });
});

describe("the colour tokens", () => {
  it("reads light-dark() and var() from tokens.css", () => {
    expect(colour("--accent", "light")).toBe(colour("--brand-cobalt", "light"));
    expect(colour("--accent", "dark")).toBe(colour("--brand-periwinkle", "dark"));
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it("give text 7:1 on every surface it is put on, in both schemes", () => {
    expect(
      shortfalls(
        {
          "--text": [...SURFACES, ...TINTS, "--surface-quiet-hover", "--accent-soft"],
          "--text-muted": [...SURFACES, ...TINTS],
          // A link, and a visited one.
          "--accent": [...SURFACES, ...TINTS],
          "--accent-strong": [...SURFACES, ...TINTS, "--accent-soft"],
          // The primary button, and under the pointer.
          "--accent-text": ["--accent", "--accent-strong"],
          // On a muted box too: inline code inside a notice or an alert takes their colour.
          "--success": ["--surface", "--success-soft", "--surface-muted"],
          "--danger": ["--surface", "--danger-soft", "--surface-muted"],
          "--waiting": ["--surface", "--waiting-soft"],
        },
        7,
      ),
    ).toEqual([]);
  });

  it("give a control's boundary and the waiting mark 3:1, in both schemes", () => {
    expect(
      shortfalls(
        {
          // A quiet button is filled with `--surface`, so its boundary is measured against that
          // fill and against the surfaces a field or a button sits on.
          // The go-live panel puts a quiet button on the amber tint.
          "--border-control": [...SURFACES, "--waiting-soft"],
          "--waiting-mark": ["--surface", "--waiting-soft"],
          // The delivery chart's segments sit on the content surface, and on the column pointed at.
          "--chart-delivered": ["--surface", "--surface-muted"],
          "--chart-no-result": ["--surface", "--surface-muted"],
          "--chart-problem": ["--surface", "--surface-muted"],
          "--chart-engaged": ["--surface", "--surface-muted"],
        },
        3,
      ),
    ).toEqual([]);
  });

  it("give 7:1 to every text colour a component sets on a background of its own", () => {
    const pairs = pairsSetTogether();
    // The parser found the rules: the primary button, what waits on a person, the chosen theme.
    expect(pairs).toMatchObject({
      "--accent-text": expect.arrayContaining(["--accent"]),
      "--waiting": expect.arrayContaining(["--waiting-soft"]),
      "--accent-strong": expect.arrayContaining(["--accent-soft"]),
    });
    expect(shortfalls(pairs, 7)).toEqual([]);
  });
});
