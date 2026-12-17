// SPDX-License-Identifier: AGPL-3.0-only
import {
  actions,
  ORGANIZATION_HEADER,
  PROJECT_HEADER,
  UNSUBSCRIBE_LINK_PATH,
  WORKSPACE_HEADER,
} from "@customer-lite/core";
import { APPROVAL_PATH_PREFIX, OPERATOR_PATH_PREFIX } from "@customer-lite/surface-http";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
// Imported across apps on purpose: the dashboard may not import the Worker, so it keeps a
// copy of the API's paths, and this test is what keeps the copy equal to the Worker's.
import {
  API_PATH_PREFIXES as DASHBOARD_COPY,
  isApiPath as dashboardIsApiPath,
} from "../../dashboard/src/api-paths";
import * as DASHBOARD_HELP_META from "../../dashboard/src/help-links-meta";
import { BILLING_META_NAME as DASHBOARD_BILLING_META_NAME } from "../../dashboard/src/billing/billing-meta";
import { GOOGLE_SIGN_IN_META_NAME as DASHBOARD_GOOGLE_SIGN_IN_META_NAME } from "../../dashboard/src/auth/google-sign-in-meta";
import { MCP_OAUTH_META_NAME as DASHBOARD_MCP_OAUTH_META_NAME } from "../../dashboard/src/mcp-oauth-meta";
import { MCP_URL_META_NAME as DASHBOARD_MCP_URL_META_NAME } from "../../dashboard/src/mcp-url-meta";
import { TURNSTILE_SITE_KEY_META_NAME as DASHBOARD_TURNSTILE_META_NAME } from "../../dashboard/src/auth/turnstile-meta";
import { EMAIL_FRAME_PATH as DASHBOARD_EMAIL_FRAME_PATH } from "../../dashboard/src/ui/email-frame-path";
import { ORGANIZATION_HEADER as DASHBOARD_ORGANIZATION_HEADER } from "../../dashboard/src/organization-header";
import { PROJECT_HEADER as DASHBOARD_PROJECT_HEADER } from "../../dashboard/src/project-header";
import { WORKSPACE_HEADER as DASHBOARD_WORKSPACE_HEADER } from "../../dashboard/src/workspace-header";
import {
  API_PATH_PREFIXES,
  BILLING_META_NAME,
  EMAIL_FRAME_PATH,
  GOOGLE_SIGN_IN_META_NAME,
  HELP_LINK_META_NAMES,
  isApiPath,
  MCP_OAUTH_META_NAME,
  MCP_PATH,
  MCP_URL_META_NAME,
  PROVIDER_EVENTS_PATH_PREFIX,
  serveDashboard,
  TURNSTILE_SITE_KEY_META_NAME,
  type DashboardPage,
} from "@customer-lite/composition";
import { envOverrides, isolateEnv } from "./worker";
import {
  goldenFileOf,
  PAGE_CASES,
  servedPage,
} from "../../../composition/test/dashboard-page-cases";

// The dashboard on the app domain (ADR 0028): client routes get the SPA, its
// files are served as they are, and the API's paths never fall back to the SPA.
// test/dashboard-assets stands in for the dashboard build.

const ORIGIN = "https://api.test";
const NO_SETTINGS: DashboardPage = {
  mcp: null,
  help: {},
  terms: null,
  turnstileSiteKey: null,
  googleSignIn: false,
  billing: false,
};
const SPA_MARKER = "dashboard test stand-in";

/** A browser's top-level navigation. */
function navigate(path: string): Promise<Response> {
  return SELF.fetch(`${ORIGIN}${path}`, {
    headers: { accept: "text/html", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
  });
}

const DASHBOARD_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
    "font-src 'self'; connect-src 'self'; manifest-src 'self'; frame-src 'self'; " +
    "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
};

/**
 * The email frame's policy (ADR 0072): its own script, the email's inline styles and its
 * https: and data: images, and nothing else. It frames nothing but the srcdoc it makes, submits
 * no form, sets no base, and only the dashboard's own pages may frame it.
 */
