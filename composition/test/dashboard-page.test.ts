// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { serveDashboard, type DashboardPage } from "../src/dashboard";
import { goldenFileOf, PAGE_CASES, servedPage } from "./dashboard-page-cases";

// The dashboard page as both roots serve it (ADR 0079, decision 3): the bytes and headers the
// Worker served with HTMLRewriter, for each settings combination, from a string transform of
// index.html.

describe("serveDashboard", () => {
  it.each(Object.keys(PAGE_CASES))("serves the Worker's page and headers: %s", async (name) => {
    await expect(await servedPage(PAGE_CASES[name]!)).toMatchFileSnapshot(goldenFileOf(name));
  });

  const NAMED: DashboardPage = {
    mcp: null,
    help: { docs: "https://example.test/docs/" },
    terms: null,
    turnstileSiteKey: null,
    googleSignIn: false,
    billing: false,
  };
  const INDEX = "<html><head><title>t</title></head><body></body></html>";
  const page = (body: string, headers: Record<string, string>) => () =>
    Promise.resolve(new Response(body, { headers: { "content-type": "text/html", ...headers } }));
  const navigation = () => new Request("https://app.test/", { headers: { accept: "text/html" } });

  it("names a value as the attribute value it is, whatever it holds", async () => {
    const value = `a"b'c&amp;d<e>f</head><script>g</script>`;
    const response = await serveDashboard(page(INDEX, {}), navigation(), {
      ...NAMED,
      help: { docs: value },
    });
    const html = await response.text();
    const content = /<meta name="customer-lite-docs-url" content="([^"]*)">/.exec(html)?.[1];
    expect(content?.replaceAll("&quot;", '"').replaceAll("&amp;", "&")).toBe(value);
    // The page's own head still ends where it did, after the settings.
    expect(html.indexOf("</head><body>")).toBeGreaterThan(html.indexOf(content!));
  });

  it("leaves no stale length on a page whose file server names one", async () => {
    const response = await serveDashboard(
      page(INDEX, { "content-length": String(INDEX.length) }),
      navigation(),
      NAMED,
    );
    const html = await response.text();
    expect(html).toContain("customer-lite-docs-url");
    expect(response.headers.get("content-length")).toBeNull();
  });

  it("writes each settings value into each page the file server answers with", async () => {
    const other = "<html><head><title>other</title></head><body></body></html>";
    const docs = (url: string) => ({ ...NAMED, help: { docs: url } });
    const served = async (html: string, settings: DashboardPage) =>
      (await serveDashboard(page(html, {}), navigation(), settings)).text();
    expect(await served(INDEX, docs("https://a.test/"))).toContain('content="https://a.test/"');
    expect(await served(INDEX, docs("https://b.test/"))).toContain('content="https://b.test/"');
    expect(await served(other, docs("https://b.test/"))).toContain("<title>other</title>");
    expect(await served(INDEX, docs("https://b.test/"))).toContain("<title>t</title>");
  });
});
