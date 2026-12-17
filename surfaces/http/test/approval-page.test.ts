// SPDX-License-Identifier: AGPL-3.0-only
import { defineEndpointAction, SEND_APPROVAL_REFUSALS, type ActionDeps } from "@customer-lite/core";
import { describe, expect, it, vi } from "vitest";
import {
  APPROVAL_PAGE_SCRIPT,
  APPROVAL_SECURITY_HEADERS,
  REFUSAL_TEXT,
} from "../src/approval-page";
import { createHttpApp } from "../src/index";

// The approval page's script (ADR 0033): it shows AI-written content only as
// text, and the link's secret leaves the browser only in a POST body.

describe("the approval page script", () => {
  it("never assigns or parses HTML", () => {
    const htmlSinks = [
      /innerHTML/,
      /outerHTML/,
      /insertAdjacentHTML/,
      /document\.write/,
      /DOMParser/,
      /createContextualFragment/,
      /srcdoc/,
      /setAttribute/,
      /\beval\b/,
      /\bFunction\b/,
      /\.src\s*=/,
      /\.href\s*=/,
      /\blocation\s*=/,
    ];
    for (const sink of htmlSinks) expect(APPROVAL_PAGE_SCRIPT).not.toMatch(sink);
  });

  const SECRET = "cl_apsec_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
  const MARKUP = `<img src=x onerror="alert(1)">`;

  const content = {
    sendApproval: {
      id: "apr_1",
      workflowId: "welcome",
      version: 2,
      reentryPolicy: "no-while-active",
      status: "pending",
      expiresAt: Date.UTC(2026, 10, 16),
    },
    workflow: { id: "welcome", name: `${MARKUP}Welcome` },
    definition: {
      trigger: { type: "event", event: "signup" },
      goal: "a top-level field the page does not name",
      steps: [
        { id: "wait", type: "delay", duration: "P1D" },
        {
          id: "mail",
          type: "send_email",
          from: "team@example.test",
          subject: `${MARKUP}Hi`,
          body: `Hello\n${MARKUP}`,
          replyTo: "a field the page does not name",
        },
      ],
    },
  };

  /** Runs the script against a minimal DOM and a recording fetch, as a browser would on the link. */
  type Answer = { status: number; body: unknown } | "network error";
  /** Answers per endpoint (`view`, `decision`); a list answers successive requests in turn. */
  async function runPage(hash: string, answers: Record<string, Answer | Answer[]>) {
    const elements = new Map<string, FakeElement>();
    const document = {
      getElementById: (id: string) => {
        if (!elements.has(id)) elements.set(id, new FakeElement(id));
        return elements.get(id)!;
      },
      createElement: (tag: string) => new FakeElement(tag),
    };
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetch = async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      const kind = url.split("/").pop()!;
      const answered = answers[kind] ?? { status: 500, body: null };
      const answer = Array.isArray(answered) ? answered.shift()! : answered;
      if (answer === "network error") throw new TypeError("Failed to fetch");
      return { status: answer.status, json: async () => answer.body };
    };
    const location = { pathname: "/approvals/prj_1/apl_1", hash, search: "" };
    // The script is served as a file and runs with the page's globals.
    new Function("document", "location", "fetch", APPROVAL_PAGE_SCRIPT)(document, location, fetch);
    await settle();
    const shownText = () => [...elements.values()].map((e) => e.allText()).join("\n");
    return { element: document.getElementById, requests, shownText };
  }

  it("shows the schedule and audience eligibility without a recipient limit", async () => {
    const page = await runPage(`#${SECRET}`, {
      view: {
        status: 200,
        body: {
          ...content,
          definition: {
            ...content.definition,
            trigger: { type: "once", at: "2027-01-15T09:00", timezone: "Asia/Tokyo" },
          },
          schedule: { audience: "Japan subscribers" },
        },
      },
    });
    expect(page.shownText()).toContain("Japan subscribers");
    expect(page.shownText()).toContain("Eligibility is checked at the scheduled time.");
    expect(page.shownText()).not.toMatch(/undefined|nobody receives this email/i);
  });

  it("posts the fragment's secret only in request bodies, to same-origin paths", async () => {
    const page = await runPage(`#${SECRET}`, {
      view: { status: 200, body: content },
      decision: { status: 200, body: { sendApproval: { status: "approved" } } },
    });
    page.element("approve").click();
    await settle();
    expect(page.requests.map((r) => [r.url, r.init.method])).toEqual([
      ["/approvals/prj_1/apl_1/view", "POST"],
      ["/approvals/prj_1/apl_1/decision", "POST"],
    ]);
    expect(page.requests.map((r) => JSON.parse(r.init.body as string))).toEqual([
      { secret: SECRET },
      { secret: SECRET, decision: "approve" },
    ]);
    for (const { url, init } of page.requests) {
      expect(url).not.toContain(SECRET);
      expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    }
    expect(page.element("status").textContent).toMatch(/approved/i);
  });

  it("shows the content as text, markup included, and the buttons only once it loaded", async () => {
    const page = await runPage(`#${SECRET}`, { view: { status: 200, body: content } });
    expect(page.element("approval").hidden).toBe(false);
    const text = page.shownText();
    for (const shown of [
      `${MARKUP}Welcome`,
      "team@example.test",
      `${MARKUP}Hi`,
      `Hello\n${MARKUP}`,
      "signup",
      "P1D",
      "no-while-active",
      "a field the page does not name",
      "a top-level field the page does not name",
    ]) {
      expect(text).toContain(shown);
    }
    expect(page.element("other-heading").hidden).toBe(false);
  });

  // ADR 0054: the HTML part is shown as its source, as text, beside the body.
  it("shows a send step's html as source text under its own label", async () => {
    const html = `<p style="color: red">Hello</p>\n${MARKUP}`;
    const [wait, mail] = content.definition.steps;
    const page = await runPage(`#${SECRET}`, {
      view: {
        status: 200,
        body: {
          ...content,
          definition: { ...content.definition, steps: [wait, { ...mail, html }] },
        },
      },
    });
    const text = page.shownText();
    expect(text).toContain("HTML body");
    expect(text).toContain(html);
    // Shown as a named field, not among the fields the page does not name.
    expect(text).not.toContain('"html"');
  });

  it("shows the html's invisible and bidi characters as code points, keeping its lines", async () => {
    const [wait, mail] = content.definition.steps;
    const html =
      '<a href="https://good.example.test/\u202etxt.exe">Go</a>\n<p>a\u200bb\u00a0c\u2800d\tz</p>';
    const page = await runPage(`#${SECRET}`, {
      view: {
        status: 200,
        body: {
          ...content,
          definition: { ...content.definition, steps: [wait, { ...mail, html }] },
        },
      },
    });
    expect(page.shownText()).toContain(
      '<a href="https://good.example.test/⟨U+202E⟩txt.exe">Go</a>\n<p>a⟨U+200B⟩b⟨U+00A0⟩c⟨U+2800⟩d\tz</p>',
    );
  });

  it("shows no HTML body for a text-only send step", async () => {
    const page = await runPage(`#${SECRET}`, { view: { status: 200, body: content } });
    expect(page.shownText()).not.toContain("HTML body");
  });

  it("shows why a link cannot decide, and makes no request without a secret", async () => {
    const refused = await runPage(`#${SECRET}`, {
      view: {
        status: 409,
        body: { error: { code: "conflict", message: "…", reason: "superseded" } },
      },
    });
    expect(refused.element("approval").hidden).not.toBe(false);
    expect(refused.element("status").textContent).toMatch(/newer version/i);

    const notFound = await runPage(`#${SECRET}`, {
      view: { status: 404, body: { error: { code: "not_found", message: "…" } } },
    });
    expect(notFound.element("status").textContent).toMatch(/not valid/i);

    const empty = await runPage("", {});
    expect(empty.requests).toEqual([]);
    expect(empty.element("status").textContent).toMatch(/incomplete/i);
  });

  it("has text for every reason core refuses with, and a refusal text for any other", async () => {
    for (const reason of SEND_APPROVAL_REFUSALS) {
      const page = await runPage(`#${SECRET}`, {
        view: { status: 409, body: { error: { code: "conflict", message: "…", reason } } },
      });
      expect(page.element("status").textContent).toBe(REFUSAL_TEXT[reason]);
    }
    for (const reason of ["a_reason_added_later", "toString", undefined]) {
      const page = await runPage(`#${SECRET}`, {
        view: { status: 409, body: { error: { code: "conflict", message: "…", reason } } },
      });
      expect(page.element("status").textContent).toBe("This approval can no longer be decided.");
    }
  });

  it("does not stay on Loading when the view fails or its content cannot be shown", async () => {
    for (const view of ["network error", { status: 200, body: { unexpected: true } }] as const) {
      const page = await runPage(`#${SECRET}`, { view });
      expect(page.element("status").textContent).toMatch(/something went wrong/i);
    }
  });

  it("re-enables the buttons after sender_not_verified, so the approval can be declined", async () => {
    const page = await runPage(`#${SECRET}`, {
      view: { status: 200, body: content },
      decision: [
        {
          status: 409,
          body: { error: { code: "conflict", message: "…", reason: "sender_not_verified" } },
        },
        { status: 200, body: { sendApproval: { status: "declined" } } },
      ],
    });
    page.element("approve").click();
    await settle();
    expect(page.element("approve").disabled).toBe(false);
    expect(page.element("decline").disabled).toBe(false);
    page.element("decline").click();
    await settle();
    expect(page.requests.map((r) => JSON.parse(r.init.body as string).decision)).toEqual([
      undefined,
      "approve",
      "decline",
    ]);
    expect(page.element("status").textContent).toMatch(/declined/i);
  });

  it("reports a failed decision and keeps the buttons disabled, unless the sender was unverified", async () => {
    const failures: Array<[Answer, RegExp]> = [
      ["network error", /something went wrong/i],
      [
        { status: 500, body: { error: { code: "internal", message: "…" } } },
        /something went wrong/i,
      ],
      [
        {
          status: 409,
          body: { error: { code: "conflict", message: "…", reason: "approver_removed" } },
        },
        /no longer one of the links/i,
      ],
    ];
    for (const [decision, shown] of failures) {
      const page = await runPage(`#${SECRET}`, { view: { status: 200, body: content }, decision });
      page.element("approve").click();
      await settle();
      expect(page.element("status").textContent).toMatch(shown);
      expect(page.element("approve").disabled).toBe(true);
      expect(page.element("decline").disabled).toBe(true);
    }
  });

  it("shows a refused decision's reason, such as an unverified sender", async () => {
    const page = await runPage(`#${SECRET}`, {
      view: { status: 200, body: content },
      decision: {
        status: 409,
        body: { error: { code: "conflict", message: "…", reason: "sender_not_verified" } },
      },
    });
    page.element("approve").click();
    await settle();
    expect(page.element("status").textContent).toMatch(/sending domain/i);
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The DOM the script may use: text, `hidden`, `disabled`, children, and click listeners. Any HTML sink throws. */
class FakeElement {
  textContent = "";
  hidden: boolean | undefined;
  disabled = false;
  readonly children: FakeElement[] = [];
  private readonly listeners: Array<() => void> = [];
  constructor(readonly name: string) {}
  append(...nodes: FakeElement[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeElement[]) {
    this.children.splice(0, this.children.length, ...nodes);
  }
  addEventListener(type: string, listener: () => void) {
    if (type === "click") this.listeners.push(listener);
  }
  click() {
    for (const listener of this.listeners) listener();
  }
  set innerHTML(_: string) {
    throw new Error("innerHTML assigned");
  }
  allText(): string {
    return [this.textContent, ...this.children.map((c) => c.allText())].join("\n");
  }
}

describe("responses under /approvals", () => {
  it("serve a page that heads the fields it does not name", async () => {
    const response = await createHttpApp({} as ActionDeps, { actions: [] }).request(
      "/approvals/prj_1/apl_1",
    );
    expect(await response.text()).toContain('<h3 id="other-heading" hidden>Other fields</h3>');
  });

  it("carry the security headers even when a handler fails", async () => {
    const failing = defineEndpointAction({
      kind: "endpoint",
      name: "probes.failApproval",
      description: "An approval endpoint that fails.",
      method: "POST",
      path: "/approvals/:projectId/:linkId/probe",
      auth: "approval_link",
      handler: () => Promise.reject(new Error("boom")),
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await createHttpApp({} as ActionDeps, { actions: [failing] }).request(
      "/approvals/prj_1/apl_1/probe",
      { method: "POST" },
    );
    expect(response.status).toBe(500);
    for (const [name, value] of Object.entries(APPROVAL_SECURITY_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
  });
});
