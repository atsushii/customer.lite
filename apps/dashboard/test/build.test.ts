// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { build, type Rollup } from "vite";

// Builds the dashboard as it is deployed (in memory) and checks what the Worker
// will serve: the CSP in apps/workers allows only same-origin scripts and
// styles, so the page must load everything from files, nothing inline or remote.

const root = new URL("..", import.meta.url).pathname;

async function buildOutput(): Promise<Rollup.OutputBundle[string][]> {
  const result = await build({ root, logLevel: "silent", build: { write: false } });
  const outputs = Array.isArray(result) ? result : [result];
  return outputs.flatMap((output) => ("output" in output ? output.output : []));
}

describe("dashboard build", () => {
  it("emits index.html that loads its script and style from same-origin files only", async () => {
    const files = await buildOutput();
    const page = files.find((file) => file.fileName === "index.html");
    expect(page?.type).toBe("asset");
    const html = String((page as Rollup.OutputAsset).source);

    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.map(([, attributes]) => /\bsrc="([^"]+)"/.exec(attributes ?? "")?.[1])).toEqual([
      "/theme.js",
      expect.stringMatching(/^\/assets\/[^"]+\.js$/),
    ]);
    for (const [, , body] of scripts) {
      expect(body?.trim()).toBe("");
    }

    // The chosen theme is applied before the first paint (DESIGN.md, "Theme"): a classic
    // script in the head, before the stylesheet.
    const head = html.slice(0, html.indexOf("</head>"));
    const bootScript = head.match(/<script\b([^>]*)\bsrc="\/theme\.js"([^>]*)>/);
    expect(bootScript).not.toBeNull();
    expect(`${bootScript?.[1]} ${bootScript?.[2]}`).not.toMatch(/\b(type|async|defer)\b/);
    expect(head.indexOf("/theme.js")).toBeLessThan(head.indexOf('rel="stylesheet"'));
    // The server writes the page's settings before the first `</head>` (composition's
    // `serveDashboard`): nothing in the head may hold one but its own end tag.
    expect(html.slice(html.indexOf("<head>"), html.indexOf("</head>"))).not.toMatch(/<!--/);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/\son[a-z]+="/);
    expect(html).toMatch(/<link rel="stylesheet"[^>]*href="\/assets\/[^"]+\.css"/);
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
  }, 60_000);

  it("emits CSS that loads its fonts and the logo from same-origin files, not inline or remote", async () => {
    const files = await buildOutput();
    const styles = files.filter((file) => file.fileName.endsWith(".css"));
    expect(styles.length).toBeGreaterThan(0);
    const css = styles.map((file) => String((file as Rollup.OutputAsset).source)).join("\n");

    // The CSP has `font-src 'self'`: a data: URL or another origin would not load.
    expect(css).toMatch(/url\(\/assets\/[^)]+\.woff2\)/);
    expect(css).not.toMatch(/url\(\s*["']?data:/);
    expect(css).not.toMatch(/url\(\s*["']?(https?:)?\/\//);
    expect(css).not.toMatch(/@import/);

    // The logo is cut out of the favicon the Worker serves (DESIGN.md, "Logo"). The CSP has
    // `img-src 'self'`, so the bundler must leave that public path as it is.
    expect(css).toMatch(/mask:[^;}]*url\(\/favicon\.svg\)/);
  }, 60_000);
});
