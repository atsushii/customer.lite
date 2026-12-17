// SPDX-License-Identifier: AGPL-3.0-only
// The dashboard on the app domain (ADR 0028), as both roots serve it: the fetch handler sends
// the API's paths to the API (`isApiPath`), and this serves everything else from the dashboard's
// build, which has no single-page-application fallback: a client route (`isDashboardRoute`) with
// index.html, a file of the build as it is, and any other path with a 404. The page names the
// installation's settings, written into index.html by a string transform (ADR 0079, decision 3),
// so both roots serve the same bytes with the same headers.

import type { TermsRequirement } from "@customer-lite/core";
import type { HelpLinks } from "./config";
import { isDashboardRoute } from "./dashboard-routes";

/**
 * Headers on every dashboard response. The dashboard loads only its own files and
 * talks only to its own origin; the build emits no inline script or style
 * (apps/dashboard/test/build.test.ts).
 */
export const DASHBOARD_SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
    "font-src 'self'; connect-src 'self'; manifest-src 'self'; frame-src 'self'; " +
    "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  // HTTPS only, for this host alone: an installation's other subdomains may still serve
  // plain HTTP. Browsers ignore the header on a plain-HTTP response, such as local development.
  "strict-transport-security": "max-age=31536000",
} as const;

/** Where Cloudflare Turnstile's script and challenge frame come from (ADR 0040). */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/**
 * The dashboard's headers where its sign-in page renders Turnstile's widget: its script and its
 * challenge frame may come from Turnstile's origin, and nothing else changes.
 */
export const DASHBOARD_WITH_TURNSTILE_SECURITY_HEADERS = {
  ...DASHBOARD_SECURITY_HEADERS,
  "content-security-policy": DASHBOARD_SECURITY_HEADERS["content-security-policy"]
    .replace("script-src 'self'", `script-src 'self' ${TURNSTILE_ORIGIN}`)
    .replace("frame-src 'self'", `frame-src 'self' ${TURNSTILE_ORIGIN}`),
} as const;

/**
 * The static page of the dashboard's build that shows a send step's email HTML in the editor's
 * preview (ADR 0072, apps/dashboard/public/email-frame.html). The dashboard embeds it with
 * `sandbox="allow-scripts"`, so it runs in an opaque origin; its script takes the HTML from its
 * parent by postMessage and shows it in an inner `sandbox=""` srcdoc frame, which inherits this
 * policy.
 */
export const EMAIL_FRAME_PATH = "/email-frame";

/**
 * The email frame's headers: the dashboard's, with a policy of its own. The email keeps its
 * inline styles and its https: and data: images, as a mail app that shows images does; it runs no
 * script but the frame's own, loads no font, style sheet or other remote file, frames and
 * navigates nowhere (`frame-src 'none'` also stops the inner frame following a link), and
 * submits no form. Only the dashboard's own pages may frame it.
 */
export const EMAIL_FRAME_SECURITY_HEADERS = {
  ...DASHBOARD_SECURITY_HEADERS,
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src https: data:; " +
    "frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
} as const;

/** The meta element that names MCP's URL to the dashboard (apps/dashboard/src/mcp-url-meta.ts). */
export const MCP_URL_META_NAME = "customer-lite-mcp-url";

/**
 * The meta element that says MCP OAuth is on (apps/dashboard/src/mcp-oauth-meta.ts), so
 * the dashboard says to connect an assistant by signing in, not with an API key.
 */
export const MCP_OAUTH_META_NAME = "customer-lite-mcp-oauth";

/**
 * The meta element that says the installation enforces billing, in cloud mode only (ADR 0068,
 * apps/dashboard/src/billing/billing-meta.ts), so a self-hosted dashboard offers no Billing.
 */
export const BILLING_META_NAME = "customer-lite-billing";

/**
 * The meta elements that name the links of Help in the dashboard's sidebar, and Source code
 * beside it (apps/dashboard/src/help-links-meta.ts), each only where the installation configures it.
 */
export const HELP_LINK_META_NAMES = {
  docs: "customer-lite-docs-url",
  changelog: "customer-lite-changelog-url",
  status: "customer-lite-status-url",
  contact: "customer-lite-contact-url",
  source: "customer-lite-source-url",
} as const satisfies Record<keyof HelpLinks, string>;

/**
 * The meta elements that name the Terms of Service a sign-up accepts (ADR 0071;
 * apps/dashboard/src/terms/sign-up-terms-meta.ts): their version and the two pages the sign-in
 * page's box links to, all three where the installation asks for Terms, else none.
 */
export const TERMS_META_NAMES = {
  version: "customer-lite-terms-version",
  termsUrl: "customer-lite-terms-url",
  privacyUrl: "customer-lite-privacy-url",
} as const satisfies Record<keyof TermsRequirement, string>;

/**
 * The meta element that names Turnstile's site key to the sign-in page
 * (apps/dashboard/src/auth/turnstile-meta.ts), where the installation configures Turnstile.
 */
export const TURNSTILE_SITE_KEY_META_NAME = "customer-lite-turnstile-site-key";

/**
 * The meta element that says to the sign-in page that the installation offers Google sign-in
 * (apps/dashboard/src/auth/google-sign-in-meta.ts), where its Google client is configured.
 */
export const GOOGLE_SIGN_IN_META_NAME = "customer-lite-google-sign-in";

/** What a dashboard page names of the installation's configuration. */
export interface DashboardPage {
  /** MCP's URL, and whether it takes OAuth grants (ADR 0051); null while the origins are refused. */
  mcp: { url: string; oauth: boolean } | null;
  help: HelpLinks;
  terms: TermsRequirement | null;
  turnstileSiteKey: string | null;
  /** Whether sign-in offers Google (ADR 0040): its client is configured. */
  googleSignIn: boolean;
  billing: boolean;
}

