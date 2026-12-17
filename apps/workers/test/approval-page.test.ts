// SPDX-License-Identifier: AGPL-3.0-only
import { approvalDecision, approvalView } from "@customer-lite/core/testing";
import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activate, api, postJson, seedIsolationFixture } from "./fixture";

// The approval page (ADR 0033) on what the Worker serves: a GET of the link is a
// static page with no approval content; its script posts the fragment's secret
// to the view and decision endpoints, and every response is locked down.

afterEach(() => vi.restoreAllMocks());

/** Subject and body an AI could write: markup that must never become HTML on the app domain. */
const MARKUP_SUBJECT = `<img src=x onerror="alert(1)">Hi`;
const MARKUP_BODY = `</pre><script>alert(document.domain)</script>`;

const markupWorkflow = {
  name: "<b>Welcome</b>",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      {
        id: "mail",
        type: "send_email",
        from: "team@example.test",
        subject: MARKUP_SUBJECT,
        body: MARKUP_BODY,
      },
    ],
  },
};

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

function expectSecurityHeaders(response: Response, what: string) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    expect(response.headers.get(name), `${name} of ${what}`).toBe(value);
  }
  expect(response.headers.get("set-cookie"), `set-cookie of ${what}`).toBeNull();
}

async function requestApproval() {
  const fixture = await seedIsolationFixture({ sendApprovalRequired: true });
  const { p1 } = fixture;
  await api(p1, "PUT", "/api/workflows/welcome", markupWorkflow);
  const requested = await activate(p1, "welcome");
  const link: string = requested.body.approvalLink;
  return { ...fixture, link, approvalId: requested.body.sendApproval.id as string };
}

describe("the approval page", () => {
  it("is a static page: a GET of the link shows no approval content and decides nothing", async () => {
    const { p1, link, approvalId } = await requestApproval();
    // A link scanner fetches the link as it is; the fragment never leaves the client.
    const page = await SELF.fetch(link);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    const html = await page.text();
    for (const content of [approvalId, "Welcome", "signup", "team@example.test", "alert"]) {
      expect(html).not.toContain(content);
    }
    // The same page for any link: nothing about the link is read or written into it.
    const other = await SELF.fetch(`https://api.test/approvals/${p1.projectId}/apl_unknown`);
    expect(await other.text()).toBe(html);
    expect((await api(p1, "GET", `/api/send-approvals/${approvalId}`)).body).toMatchObject({
      status: "pending",
    });

    // Its only script and stylesheet are same-origin files, as the CSP's 'self' requires.
    const sources = [...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
    expect(sources).toEqual(["/approvals/page.css", "/approvals/page.js"]);
    expect(html).not.toMatch(/<script>|<style>|\son\w+=/);
    const script = await SELF.fetch("https://api.test/approvals/page.js");
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/);
    const style = await SELF.fetch("https://api.test/approvals/page.css");
    expect(style.headers.get("content-type")).toMatch(/^text\/css/);
  });

  it("gets the content from the view as JSON, with markup kept as text", async () => {
    const { p1, link, approvalId } = await requestApproval();
    const { path, body } = approvalView(link);
    const response = await SELF.fetch(`https://api.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toMatchObject({
      sendApproval: { id: approvalId, status: "pending" },
      workflow: { id: "welcome", name: "<b>Welcome</b>" },
      definition: { steps: [{ subject: MARKUP_SUBJECT, body: MARKUP_BODY }] },
    });
    expect((await api(p1, "GET", `/api/send-approvals/${approvalId}`)).body).toMatchObject({
      status: "pending",
    });
  });

  it("the view needs the secret; an API key is ignored", async () => {
    const { p1, link, p2 } = await requestApproval();
    const { path } = approvalView(link);
    const withKey = await SELF.fetch(`https://api.test${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${p1.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ secret: "cl_apsec_wrong" }),
    });
    expect(withKey.status).toBe(404);
    expect(JSON.stringify(await withKey.json())).not.toContain("Welcome");
    const elsewhere = path.replace(p1.projectId, p2.projectId);
    expect((await postJson(elsewhere, approvalView(link).body)).status).toBe(404);
  });

  it("decision and view refusals carry the reason the page shows", async () => {
    const { link } = await requestApproval();
    const decision = approvalDecision(link, "decline");
    expect((await postJson(decision.path, decision.body)).status).toBe(200);
    const view = approvalView(link);
    const refusal = {
      status: 409,
      body: {
        error: {
          code: "conflict",
          message: "the send approval cannot be decided: declined",
          reason: "declined",
        },
      },
    };
    expect(await postJson(view.path, view.body)).toEqual(refusal);
    expect(await postJson(decision.path, decision.body)).toEqual(refusal);
  });

  it("carries the security headers on every response under /approvals", async () => {
    const { p1, link } = await requestApproval();
    const view = approvalView(link);
    const decision = approvalDecision(link);
    const post = (path: string, body: unknown) =>
      SELF.fetch(`https://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const requests: Array<[string, () => Promise<Response>]> = [
      ["the page", () => SELF.fetch(link)],
      ["the script", () => SELF.fetch("https://api.test/approvals/page.js")],
      ["the stylesheet", () => SELF.fetch("https://api.test/approvals/page.css")],
      ["a view", () => post(view.path, view.body)],
      ["a malformed view", () => post(view.path, "{")],
      ["a view with a wrong secret", () => post(view.path, { secret: "cl_apsec_wrong" })],
      ["a decision", () => post(decision.path, decision.body)],
      ["a refused decision", () => post(decision.path, decision.body)],
      ["a refused view", () => post(view.path, view.body)],
      ["an unknown project", () => post(view.path.replace(p1.projectId, "prj_unknown"), view.body)],
      ["an unknown route", () => SELF.fetch(`https://api.test/approvals/${p1.projectId}/a/b/c`)],
      ["a GET of the view", () => SELF.fetch(`https://api.test${view.path}`)],
    ];
    const statuses: number[] = [];
    for (const [what, send] of requests) {
      const response = await send();
      statuses.push(response.status);
      expectSecurityHeaders(response, what);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 400, 404, 200, 409, 409, 404, 404, 404]);
  });

  it("never logs the secret of a viewed link", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { link } = await requestApproval();
    const secret = link.split("#")[1]!;
    const view = approvalView(link);
    expect(view.path).not.toContain(secret);
    const viewed = await postJson(view.path, view.body);
    expect(JSON.stringify(viewed.body)).not.toContain(secret);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });
});
