// SPDX-License-Identifier: AGPL-3.0-only
import { serveDashboard, type DashboardPage } from "../src/dashboard";

// The dashboard page's golden cases (ADR 0079, decision 3): each settings combination a page
// can name, served over the same stand-in for the dashboard build, by every scenario whose
// response the settings change. test/golden/dashboard-page/ holds what the Worker served for
// each when it wrote the page with HTMLRewriter; `serveDashboard` must serve the same under
// workerd (apps/workers/test/dashboard.test.ts) and under Node (test/dashboard-page.test.ts).

const MCP = { url: "https://mcp.example.test/mcp", oauth: false };
const HELP_WITHOUT_SOURCE = {
  docs: "https://example.test/docs/",
  changelog: "https://example.test/changelog/",
  status: "https://status.example.test/",
  contact: "mailto:help@example.test",
};
const HELP = { ...HELP_WITHOUT_SOURCE, source: "https://example.test/source/" };
const TERMS = {
  version: "2026-11-20",
  termsUrl: "https://example.test/terms/",
  privacyUrl: "https://example.test/privacy/",
};
const TURNSTILE_SITE_KEY = "placeholder-site-key";

const NONE: DashboardPage = {
  mcp: null,
  help: {},
  terms: null,
  turnstileSiteKey: null,
  googleSignIn: false,
  billing: false,
};

/** A value that breaks out of an attribute, the head, or the page if written unescaped. */
const hostile = (value: string) => `${value}"'&amp;<>"></head><script>alert(1)</script><meta x="`;

export const PAGE_CASES: Record<string, DashboardPage> = {
  "no-settings": NONE,
  mcp: { ...NONE, mcp: MCP },
  "mcp-oauth": { ...NONE, mcp: { ...MCP, oauth: true } },
  "help-without-source": { ...NONE, help: HELP_WITHOUT_SOURCE },
  "help-with-source": { ...NONE, help: HELP },
  "source-only": { ...NONE, help: { source: HELP.source } },
  terms: { ...NONE, terms: TERMS },
  turnstile: { ...NONE, turnstileSiteKey: TURNSTILE_SITE_KEY },
  "google-sign-in": { ...NONE, googleSignIn: true },
  billing: { ...NONE, billing: true },
  "all-without-source-or-turnstile": {
    mcp: { ...MCP, oauth: true },
    help: HELP_WITHOUT_SOURCE,
    terms: TERMS,
    turnstileSiteKey: null,
    googleSignIn: false,
    billing: true,
  },
  all: {
    mcp: { ...MCP, oauth: true },
    help: HELP,
    terms: TERMS,
    turnstileSiteKey: TURNSTILE_SITE_KEY,
    googleSignIn: true,
    billing: true,
  },
  hostile: {
    mcp: { url: hostile("https://a.test/mcp"), oauth: true },
    help: {
      docs: hostile("https://example.test/docs/"),
      changelog: hostile("https://example.test/changelog/"),
      status: hostile("https://status.example.test/"),
      contact: hostile("mailto:help@example.test"),
      source: hostile("https://example.test/source/"),
    },
    terms: {
      version: hostile("2026-11-20"),
      termsUrl: hostile("https://example.test/terms/"),
      privacyUrl: hostile("https://example.test/privacy/"),
    },
    turnstileSiteKey: hostile(TURNSTILE_SITE_KEY),
    googleSignIn: true,
    billing: true,
  },
};

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Customer.lite</title>
    <script type="module" crossorigin src="/assets/index-stand-in.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-stand-in.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;
const EMAIL_FRAME_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <script src="/email-frame.js"></script>
  </head>
  <body></body>