const EMAIL_FRAME_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src https: data:; " +
  "frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

function expectDashboardHeaders(response: Response, what: string) {
  for (const [name, value] of Object.entries(DASHBOARD_HEADERS)) {
    expect(response.headers.get(name), `${name} of ${what}`).toBe(value);
  }
}

describe("the dashboard", () => {
  // The consent page of MCP OAuth (ADR 0051) among them: it may never be framed.
  it.each(["/", "/workflows/welcome", "/oauth/consent?client_id=x"])(
    "answers the client route %s with the SPA and its security headers",
    async (path) => {
      const response = await navigate(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await response.text()).toContain(SPA_MARKER);
      expectDashboardHeaders(response, path);
    },
  );

  it("serves its files as they are, with the same headers", async () => {
    const response = await SELF.fetch(`${ORIGIN}/assets/app.css`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/css/);
    expect(await response.text()).toContain("margin: 0");
    expectDashboardHeaders(response, "/assets/app.css");
  });

  // The dashboard's stylesheet cuts its logo out of this file (apps/dashboard/DESIGN.md,
  // "Logo"). Answered with the SPA instead, the logo would silently disappear.
  it("serves the favicon as an image, not the SPA, with the same headers", async () => {
    const response = await SELF.fetch(`${ORIGIN}/favicon.svg`, {
      headers: { accept: "image/svg+xml,image/*", "sec-fetch-dest": "image" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^image\/svg\+xml/);
    expect(await response.text()).toMatch(/^<svg /);
    expectDashboardHeaders(response, "/favicon.svg");
  });

  // The page applies the chosen theme with this script (apps/dashboard/DESIGN.md, "Theme").
  // Answered with the SPA instead, `nosniff` would refuse it and the choice would not apply.
  it("serves the theme script as JavaScript, not the SPA, with the same headers", async () => {
    const response = await SELF.fetch(`${ORIGIN}/theme.js`, {
      headers: { accept: "*/*", "sec-fetch-dest": "script" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^(text|application)\/javascript/);
    expect(await response.text()).toContain("dataset.theme");
    expectDashboardHeaders(response, "/theme.js");
  });

  it("leaves a path that only starts like an API path to the dashboard", async () => {
    for (const path of ["/apis", "/mcp-servers", "/units", "/inbox", "/approvals-log"]) {
      expect(await (await navigate(path)).text(), path).toContain(SPA_MARKER);
    }
  });
});

// The SPA answers its own routes only. Any other path that is not one of its files is a 404, so a
// probe for a file the build does not have (/.env, /.git/config, /index.php) is told it is missing.
// The body is still the SPA, which shows a person who mistyped an address its "Page not found".
describe("a path that is neither a client route nor a file", () => {
  it.each([
    "/.env",
    "/.git/config",
    "/credentials.json",
    "/index.php",
    "/wp-login.php",
    "/favicon.ico",
    "/assets/missing.js",
    "/no-such-page",
    "/settings",
    "/workflows/welcome/edit/x",
    "/sign-in/x",
  ])("%s answers 404 with the SPA and the dashboard's headers", async (path) => {
    const response = await navigate(path);
    expect(response.status, path).toBe(404);
    expect(response.headers.get("content-type"), path).toMatch(/^text\/html/);
    expect(await response.text(), path).toContain(SPA_MARKER);
    expectDashboardHeaders(response, path);
  });

  it("answers 404, never 304, whatever validator the request holds", async () => {
    Object.assign(envOverrides, { APP_ORIGIN: "not an origin" });
    const etag = (await navigate("/")).headers.get("etag");
    expect(etag).not.toBeNull();
    const response = await SELF.fetch(`${ORIGIN}/.env`, {
      headers: { accept: "text/html", "if-none-match": etag! },
    });
    expect(response.status).toBe(404);
  });

  // The first look for the file reads the request's body, so the page is asked for afresh.
  it.each(["POST", "PUT", "PATCH"])("answers 404 to a %s with a body", async (method) => {
    const response = await SELF.fetch(`${ORIGIN}/.env`, {
      method,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "a=b",
    });
    expect(response.status).toBe(404);
    expectDashboardHeaders(response, `${method} /.env`);
  });

  it("answers 404 to a HEAD request", async () => {
    const response = await SELF.fetch(`${ORIGIN}/.env`, { method: "HEAD" });
    expect(response.status).toBe(404);
    expectDashboardHeaders(response, "HEAD /.env");
  });

  it("answers 404 without the page's validators, which name a page that is not there", async () => {
    Object.assign(envOverrides, { APP_ORIGIN: "not an origin" });
    const response = await navigate("/.env");
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("last-modified")).toBeNull();
  });

  it("answers 404 to a request that does not accept HTML", async () => {
    const response = await SELF.fetch(`${ORIGIN}/.git/config`, { headers: { accept: "*/*" } });
    expect(response.status).toBe(404);
    expectDashboardHeaders(response, "/.git/config");
  });
});

describe("a deep link to a client route", () => {
  // An ID is the caller's and the dashboard encodes it with encodeURIComponent, which keeps dots:
  // a customer `.env` or `alice@example.com` is a route like any other.
  it.each([
    "/sign-in",
    "/sign-in?next=%2Fworkflows",
    "/invitations/accept",
    "/workflows/_new",
    "/workflows/welcome/edit",
    "/customers/alice%40example.com",
    "/customers/.env",
    "/messages/msg.1",
    "/settings/sending-domains/sd_1",
    "/settings/integrations/webhooks",
    "/organizations/org_1/billing",
    "/workflows/",
    "/Workflows",
  ])("%s answers 200 with the SPA", async (path) => {
    const response = await navigate(path);
    expect(response.status, path).toBe(200);
    expect(await response.text(), path).toContain(SPA_MARKER);
    expectDashboardHeaders(response, path);
  });
});

// Each page the Worker served when it wrote the settings with HTMLRewriter, with its headers,
// kept as golden files (ADR 0079, decision 3): composition's `serveDashboard`, which the Worker
// serves the dashboard with, answers the same under workerd; composition's own test, under Node.
describe("the dashboard's page for each settings combination", () => {
  it.each(Object.keys(PAGE_CASES))("%s", async (name) => {
    await expect(await servedPage(PAGE_CASES[name]!)).toMatchFileSnapshot(
      `../../../composition/test/${goldenFileOf(name)}`,
    );
  });
});

// The frame a send step's preview shows the email's HTML in (ADR 0072): a static page of the
// dashboard's build, which the dashboard embeds with sandbox="allow-scripts". Its own policy
// lets the email keep its inline styles and https: images, and run, submit, frame and load
// nothing else; the dashboard's policy only gains frame-src 'self' to embed it.
describe("the email frame", () => {
  it("is served with its own policy instead of the dashboard's", async () => {
    const response = await SELF.fetch(`${ORIGIN}${EMAIL_FRAME_PATH}`, {
      headers: { accept: "text/html", "sec-fetch-dest": "iframe" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain("email frame test stand-in");
    expect(response.headers.get("content-security-policy")).toBe(EMAIL_FRAME_CSP);
    for (const name of ["referrer-policy", "x-content-type-options", "strict-transport-security"]) {
      expect(response.headers.get(name), name).toBe(
        DASHBOARD_HEADERS[name as keyof typeof DASHBOARD_HEADERS],
      );
    }
  });

  it("names no configuration, unlike the dashboard's pages", async () => {
    Object.assign(envOverrides, { MCP_ORIGIN: "https://mcp.test", DOCS_URL: "https://docs.test/" });
    const html = await (
      await SELF.fetch(`${ORIGIN}${EMAIL_FRAME_PATH}`, { headers: { accept: "text/html" } })
    ).text();
    expect(html).not.toContain('<meta name="customer-lite-');
  });

  it("keeps the dashboard's policy on every other path, its script among them", async () => {
    for (const path of ["/", "/workflows/welcome", `${EMAIL_FRAME_PATH}/x`, "/email-frame.js"]) {
      const response = await SELF.fetch(`${ORIGIN}${path}`, { headers: { accept: "*/*" } });
      expect(response.headers.get("content-security-policy"), path).toBe(
        DASHBOARD_HEADERS["content-security-policy"],
      );
    }
  });

  it("is at the path the dashboard embeds", () => {
    expect(DASHBOARD_EMAIL_FRAME_PATH).toBe(EMAIL_FRAME_PATH);
  });
});

// The dashboard shows MCP's URL, which its own origin no longer tells once MCP has a host of
// its own (ADR 0053). The Worker names it in the page, so the dashboard fetches nothing for it.
describe("the MCP URL in the dashboard's page", () => {
  const mcpUrlIn = async (response: Response) =>
    new RegExp(`<meta name="${MCP_URL_META_NAME}" content="([^"]*)">`).exec(
      await response.text(),
    )?.[1];

  it("is APP_ORIGIN's /mcp on a single origin, on any host", async () => {
    for (const origin of [ORIGIN, "https://elsewhere.test"]) {
      const response = await SELF.fetch(`${origin}/`, { headers: { accept: "text/html" } });
      expect(await mcpUrlIn(response), origin).toBe(`${ORIGIN}/mcp`);
    }
  });

  it("is escaped as an attribute value by the page renderer, whatever URL reaches it", async () => {
    // Configuration refuses a host with a quote (#146); the renderer escapes all the same.
    const page = await serveDashboard(
      (request) => env.ASSETS!.fetch(request),
      new Request(`${ORIGIN}/workflows`, { headers: { accept: "text/html" } }),
      { ...NO_SETTINGS, mcp: { url: 'https://a"b&c.test/mcp', oauth: false } },
    );
    expect(await mcpUrlIn(page)).toBe("https://a&quot;b&amp;c.test/mcp");
  });

  it("is MCP_ORIGIN's /mcp when MCP has a host of its own", async () => {
    Object.assign(envOverrides, { MCP_ORIGIN: "https://mcp.test" });
    expect(await mcpUrlIn(await navigate("/workflows"))).toBe("https://mcp.test/mcp");
  });

  it("stays APP_ORIGIN's /mcp when only the API has a host of its own", async () => {
    Object.assign(envOverrides, { API_ORIGIN: "https://rest.test" });
    expect(await mcpUrlIn(await navigate("/workflows"))).toBe(`${ORIGIN}/mcp`);
  });

  it("is left out, and the dashboard still served, while APP_ORIGIN is refused", async () => {
    Object.assign(envOverrides, { APP_ORIGIN: "not an origin" });
    const response = await navigate("/");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(SPA_MARKER);
    expect(html).not.toContain(MCP_URL_META_NAME);
  });

  it("leaves the page without validators, since its content follows configuration", async () => {
    const page = await navigate("/");
    expect(page.headers.get("etag")).toBeNull();
    expect(page.headers.get("last-modified")).toBeNull();
  });

  it("is in the page a browser revalidates with the file's own validator", async () => {
    // A page served without the URL, while APP_ORIGIN is refused, keeps the file's validator.
    Object.assign(envOverrides, { APP_ORIGIN: "not an origin" });
    const etag = (await navigate("/")).headers.get("etag");
    expect(etag).not.toBeNull();
    delete envOverrides.APP_ORIGIN;
    const page = await SELF.fetch(`${ORIGIN}/`, {
      headers: { accept: "text/html", "if-none-match": etag! },
    });
    expect(page.status).toBe(200);
    expect(await mcpUrlIn(page)).toBe(`${ORIGIN}/mcp`);
  });

  it("is in pages only, not in the dashboard's other files", async () => {
    const css = await SELF.fetch(`${ORIGIN}/assets/app.css`);
    expect(await css.text()).not.toContain(MCP_URL_META_NAME);
    const etag = css.headers.get("etag");
    expect(etag).not.toBeNull();
    const revalidated = await SELF.fetch(`${ORIGIN}/assets/app.css`, {
      headers: { accept: "text/css,*/*;q=0.1", "if-none-match": etag! },
    });
    expect(revalidated.status).toBe(304);
  });

  it("uses the name the dashboard reads", () => {
    expect(DASHBOARD_MCP_URL_META_NAME).toBe(MCP_URL_META_NAME);
  });
});

// The dashboard tells a person how to connect their assistant: by signing in where MCP
// OAuth is on (ADR 0051), and with a project API key where it is not. The Worker says
// which in the page, beside MCP's URL.
describe("MCP OAuth in the dashboard's page", () => {
  const META = `<meta name="${MCP_OAUTH_META_NAME}" content="true">`;

  it("is named with MCP_OAUTH on", async () => {
    Object.assign(envOverrides, { MCP_OAUTH: "true" });
    const html = await (await navigate("/")).text();
    expect(html).toContain(META);
    expect(html).toContain(`<meta name="${MCP_URL_META_NAME}" content="${ORIGIN}/mcp">`);
  });

  it.each([{}, { MCP_OAUTH: "false" }])("is not named with MCP_OAUTH off: %j", async (flag) => {
    Object.assign(envOverrides, flag);
    const html = await (await navigate("/")).text();
    expect(html).not.toContain(MCP_OAUTH_META_NAME);
    expect(html).toContain(MCP_URL_META_NAME);
  });

  it("is not named with a wrong MCP_OAUTH, which serves no OAuth; the dashboard is still served", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      Object.assign(envOverrides, { MCP_OAUTH: "yes" });
      const response = await navigate("/");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(SPA_MARKER);
      expect(html).not.toContain(MCP_OAUTH_META_NAME);
      expect(html).toContain(MCP_URL_META_NAME);
      expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
        'refusing MCP OAuth: MCP_OAUTH must be "true", "false", or unset',
      ]);
    } finally {
      errors.mockRestore();
    }
  });

  it("is left out with MCP's URL while APP_ORIGIN is refused", async () => {
    Object.assign(envOverrides, { APP_ORIGIN: "not an origin", MCP_OAUTH: "true" });
    const html = await (await navigate("/")).text();
    expect(html).toContain(SPA_MARKER);
    expect(html).not.toContain(MCP_OAUTH_META_NAME);
  });

  it("uses the name the dashboard reads", () => {
    expect(DASHBOARD_MCP_OAUTH_META_NAME).toBe(MCP_OAUTH_META_NAME);
  });
});

// Google sign-in is offered only where the installation configures its Google client (ADR 0040):
// elsewhere Better Auth has no Google provider, so the sign-in page shows no button for it.
describe("Google sign-in in the dashboard's page", () => {
  const META = `<meta name="${GOOGLE_SIGN_IN_META_NAME}" content="true">`;
  const google = {
    ALLOWED_EMAILS: "ann@example.com",
    GOOGLE_CLIENT_ID: "placeholder.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "placeholder-client-secret",
  };

  it("is named, without the client's secret, where the Google client is configured", async () => {
    Object.assign(envOverrides, google);
    const html = await (await navigate("/sign-in")).text();
    expect(html).toContain(SPA_MARKER);
    expect(html).toContain(META);
    expect(html).not.toContain("placeholder-client-secret");
  });

  it.each([
    { ALLOWED_EMAILS: "ann@example.com" },
    { ...google, GOOGLE_CLIENT_SECRET: undefined },
    { ...google, GOOGLE_CLIENT_ID: "" },
  ])("is not named without a complete Google client: %j", async (overrides) => {
    Object.assign(envOverrides, overrides);
    const html = await (await navigate("/sign-in")).text();
    expect(html).toContain(SPA_MARKER);
    expect(html).not.toContain(GOOGLE_SIGN_IN_META_NAME);
  });

  it("uses the name the dashboard reads", () => {
    expect(DASHBOARD_GOOGLE_SIGN_IN_META_NAME).toBe(GOOGLE_SIGN_IN_META_NAME);
  });
});

// Billing is the managed service's (ADR 0068): the dashboard offers it only where the Worker says
// that the installation enforces billing, in cloud mode, and a self-hosted one has none.
describe("billing in the dashboard's page", () => {
  const META = `<meta name="${BILLING_META_NAME}" content="true">`;

  it("is named in cloud mode", async () => {
    Object.assign(envOverrides, { CUSTOMER_LITE_CLOUD: "1" });
    const html = await (await navigate("/")).text();
    expect(html).toContain(SPA_MARKER);
    expect(html).toContain(META);
  });

  it.each([{}, { CUSTOMER_LITE_CLOUD: "" }])("is not named when self-hosted: %j", async (flag) => {
    Object.assign(envOverrides, flag);
    const html = await (await navigate("/")).text();
    expect(html).toContain(SPA_MARKER);
    expect(html).not.toContain(BILLING_META_NAME);
  });

  it("uses the name the dashboard reads", () => {
    expect(DASHBOARD_BILLING_META_NAME).toBe(BILLING_META_NAME);
  });
});

// Help in the dashboard's sidebar links to what the installation names (DESIGN.md,
// "Navigation"): never a value of the operator's in code, and nothing where none is named.
describe("the help and source code links in the dashboard's page", () => {
  const metaIn = (html: string, name: string) =>
    new RegExp(`<meta name="${name}" content="([^"]*)">`).exec(html)?.[1];

  it("names none while none is configured", async () => {
    const html = await (await navigate("/")).text();
    for (const name of Object.values(HELP_LINK_META_NAMES)) expect(html).not.toContain(name);
  });

  it("names each configured link", async () => {
    Object.assign(envOverrides, {
      DOCS_URL: "https://example.test/docs/",
      CHANGELOG_URL: "https://example.test/changelog/",
      STATUS_URL: "https://status.example.test/",
      CONTACT_URL: "mailto:help@example.test",
      SOURCE_URL: "https://example.test/source/",
    });
    const html = await (await navigate("/workflows")).text();
    expect(metaIn(html, HELP_LINK_META_NAMES.docs)).toBe("https://example.test/docs/");
    expect(metaIn(html, HELP_LINK_META_NAMES.changelog)).toBe("https://example.test/changelog/");
    expect(metaIn(html, HELP_LINK_META_NAMES.status)).toBe("https://status.example.test/");
    expect(metaIn(html, HELP_LINK_META_NAMES.contact)).toBe("mailto:help@example.test");
    expect(metaIn(html, HELP_LINK_META_NAMES.source)).toBe("https://example.test/source/");
  });

  it("leaves out, and logs once by its name, a value that is not a web address", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      Object.assign(envOverrides, {
        DOCS_URL: "javascript:alert(1)",
        STATUS_URL: "mailto:status@example.test",
        CHANGELOG_URL: "not a url",
        CONTACT_URL: "https://example.test/contact/",
        SOURCE_URL: "mailto:source@example.test",
      });
      isolateEnv.shared = true;
      const response = await navigate("/");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(SPA_MARKER);
      expect(html).not.toContain(HELP_LINK_META_NAMES.docs);
      expect(html).not.toContain(HELP_LINK_META_NAMES.status);
      expect(html).not.toContain(HELP_LINK_META_NAMES.changelog);
      expect(html).not.toContain(HELP_LINK_META_NAMES.source);
      expect(metaIn(html, HELP_LINK_META_NAMES.contact)).toBe("https://example.test/contact/");
      await navigate("/");
      expect(errors.mock.calls.map((call) => String(call[0])).sort()).toEqual([
        "refusing a dashboard link: CHANGELOG_URL must be an http(s) URL without a user name or password",
        "refusing a dashboard link: DOCS_URL must be an http(s) URL without a user name or password",
        "refusing a dashboard link: SOURCE_URL must be an http(s) URL without a user name or password",
        "refusing a dashboard link: STATUS_URL must be an http(s) URL without a user name or password",
      ]);
    } finally {
      errors.mockRestore();
    }
  });

  it("leaves out a link with a user name or password, which every page would publish", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      Object.assign(envOverrides, {
        STATUS_URL: "https://user:token@status.example.test/",
        CHANGELOG_URL: "https://reader@example.test/changelog/",
      });
      const html = await (await navigate("/sign-in")).text();
      expect(html).not.toContain(HELP_LINK_META_NAMES.status);
      expect(html).not.toContain(HELP_LINK_META_NAMES.changelog);
      expect(html).not.toContain("token");
      expect(errors.mock.calls.map((call) => String(call[0]))).toContain(
        "refusing a dashboard link: STATUS_URL must be an http(s) URL without a user name or password",
      );
    } finally {
      errors.mockRestore();
    }
  });

  it("names each link as its parsed URL", async () => {
    Object.assign(envOverrides, { DOCS_URL: " HTTPS://Example.test/docs/\n" });
    const html = await (await navigate("/")).text();
    expect(metaIn(html, HELP_LINK_META_NAMES.docs)).toBe("https://example.test/docs/");
  });

  it("names them while APP_ORIGIN is refused, without MCP's URL, in a page without validators", async () => {
    Object.assign(envOverrides, {
      APP_ORIGIN: "not an origin",
      DOCS_URL: "https://example.test/docs/",
    });
    const page = await navigate("/");
    expect(page.headers.get("etag")).toBeNull();
    expect(page.headers.get("last-modified")).toBeNull();
    const html = await page.text();
    expect(html).not.toContain(MCP_URL_META_NAME);
    expect(metaIn(html, HELP_LINK_META_NAMES.docs)).toBe("https://example.test/docs/");
  });

  it("escapes each as an attribute value", async () => {
    const page = await serveDashboard(
      (request) => env.ASSETS!.fetch(request),
      new Request(`${ORIGIN}/`, { headers: { accept: "text/html" } }),
      { ...NO_SETTINGS, help: { docs: 'https://example.test/a"b&c/' } },
    );
    expect(metaIn(await page.text(), HELP_LINK_META_NAMES.docs)).toBe(
      "https://example.test/a&quot;b&amp;c/",
    );
  });

  it("uses the names the dashboard reads", () => {
    expect(HELP_LINK_META_NAMES).toEqual({
      docs: DASHBOARD_HELP_META.DOCS_URL_META_NAME,
      changelog: DASHBOARD_HELP_META.CHANGELOG_URL_META_NAME,
      status: DASHBOARD_HELP_META.STATUS_URL_META_NAME,
      contact: DASHBOARD_HELP_META.CONTACT_URL_META_NAME,
      source: DASHBOARD_HELP_META.SOURCE_URL_META_NAME,
    });
  });
});

