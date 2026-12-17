// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DASHBOARD_SECURITY_HEADERS,
  DASHBOARD_WITH_TURNSTILE_SECURITY_HEADERS,
  GOOGLE_SIGN_IN_META_NAME,
  HELP_LINK_META_NAMES,
} from "@customer-lite/composition";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDashboardFiles } from "../src/dashboard-files";
import type { Environment } from "../src/environment";
import { nodeSettingsOf, refuseUnsupportedSettings } from "../src/node-settings";
import { apiWithoutDatabase } from "./without-database";

// The dashboard `api` serves on Node (ADR 0079, decision 18): the build's files with the Worker's
// rule that an API path never falls back to the SPA, and the same page, headers, and CSP.

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <script src="/theme.js"></script>
    <title>Customer.lite</title>
    <script type="module" src="/assets/index-stand-in.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;
const SCRIPT = "export const standIn = true;\n";

let directory: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "node-dashboard-"));
  mkdirSync(join(directory, "assets"));
  writeFileSync(join(directory, "index.html"), INDEX_HTML);
  writeFileSync(join(directory, "theme.js"), "/* theme */\n");
  writeFileSync(join(directory, "assets/index-stand-in.js"), SCRIPT);
  writeFileSync(join(directory, "email-frame.html"), "<!doctype html><title>frame</title>\n");
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

afterEach(() => vi.restoreAllMocks());

const DATABASE_URL = "postgres://customer_lite_app:app-password@127.0.0.1:5432/customer_lite";
const BASE: Environment = { APP_ORIGIN: "https://app.example.test", DATABASE_URL };

function apiWith(env: Environment) {
  const frozen = Object.freeze({ ...env });
  return apiWithoutDatabase(() => frozen, { dashboardDirectory: directory });
}

/** A browser's top-level navigation, as `api` gets it from a socket. */
function navigate(env: Environment, path: string, headers: Record<string, string> = {}) {
  return apiWith(env)(
    new Request(`https://app.example.test${path}`, {
      headers: {
        accept: "text/html",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        ...headers,
      },
    }),
    "203.0.113.7",
  );
}

const sourceMeta = (url: string) => `<meta name="${HELP_LINK_META_NAMES.source}" content="${url}">`;

describe("the dashboard's page on Node", () => {
  it("names the source code's link when SOURCE_URL is set", async () => {
    const page = await (
      await navigate({ ...BASE, SOURCE_URL: "https://example.test/source/" }, "/workflows")
    ).text();
    expect(page).toContain(sourceMeta("https://example.test/source/"));
  });

  // A self-hosted installation without Google's client offers only email codes (ADR 0040).
  it("says Google sign-in is offered only where its client is configured", async () => {
    const google = {
      ...BASE,
      GOOGLE_CLIENT_ID: "placeholder.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "placeholder-client-secret",
    };
    const offered = await (await navigate(google, "/sign-in")).text();
    expect(offered).toContain(`<meta name="${GOOGLE_SIGN_IN_META_NAME}" content="true">`);
    expect(offered).not.toContain("placeholder-client-secret");
    expect(await (await navigate(BASE, "/sign-in")).text()).not.toContain(GOOGLE_SIGN_IN_META_NAME);
  });

  it("names no source code's link when SOURCE_URL is unset", async () => {
    const page = await (await navigate(BASE, "/workflows")).text();
    expect(page).not.toContain(HELP_LINK_META_NAMES.source);
    expect(page).toContain('<div id="root">');
  });

  it("leaves an invalid SOURCE_URL out and logs it by its name, rather than refusing start", async () => {
    const env = { ...BASE, SOURCE_URL: "javascript:alert(1)" };
    expect(() => refuseUnsupportedSettings(env)).not.toThrow();
    expect(() => nodeSettingsOf(env)).not.toThrow();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await navigate(env, "/workflows");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(HELP_LINK_META_NAMES.source);
    const lines = logged.mock.calls.map((call) => call.join(" "));
    expect(lines.some((line) => line.includes("refusing a dashboard link: SOURCE_URL"))).toBe(true);
    expect(lines.join("\n")).not.toContain("javascript:alert(1)");
  });

  it("carries no validator when settings are written into it, and ignores the request's", async () => {
    const env = { ...BASE, SOURCE_URL: "https://example.test/source/" };
    const files = createDashboardFiles(directory);
    const file = await files(new Request("https://app.example.test/"));
    const etag = file.headers.get("etag")!;
    const lastModified = file.headers.get("last-modified")!;
    expect(etag).not.toBeNull();
    const response = await navigate(env, "/", {
      "if-none-match": etag,
      "if-modified-since": lastModified,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("last-modified")).toBeNull();
    expect(await response.text()).toContain(sourceMeta("https://example.test/source/"));
  });

  it("carries the Worker's security headers and CSP", async () => {
    const response = await navigate(BASE, "/workflows");
    for (const [name, value] of Object.entries(DASHBOARD_SECURITY_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
  });

  it("allows Turnstile's script and frame in its CSP where Turnstile is configured", async () => {
    const response = await navigate(
      { ...BASE, TURNSTILE_SITE_KEY: "site-key-1", TURNSTILE_SECRET_KEY: "secret-key-1" },
      "/sign-in",
    );
    expect(response.headers.get("content-security-policy")).toBe(
      DASHBOARD_WITH_TURNSTILE_SECURITY_HEADERS["content-security-policy"],
    );
    expect(await response.text()).toContain('content="site-key-1"');
  });
});

describe("the dashboard's files on Node", () => {
  it("serves a file of the build as it is, with the dashboard's headers", async () => {
    const response = await apiWith(BASE)(
      new Request("https://app.example.test/assets/index-stand-in.js"),
      "203.0.113.7",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(response.headers.get("content-security-policy")).toBe(
      DASHBOARD_SECURITY_HEADERS["content-security-policy"],
    );
    expect(await response.text()).toBe(SCRIPT);
  });

  it("hands serveDashboard an uncompressed body, whatever encodings the browser accepts", async () => {
    const files = createDashboardFiles(directory);
    const response = await files(
      new Request("https://app.example.test/", {
        headers: { accept: "text/html", "accept-encoding": "gzip, deflate, br, zstd" },
      }),
    );
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe(INDEX_HTML);
  });

  it("answers a file's validators with a 304, as the Worker's assets do", async () => {
    const files = createDashboardFiles(directory);
    const first = await files(new Request("https://app.example.test/theme.js"));
    const again = await files(
      new Request("https://app.example.test/theme.js", {
        headers: { "if-none-match": first.headers.get("etag")! },
      }),
    );
    expect(again.status).toBe(304);
  });

  it("never serves a file outside the build", async () => {
    const files = createDashboardFiles(join(directory, "assets"));
    for (const path of ["/../index.html", "/%2e%2e/index.html", "/..%2findex.html"]) {
      expect((await files(new Request(`https://app.example.test${path}`))).status, path).toBe(404);
    }
  });

  it("never falls back to the SPA on an API path", async () => {
    for (const path of ["/api/nothing-here", "/mcp", "/operator/x", "/u/x", "/healthz/x"]) {
      const response = await navigate(BASE, path);
      expect(await response.text(), path).not.toContain('<div id="root">');
      expect(response.headers.get("content-type"), path).toMatch(/^application\/json/);
    }
  });

  it("answers a path that is neither a client route nor a file with a 404", async () => {
    const response = await navigate(BASE, "/no-such-page");
    expect(response.status).toBe(404);
  });
});
