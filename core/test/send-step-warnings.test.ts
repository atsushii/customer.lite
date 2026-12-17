// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { DEFAULT_TRACKING, type WorkflowDefinition } from "../src/index";
import {
  hasTemplateTag,
  looksLikeHtml,
  sendStepWarnings,
} from "../src/workflows/send-step-warnings";

// Warnings on a send step that would not send what its author most likely meant (ADR 0054,
// amendments of 2026-11-24): HTML written into the text `body`, tracking that cannot happen
// because the step has no `html`, and a Liquid or Jinja tag such as
// `{% if %}`, which is sent as written (ADR 0072: only output tags are filled in). They never refuse a
// save.

const markup = '<p>Hi <a href="https://x.example">x</a></p>';
const none = { opens: false, clicks: false };

function definition(step: Record<string, unknown>): WorkflowDefinition {
  return {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "wait", type: "delay", seconds: 60 },
      {
        id: "welcome",
        type: "send_email",
        from: "team@example.test",
        subject: "Welcome",
        body: "Thanks for trying us.",
        ...step,
      } as WorkflowDefinition["steps"][number],
    ],
  };
}

const on = { project: DEFAULT_TRACKING, workflow: DEFAULT_TRACKING };

describe("looksLikeHtml", () => {
  it.each([
    markup,
    "<div>Hello</div>",
    "Line one<br>Line two",
    "Line one<br/>Line two",
    "Line one<br />Line two",
    "Thanks</p>",
    '<A HREF="https://x.example">x</A>',
    "<!DOCTYPE html><html><body>Hi</body></html>",
    '<img src="https://x.example/a.png" alt="">',
    "<h1>Welcome</h1>",
    '<td align=center width="50%">x</td>',
    "<section>Hi</section>",
    "<!--[if mso]><table><![endif]-->",
  ])("finds markup in %j", (text) => {
    expect(looksLikeHtml(text)).toBe(true);
  });

  it.each([
    "a < b and b > c",
    "if x<y then",
    "I <3 you",
    "Write to <team@example.test> or visit <https://x.example>",
    "Use -> and <- to move",
    "price < 10 > 5",
    "<pre-launch> list",
    "The <paragraph> tag",
    "a <a lot",
    "choose <a or b>",
    "<i am here>",
    "<b careful>",
    "<em dash>",
    "Click <link> to confirm",
    "Replace <title> here",
    "Thanks for trying us.",
  ])("finds none in %j", (text) => {
    expect(looksLikeHtml(text)).toBe(false);
  });
});