describe("the dashboard's copy of the workspace header", () => {
  it("is the header core reads to select a session's workspace", () => {
    expect(DASHBOARD_WORKSPACE_HEADER).toBe(WORKSPACE_HEADER);
  });
});

describe("the dashboard's copy of the organization header", () => {
  it("is the header core reads to select a session's organization", () => {
    expect(DASHBOARD_ORGANIZATION_HEADER).toBe(ORGANIZATION_HEADER);
  });
});

describe("the dashboard's copy of the project header", () => {
  it("is the header core reads to select a session's project", () => {
    expect(DASHBOARD_PROJECT_HEADER).toBe(PROJECT_HEADER);
  });
});

describe("the API's paths never fall back to the SPA", () => {
  it("is the list the dashboard keeps a copy of, which it never returns to after sign-in", () => {
    expect(DASHBOARD_COPY).toEqual(API_PATH_PREFIXES);
    const paths = [
      "/",
      "/workflows",
      "/apis",
      "/mcp-servers",
      "/approvals-log",
      ...API_PATH_PREFIXES.flatMap((prefix) => [
        prefix,
        `${prefix}/`,
        `${prefix}/x/y`,
        `${prefix}x`,
      ]),
      ...actions.map((action) => action.path),
    ];
    for (const path of paths) expect(dashboardIsApiPath(path), path).toBe(isApiPath(path));
  });

  it("covers the registry's routes and the path constants of the API's other routes", () => {
    const paths = [
      ...actions.map((action) => action.path),
      UNSUBSCRIBE_LINK_PATH,
      `${APPROVAL_PATH_PREFIX}p/l`,
      `${OPERATOR_PATH_PREFIX}workspaces`,
      `${PROVIDER_EVENTS_PATH_PREFIX}ses`,
      MCP_PATH,
    ];
    for (const path of paths) expect(isApiPath(path), path).toBe(true);
  });

  it.each([
    "/api",
    "/api/no-such-action",
    "/api/auth/get-session",
    "/mcp/extra",
    "/.well-known/oauth-protected-resource",
    "/in/unknown-source",
    "/provider-events/unknown",
    "/u/p/m/t",
    "/approvals/p/l/view",
    "/operator/unknown",
  ])("%s answers from the API", async (path) => {
    const response = await navigate(path);
    const body = await response.text();
    expect(body, path).not.toContain(SPA_MARKER);
    expect(response.headers.get("content-security-policy"), path).not.toBe(
      DASHBOARD_HEADERS["content-security-policy"],
    );
  });

  it("answers /api/auth/* from the Worker's sign-in path, in JSON", async () => {
    // These bindings list nobody who may sign in, so only the sign-in path logs this refusal.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await navigate("/api/auth/get-session");
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.text()).not.toContain(SPA_MARKER);
    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
      "refusing sign-in: ALLOWED_EMAILS or ADMIN_EMAILS must list who may sign in to a self-hosted installation",
    ]);
    errors.mockRestore();
  });

  it("still serves a GET the SPA fallback would otherwise answer", async () => {
    const openapi = await navigate("/api/openapi.json");
    expect(openapi.status).toBe(200);
    expect(await openapi.json()).toHaveProperty("openapi");
  });
});