</html>
`;
const STYLESHEET = "body { margin: 0 }\n";
const LAST_MODIFIED = "Tue, 01 Dec 2026 00:00:00 GMT";

/** A file of the stand-in build: its body, type, and validator. */
const FILES: Record<string, { body: string; type: string; etag: string }> = {
  "/email-frame": { body: EMAIL_FRAME_HTML, type: "text/html; charset=utf-8", etag: '"frame"' },
  "/assets/index-stand-in.css": { body: STYLESHEET, type: "text/css", etag: '"css"' },
};
const INDEX = { body: INDEX_HTML, type: "text/html; charset=utf-8", etag: '"index"' };

/**
 * The stand-in build, as the platform serves it with no single-page-application fallback: a file
 * at its path, index.html at `/`, a 404 for any other path, a 304 to a request holding the file's
 * validator, and no body to a HEAD request; like Workers' static assets, it names no
 * content-length. It records the validators each request reached it with.
 */
function standInAssets(reached: Record<string, string | null>[]) {
  return async (request: Request): Promise<Response> => {
    const ifNoneMatch = request.headers.get("if-none-match");
    reached.push({
      "if-none-match": ifNoneMatch,
      "if-modified-since": request.headers.get("if-modified-since"),
    });
    const { pathname } = new URL(request.url);
    const file = pathname === "/" ? INDEX : FILES[pathname];
    if (file === undefined) return new Response("not found", { status: 404 });
    const validators = { etag: file.etag, "last-modified": LAST_MODIFIED };
    if (ifNoneMatch === file.etag) return new Response(null, { status: 304, headers: validators });
    const headers = {
      ...validators,
      "content-type": file.type,
      "cache-control": "public, max-age=0, must-revalidate",
    };
    return new Response(request.method === "HEAD" ? null : file.body, { status: 200, headers });
  };
}

const NAVIGATION = {
  accept: "text/html",
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
};
const VALIDATORS = { "if-none-match": INDEX.etag, "if-modified-since": LAST_MODIFIED };

/** The requests whose responses a page's settings change, and those they must leave alone. */
const SCENARIOS: Record<
  string,
  { method?: string; path: string; headers: Record<string, string> }
> = {
  navigation: { path: "/workflows/welcome", headers: NAVIGATION },
  "navigation-holding-validators": { path: "/", headers: { ...NAVIGATION, ...VALIDATORS } },
  "head-navigation": { method: "HEAD", path: "/", headers: NAVIGATION },
  "non-navigation-holding-validators": { path: "/", headers: { accept: "*/*", ...VALIDATORS } },
  "non-navigation": { path: "/", headers: { accept: "*/*" } },
  stylesheet: { path: "/assets/index-stand-in.css", headers: { accept: "text/css,*/*;q=0.1" } },
  "stylesheet-holding-validator": {
    path: "/assets/index-stand-in.css",
    headers: { accept: "text/css,*/*;q=0.1", "if-none-match": '"css"' },
  },
  // No route and no file: a 404 that still shows the SPA, never a 304 (#469).
  "unknown-path": { path: "/.env", headers: NAVIGATION },
  "unknown-path-holding-validators": { path: "/.env", headers: { ...NAVIGATION, ...VALIDATORS } },
  "email-frame": {
    path: "/email-frame",
    headers: { accept: "text/html", "sec-fetch-dest": "iframe" },
  },
};

/** What `serveDashboard` answers each scenario with for `page`, as the golden file holds it. */
export async function servedPage(page: DashboardPage): Promise<string> {
  const served: Record<string, unknown> = {};
  for (const [name, { method = "GET", path, headers }] of Object.entries(SCENARIOS)) {
    const reached: Record<string, string | null>[] = [];
    const request = new Request(`https://app.example.test${path}`, { method, headers });
    const response = await serveDashboard(standInAssets(reached), request, page);
    served[name] = {
      assetsReachedWith: reached,
      status: response.status,
      headers: Object.fromEntries([...response.headers].sort(([a], [b]) => a.localeCompare(b))),
      body: await response.text(),
    };
  }
  return `${JSON.stringify({ page, served }, null, 2)}\n`;
}

/** The golden file of a case, relative to this directory. */
export const goldenFileOf = (name: string) => `golden/dashboard-page/${name}.json`;