describe("hasTemplateTag", () => {
  it.each([
    "{% if customer.plan %}Pro{% endif %}",
    "{%- for item in items -%}",
    "{% if discount > 50% %}",
  ])("finds a tag in %j", (text) => {
    expect(hasTemplateTag(text)).toBe(true);
  });

  it.each([
    "Thanks for trying us.",
    'Send { "a": 1 } to the API',
    '{"user":{"id":1}}',
    "Hi {name}",
    "<style>p { color: red; } a{}</style>",
    "@media (max-width: 600px) { .col { width: 100% } }",
    "{{ unclosed and long",
    "{% unclosed",
    "50% off {%",
    "a }} b {{",
    "{{}}",
    "{{ }}",
    // Output tags are filled in, or refused by a save, so they are not sent as written.
    "Hi {{firstName}}",
    "Hi {{ customer.first_name }},",
    "{{{unescaped}}}",
    "Hello {{name | default: 'there'}}",
  ])("finds none in %j", (text) => {
    expect(hasTemplateTag(text)).toBe(false);
  });

  it("answers quickly on long input with no closing delimiter", () => {
    const text = "{{ a".repeat(50_000) + "{% a".repeat(50_000);
    const started = performance.now();
    expect(hasTemplateTag(text)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("sendStepWarnings", () => {
  it("warns of both on a step with HTML in its body, no html, and tracking on", () => {
    expect(sendStepWarnings(definition({ body: markup }), on)).toEqual([
      { stepId: "welcome", code: "body_looks_like_html" },
      { stepId: "welcome", code: "tracking_needs_html" },
    ]);
  });

  it("warns of neither when the step has an html", () => {
    expect(sendStepWarnings(definition({ body: markup, html: markup }), on)).toEqual([]);
  });

  it("warns only that tracking needs html on a plain-text step without html", () => {
    expect(sendStepWarnings(definition({}), on)).toEqual([
      { stepId: "welcome", code: "tracking_needs_html" },
    ]);
  });

  it("does not warn of tracking that is off for the step, the workflow, or the project", () => {
    const off = [
      sendStepWarnings(definition({ tracking: { opens: false, clicks: false } }), on),
      sendStepWarnings(definition({}), { project: DEFAULT_TRACKING, workflow: none }),
      sendStepWarnings(definition({}), { project: none, workflow: DEFAULT_TRACKING }),
    ];
    expect(off).toEqual([[], [], []]);
  });

  it("warns while either opens or clicks is still tracked", () => {
    for (const tracking of [{ opens: false }, { clicks: false }]) {
      expect(sendStepWarnings(definition({ tracking }), on)).toEqual([
        { stepId: "welcome", code: "tracking_needs_html" },
      ]);
    }
    expect(
      sendStepWarnings(definition({}), {
        project: { opens: true, clicks: false },
        workflow: { opens: false, clicks: true },
      }),
    ).toEqual([]);
  });

  it("warns of each send step on its own, in step order", () => {
    const two: WorkflowDefinition = {
      trigger: { type: "event", event: "signup" },
      steps: [
        { id: "first", type: "send_email", from: "a@example.test", subject: "A", body: markup },
        {
          id: "second",
          type: "send_email",
          from: "a@example.test",
          subject: "B",
          body: "Hi",
          html: markup,
        },
        { id: "third", type: "send_email", from: "a@example.test", subject: "C", body: "Hi" },
      ],
    };
    expect(sendStepWarnings(two, on)).toEqual([
      { stepId: "first", code: "body_looks_like_html" },
      { stepId: "first", code: "tracking_needs_html" },
      { stepId: "third", code: "tracking_needs_html" },
    ]);
  });

  it("warns of HTML in the body even when nothing is tracked", () => {
    expect(
      sendStepWarnings(definition({ body: markup }), { project: none, workflow: none }),
    ).toEqual([{ stepId: "welcome", code: "body_looks_like_html" }]);
  });

  it("warns of a {% %} tag in the subject, body, or html, also when the step has an html", () => {
    const steps = [
      { subject: "Hi {% if vip %}VIP{% endif %}" },
      { body: "{% for x in xs %}" },
      { html: "<p>{% if plan %}Pro{% endif %}</p>" },
    ];
    for (const step of steps) {
      expect(sendStepWarnings(definition({ html: "<p>Hi</p>", ...step }), on)).toEqual([
        { stepId: "welcome", code: "template_syntax_sent_as_written" },
      ]);
    }
  });

  it("warns once of {% %} tags in several fields, after the other codes", () => {
    expect(
      sendStepWarnings(definition({ subject: "Hi {% if a %}", body: "<p>{% endif %}</p>" }), on),
    ).toEqual([
      { stepId: "welcome", code: "body_looks_like_html" },
      { stepId: "welcome", code: "tracking_needs_html" },
      { stepId: "welcome", code: "template_syntax_sent_as_written" },
    ]);
  });

  it("does not warn of output tags, which are filled in", () => {
    const step = {
      subject: "Hi {{ customer.first_name }}",
      body: '{{ customer.first_name | default: "there" }}',
      html: '<p>{{ "{{" }} {{ event.plan }}</p>',
    };
    expect(sendStepWarnings(definition(step), on)).toEqual([]);
  });

  it("does not warn of an html whose style block has CSS braces", () => {
    const html = "<style>p { margin: 0 } a{}</style><p>Hi</p>";
    expect(sendStepWarnings(definition({ html }), on)).toEqual([]);
  });
});
