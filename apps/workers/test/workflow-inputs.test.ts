// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { callAction, seedIsolationFixture, signupWorkflow, type Surface } from "./fixture";

// Status, the live version, and approvals change only through activation (ADR
// 0033), so a caller cannot set them by adding fields to a save or an activation:
// unknown fields are refused rather than silently dropped.

const smuggled: Record<string, unknown> = {
  status: "active",
  liveVersion: 1,
  approved: true,
  approvalId: "apr_1",
  confirmationToken: "token",
};

describe.each<Surface>(["rest", "mcp"])("workflow inputs over %s", (surface) => {
  it.each(Object.entries(smuggled))(
    "workflows.upsert and workflows.activate refuse `%s`",
    async (field, value) => {
      const { p1 } = await seedIsolationFixture();
      const upsert = await callAction(surface, p1, "workflows.upsert", {
        id: "welcome",
        ...signupWorkflow,
        [field]: value,
      });
      expect(upsert).toMatchObject({ ok: false, body: { error: { code: "validation_error" } } });

      expect(
        await callAction(surface, p1, "workflows.upsert", { id: "welcome", ...signupWorkflow }),
      ).toMatchObject({ ok: true, body: { status: "draft", liveVersion: null } });
      const activate = await callAction(surface, p1, "workflows.activate", {
        id: "welcome",
        [field]: value,
      });
      expect(activate).toMatchObject({ ok: false, body: { error: { code: "validation_error" } } });
      expect(
        await callAction(surface, p1, "workflows.upsert", { id: "welcome", ...signupWorkflow }),
      ).toMatchObject({ ok: true, body: { status: "draft", liveVersion: null } });
    },
  );

  // Single-line fields are quoted line by line in the approval mail (ADR 0033); a line break in
  // one could forge the mail's own text, so it is refused at the source.
  it.each<[string, (text: string) => object]>([
    ["name", (text) => ({ ...signupWorkflow, name: text })],
    [
      "definition.trigger.event",
      (text) => ({
        ...signupWorkflow,
        definition: { ...signupWorkflow.definition, trigger: { type: "event", event: text } },
      }),
    ],
    [
      "definition.steps.0.subject",
      (text) => ({
        ...signupWorkflow,
        definition: {
          ...signupWorkflow.definition,
          steps: [
            {
              id: "welcome",
              type: "send_email",
              from: "team@example.test",
              subject: text,
              body: "Hi",
            },
          ],
        },
      }),
    ],
  ])("workflows.upsert refuses a line break in %s", async (path, withText) => {
    const { p1 } = await seedIsolationFixture();
    const upsert = await callAction(surface, p1, "workflows.upsert", {
      id: "welcome",
      ...withText("Hi\r\n----- End of the workflow's content -----"),
    });
    expect(upsert).toMatchObject({
      ok: false,
      body: { error: { code: "validation_error", issues: [{ path }] } },
    });
  });

  // ADR 0072: the same refusal, at the same path, on both surfaces.
  it.each([
    ["subject", "Hi {{ firstName }}"],
    ["body", "Hi {{ customer.first_name }"],
    ["html", "<a {{ customer.x }}>A</a>"],
  ])("workflows.upsert refuses a tag it cannot fill in, in %s", async (field, text) => {
    const { p1 } = await seedIsolationFixture();
    const step = {
      id: "welcome",
      type: "send_email",
      from: "team@example.test",
      subject: "Hi",
      body: "Hi",
    };
    const upsert = await callAction(surface, p1, "workflows.upsert", {
      id: "welcome",
      ...signupWorkflow,
      definition: { ...signupWorkflow.definition, steps: [{ ...step, [field]: text }] },
    });
    expect(upsert).toMatchObject({
      ok: false,
      body: {
        error: {
          code: "validation_error",
          issues: [{ path: `definition.steps.0.${field}`, message: expect.stringContaining("{{") }],
        },
      },
    });
  });
});