// Open sign-up's code requests carry a Turnstile token (ADR 0040): the page names the site key the
// sign-in page renders the widget with, and its policy lets in Turnstile's script and frame.
describe("Turnstile on the dashboard's pages", () => {
  const TURNSTILE_CSP =
    "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; " +
    "img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; " +
    "frame-src 'self' https://challenges.cloudflare.com; form-action 'self'; base-uri 'none'; " +
    "frame-ancestors 'none'";
  const configured = {
    ALLOWED_EMAILS: "ann@example.com",
    TURNSTILE_SITE_KEY: "placeholder-site-key",
    TURNSTILE_SECRET_KEY: "placeholder-secret-key",
  };

  it("names the site key, never the secret, and allows Turnstile's script and frame", async () => {
    Object.assign(envOverrides, configured);
    const page = await navigate("/sign-in");
    expect(page.headers.get("content-security-policy")).toBe(TURNSTILE_CSP);
    const html = await page.text();
    expect(html).toContain(
      `<meta name="${TURNSTILE_SITE_KEY_META_NAME}" content="placeholder-site-key">`,
    );
    expect(html).not.toContain("placeholder-secret-key");
  });

  it("names no site key and keeps the dashboard's policy without valid Turnstile keys", async () => {
    for (const overrides of [
      { ALLOWED_EMAILS: "ann@example.com" },
      { ...configured, TURNSTILE_SECRET_KEY: undefined },
    ]) {
      Object.assign(envOverrides, overrides);
      const page = await navigate("/sign-in");
      expect(page.headers.get("content-security-policy")).toBe(
        DASHBOARD_HEADERS["content-security-policy"],
      );
      expect(await page.text()).not.toContain(TURNSTILE_SITE_KEY_META_NAME);
      for (const key of Object.keys(overrides))
        delete envOverrides[key as keyof typeof envOverrides];
    }
  });

  it("uses the meta name the dashboard reads", () => {
    expect(DASHBOARD_TURNSTILE_META_NAME).toBe(TURNSTILE_SITE_KEY_META_NAME);
  });
});
