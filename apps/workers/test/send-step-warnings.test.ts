// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { callAction, seedIsolationFixture, type Surface } from "./fixture";

// A send step whose HTML is in the text `body`, or whose tracking cannot happen without an `html`,
// or that has template syntax, is saved with warnings, and its activation preview carries them
// (ADR 0054, amendments of 2026-11-24): the same on REST and MCP.

const markup = '<p>Hi <a href="https://x.example">x</a></p>';

const workflow = (step: Record<string, unknown>) => ({
  id: "welcome",
  name: "Welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      {
        id: "mail",
        type: "send_email",
        from: "team@example.test",
        subject: "Hi",
        body: markup,
        ...step,
      },
    ],
  },
});

const both = [
  { stepId: "mail", code: "body_looks_like_html" },
  { stepId: "mail", code: "tracking_needs_html" },
];

async function saveAndPreview(surface: Surface, step: Record<string, unknown>) {
  const { p1 } = await seedIsolationFixture();
  const saved = await callAction(surface, p1, "workflows.upsert", workflow(step));
  const preview = await callAction(surface, p1, "workflows.activate", { id: "welcome" });
  return { saved, preview };
}

describe.each<Surface>(["rest", "mcp"])("send step warnings over %s", (surface) => {
  it("warns of HTML in the body and of tracking without html, on save and in the preview", async () => {
    const { saved, preview } = await saveAndPreview(surface, {});
    expect(saved).toMatchObject({ ok: true, body: { id: "welcome", latestVersion: 1 } });
    expect(saved.body.warnings).toEqual(both);
    expect(preview).toMatchObject({ ok: true, body: { status: "confirmation_required" } });
    expect(preview.body.preview.warnings).toEqual(["body_looks_like_html", "tracking_needs_html"]);
    expect(preview.body.preview.sends).toEqual([
      expect.objectContaining({
        stepId: "mail",
        warnings: ["body_looks_like_html", "tracking_needs_html"],
      }),
    ]);
  });

  it("warns of neither when the step has an html", async () => {
    const { saved, preview } = await saveAndPreview(surface, { html: markup });
    expect(saved.body.warnings).toEqual([]);
    expect(preview.body.preview.warnings).toEqual([]);
    expect(preview.body.preview.sends[0].warnings).toEqual([]);
  });

  it("warns of a {% %} tag, which is sent as written, also when the step has an html", async () => {
    const { saved, preview } = await saveAndPreview(surface, {
      subject: "Hi {{ customer.first_name }}",
      html: "<p>{% if plan %}Pro{% endif %}</p>",
    });
    expect(saved).toMatchObject({ ok: true, body: { latestVersion: 1 } });
    expect(saved.body.warnings).toEqual([
      { stepId: "mail", code: "template_syntax_sent_as_written" },
    ]);
    expect(preview).toMatchObject({ ok: true, body: { status: "confirmation_required" } });
    expect(preview.body.preview.warnings).toEqual(["template_syntax_sent_as_written"]);
    expect(preview.body.preview.sends[0].warnings).toEqual(["template_syntax_sent_as_written"]);
  });

  it("does not warn of tracking once the workflow turns it off", async () => {
    const { p1 } = await seedIsolationFixture();
    await callAction(surface, p1, "workflows.upsert", workflow({}));
    const set = await callAction(surface, p1, "workflows.setTracking", {
      id: "welcome",
      opens: false,
      clicks: false,
    });
    expect(set).toMatchObject({ ok: true });
    // A save of the same definition writes nothing, and still answers with the warnings.
    const again = await callAction(surface, p1, "workflows.upsert", workflow({}));
    expect(again.body.warnings).toEqual([{ stepId: "mail", code: "body_looks_like_html" }]);
    const preview = await callAction(surface, p1, "workflows.activate", { id: "welcome" });
    expect(preview.body.preview.warnings).toEqual(["body_looks_like_html"]);
  });

  it("confirms a preview after tracking changed, since its warnings are not bound", async () => {
    const { p1 } = await seedIsolationFixture();
    await callAction(surface, p1, "workflows.upsert", workflow({}));
    const preview = await callAction(surface, p1, "workflows.activate", { id: "welcome" });
    expect(preview.body.preview.warnings).toContain("tracking_needs_html");
    await callAction(surface, p1, "workflows.setTracking", {
      id: "welcome",
      opens: false,
      clicks: false,
    });
    const confirmed = await callAction(surface, p1, "workflows.activate", {
      id: "welcome",
      confirmation: preview.body.confirmation.token,
    });
    expect(confirmed).toMatchObject({ ok: true, body: { status: "done" } });
  });
});

describe("send step warnings parity", () => {
  it("answers the same warnings on REST and MCP", async () => {
    const rest = await saveAndPreview("rest", {});
    const mcp = await saveAndPreview("mcp", {});
    expect(mcp.saved.body.warnings).toEqual(rest.saved.body.warnings);
    expect(mcp.preview.body.preview.warnings).toEqual(rest.preview.body.preview.warnings);
    expect(mcp.preview.body.preview.sends).toEqual(rest.preview.body.preview.sends);
  });
});