/**
 * The dashboard build's files as the platform serves them, a client route answered with
 * index.html. A page's body must come uncompressed: `serveDashboard` reads it as text to write
 * the settings in, and keeps the response's other headers.
 */
export type DashboardAssets = (request: Request) => Promise<Response>;

const escapeAttribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

const named = (name: string, content: string) =>
  `<meta name="${name}" content="${escapeAttribute(content)}">`;

/** The meta elements that name the page's settings, or "" where it names none. */
function metaOf(page: DashboardPage): string {
  return (
    (page.mcp === null
      ? ""
      : named(MCP_URL_META_NAME, page.mcp.url) +
        (page.mcp.oauth ? named(MCP_OAUTH_META_NAME, "true") : "")) +
    Object.entries(page.help)
      .flatMap(([link, url]) =>
        url === undefined ? [] : [named(HELP_LINK_META_NAMES[link as keyof HelpLinks], url)],
      )
      .join("") +
    (page.terms === null
      ? ""
      : Object.entries(TERMS_META_NAMES)
          .map(([field, name]) => named(name, page.terms![field as keyof TermsRequirement]))
          .join("")) +
    (page.turnstileSiteKey === null
      ? ""
      : named(TURNSTILE_SITE_KEY_META_NAME, page.turnstileSiteKey)) +
    (page.googleSignIn ? named(GOOGLE_SIGN_IN_META_NAME, "true") : "") +
    (page.billing ? named(BILLING_META_NAME, "true") : "")
  );
}

/** The page last written, with the file and the settings it was written from. */
let lastWritten: { file: string; meta: string; page: string } | null = null;

/**
 * The page with the settings' meta elements at the end of its head, as HTMLRewriter's
 * `head.append` wrote them. The file is the build's own, whose head holds no comment or inline
 * script (apps/dashboard/test/build.test.ts), so its first `</head>` ends the head. Written once
 * per file and settings value: a root serves one build with one configuration.
 */
function writeSettingsIntoPage(file: string, meta: string): string {
  if (lastWritten === null || lastWritten.file !== file || lastWritten.meta !== meta) {
    const end = file.search(/<\/head\s*>/i);
    const page = end === -1 ? file : file.slice(0, end) + meta + file.slice(end);
    lastWritten = { file, meta, page };
  }
  return lastWritten.page;
}

/** The request without the validators of a conditional request. */
function withoutValidators(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  return new Request(request, { headers });
}

/** The request for the SPA's page, index.html, in place of the path it asks for. */
const spaPage = (request: Request) => new Request(new URL("/", request.url), request);

/**
 * The SPA's page for a 404, asked for afresh: looking for the missing file has read the request's
 * body, so it cannot be copied, and a 404 is answered in full, without a body or a validator.
 */
function notFoundPage(request: Request): Request {
  const headers = new Headers(request.headers);
  for (const name of ["if-none-match", "if-modified-since", "content-type", "content-length"])
    headers.delete(name);
  const method = request.method === "HEAD" ? "HEAD" : "GET";
  return new Request(new URL("/", request.url), { method, headers });
}

/**
 * Serves a dashboard path from the build's files, with the dashboard's security headers. A page
 * also names its settings (`DashboardPage`), when there are any: MCP's URL, which the dashboard
 * cannot tell from its own origin once MCP has a host of its own (ADR 0053), and whether MCP
 * OAuth is on, the links of Help and Source code the installation configures, the Terms a sign-up
 * accepts, where it asks for them, Turnstile's site key, where it is configured, whose script and
 * frame the page's policy then allows, and whether the installation enforces billing. The page
 * then follows configuration as well as the file, so it loses the file's validators and length,
 * and a request for a page is answered in full whatever validator it holds: a 304 would keep a
 * page naming an old URL or an old OAuth setting, or none. Which response is a page is known only
 * after the fetch, so the request is told by what it accepts, as a browser's navigation does; the
 * other files keep their 304s.
 */
export async function serveDashboard(
  assets: DashboardAssets,
  request: Request,
  page: DashboardPage,
): Promise<Response> {
  // The email frame is the email alone: it names no configuration.
  if (new URL(request.url).pathname === EMAIL_FRAME_PATH) {
    const response = await assets(request);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(EMAIL_FRAME_SECURITY_HEADERS))
      headers.set(name, value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const meta = metaOf(page);
  const fileRequest =
    meta !== "" && request.headers.get("accept")?.includes("text/html")
      ? withoutValidators(request)
      : request;
  // A client route is the SPA's page; any other path is a file of the build, or else a 404 that
  // still shows the SPA: "Page not found" to a person signed in, the sign-in page to anyone else.
  const route = isDashboardRoute(new URL(request.url).pathname);
  let response = await assets(route ? spaPage(fileRequest) : fileRequest);
  const missing = !route && response.status === 404;
  if (missing) response = await assets(notFoundPage(request));
  const headers = new Headers(response.headers);
  const securityHeaders =
    page.turnstileSiteKey === null
      ? DASHBOARD_SECURITY_HEADERS
      : DASHBOARD_WITH_TURNSTILE_SECURITY_HEADERS;
  for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
  const namesConfiguration = meta !== "" && headers.get("content-type")?.startsWith("text/html");
  // A 404 is not the page whose validators it would carry.
  if (namesConfiguration || missing) {
    headers.delete("etag");
    headers.delete("last-modified");
    headers.delete("content-length");
  }
  return new Response(
    namesConfiguration && response.body !== null
      ? writeSettingsIntoPage(await response.text(), meta)
      : response.body,
    missing
      ? { status: 404, headers }
      : { status: response.status, statusText: response.statusText, headers },
  );
}
