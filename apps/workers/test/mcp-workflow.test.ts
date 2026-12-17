// SPDX-License-Identifier: AGPL-3.0-only
import { apiActions, mcpToolName } from "@customer-lite/core";
import { workflowGraphExample } from "@customer-lite/core/testing";
import { describe, expect, it, vi } from "vitest";
import {
  activate,
  api,
  callAction,
  callTool,
  confirmedAction,
  DAY_MS,
  mcp,
  passTime,
  seedIsolationFixture,
  signupWorkflow,
} from "./fixture";

// The first validation milestone, entirely through MCP JSON-RPC: an AI
// assistant creates the walking-skeleton workflow, activates it, sends the
// event, and reads the delivery result back (docs/architecture.md).

describe("walking skeleton through MCP", () => {
  it("initialize → tools → workflow → event → delay → email → delivery result", async () => {
    const { p1 } = await seedIsolationFixture();

    const init = await mcp(p1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "walking-skeleton-test", version: "0.0.0" },
    });
    expect(init.body.result).toMatchObject({
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "customer-lite" },
    });
    expect(
      (await mcp(p1, "notifications/initialized", undefined, { notification: true })).status,
    ).toBe(202);
    const listed = await mcp(p1, "tools/list");
    expect(listed.body.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(
      apiActions.map(mcpToolName).sort(),
    );
    // It can start real mail, so a client that honours annotations asks the user (ADR 0044).
    expect(
      listed.body.result.tools.find((t: { name: string }) => t.name === "workflows_activate")
        .annotations,
    ).toEqual({ readOnlyHint: false, idempotentHint: false, destructiveHint: true });

    const saved = await callTool(p1, "workflows_upsert", {
      id: "trial-welcome",
      ...signupWorkflow,
    });
    expect(saved.structuredContent).toMatchObject({ status: "draft", latestVersion: 1 });
    // With send approval off, the default (ADR 0060), the confirmed call makes it live.
    const activated = await confirmedAction("mcp", p1, "workflows.activate", {
      id: "trial-welcome",
    });
    expect(activated.body).toMatchObject({
      status: "active",
      liveVersion: 1,
      activationEpoch: 1,
      sendApproval: null,
    });
    const customer = await callTool(p1, "customers_upsert", {
      id: "ada",
      email: "ada@example.test",
      attributes: { plan: "trial" },
    });
    expect(customer.isError).toBeUndefined();

    const event = await callTool(p1, "events_track", {
      customerId: "ada",
      name: "signup",
      idempotencyKey: "signup-ada",
    });
    expect(event.structuredContent).toMatchObject({ duplicate: false });
    expect((await callTool(p1, "messages_list", { customerId: "ada" })).structuredContent).toEqual({
      messages: [],
      nextCursor: null,
    });

    await passTime(p1, DAY_MS + 1_000);

    let messageId = "";
    await vi.waitFor(
      async () => {
        const { structuredContent } = await callTool(p1, "messages_list", { customerId: "ada" });
        expect(structuredContent.messages).toEqual([
          expect.objectContaining({
            state: "accepted",
            deliveryStatus: "delivered",
            attemptCount: 1,
          }),
        ]);
        messageId = structuredContent.messages[0].id;
      },
      { timeout: 10_000, interval: 50 },
    );

    const message = await callTool(p1, "messages_get", { id: messageId });
    expect(message.structuredContent).toMatchObject({
      state: "accepted",
      deliveryStatus: "delivered",
    });
    expect(message.structuredContent.runLog.map((e: { outcome: string }) => e.outcome)).toEqual([
      "started",
      "waiting:delay",
      "completed",
      "completed:condition_met",
      "queued",
      "completed",
      "sending",
      "accepted",
    ]);
    // The text content carries the same JSON, for clients that ignore structured content.
    expect(JSON.parse(message.content[0].text)).toEqual(message.structuredContent);
    await vi.waitFor(async () =>
      expect((await callTool(p1, "metrics_get", {})).structuredContent).toMatchObject({
        billableEmails: 1,
        delivered: 1,
      }),
    );
  });

  it("explains an invalid workflow definition with the path and problem of each field", async () => {
    const { p1 } = await seedIsolationFixture();
    const broken = {
      id: "broken",
      name: "Broken",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [
          { id: "wait", type: "delay", seconds: -5 },
          { id: "welcome", type: "send_email", from: "not-an-email", subject: "Hi", body: "Hello" },
          { id: "jump", type: "teleport" },
        ],
      },
    };

    const result = await callTool(p1, "workflows_upsert", broken);
    expect(result.isError).toBe(true);
    const body = JSON.parse(result.content[0].text);
    expect(body).toEqual({
      error: {
        code: "validation_error",
        message: "invalid input",
        issues: [
          { path: "definition.steps.0.seconds", message: "Too small: expected number to be >0" },
          { path: "definition.steps.1.from", message: "Invalid email address" },
          {
            path: "definition.steps.2.type",
            message:
              "Invalid discriminator value. Expected 'delay' | 'condition' | 'send_email' | 'exit' | 'if_else'",
          },
        ],
      },
    });

    // REST refuses the same input with the same body, and nothing was saved.
    const rest = await api(p1, "PUT", "/api/workflows/broken", {
      name: broken.name,
      definition: broken.definition,
    });
    expect(rest).toEqual({ status: 400, body });
    const activate = await callTool(p1, "workflows_activate", { id: "broken" });
    expect(JSON.parse(activate.content[0].text).error.code).toBe("not_found");
  });

  it("reads back an example of every step type, after storage, on both surfaces", async () => {
    const { p1 } = await seedIsolationFixture();
    const definition = workflowGraphExample;

    const saved = await callTool(p1, "workflows_upsert", {
      id: "every-step",
      name: "Every step",
      definition,
    });
    expect(saved.structuredContent.definition).toEqual(definition);
    // Activation reads the stored version back.
    const activated = await activate(p1, "every-step");
    expect(activated.status).toBe(200);
    expect(activated.body.definition).toEqual(definition);
  });

  it("enqueues only the email on the matching If / Else path", async () => {
    const { p1 } = await seedIsolationFixture();
    const saved = await callTool(p1, "workflows_upsert", {
      id: "first-run-branch",
      name: "First run branch",
      definition: {
        trigger: { type: "event", event: "branch.test" },
        steps: [
          {
            id: "choose",
            type: "if_else",
            match: "all",
            conditions: [
              { source: "attribute", attribute: "plan", operator: "equals", value: "pro" },
            ],
          },
          {
            id: "guide",
            type: "send_email",
            from: "team@example.test",
            subject: "Guide",
            body: "Hi",
          },
          {
            id: "nudge",
            type: "send_email",
            from: "team@example.test",
            subject: "Nudge",
            body: "Hi",
          },
        ],
        graph: {
          version: 1,
          entryStepId: "choose",
          transitions: {
            choose: { yes: "guide", no: "nudge" },
            guide: { next: null },
            nudge: { next: null },
          },
        },
      },
    });
    expect(saved.structuredContent.status).toBe("draft");
    const activated = await confirmedAction("mcp", p1, "workflows.activate", {
      id: "first-run-branch",
    });
    expect(activated.body).toMatchObject({ status: "active", liveVersion: 1 });
    for (const [plan, stepId] of [
      ["pro", "guide"],
      ["trial", "nudge"],
    ] as const) {
      const customerId = `branch-${plan}`;
      await callTool(p1, "customers_upsert", {
        id: customerId,
        email: `${customerId}@example.test`,
        attributes: { plan },
      });
      const event = {
        customerId,
        name: "branch.test",
        idempotencyKey: customerId,
      };
      const initial = await callTool(p1, "events_track", event);
      expect(initial.isError).not.toBe(true);
      const replay = await callTool(p1, "events_track", event);
      expect(replay.isError).not.toBe(true);
      const messages = await callTool(p1, "messages_list", { customerId });
      expect(messages.structuredContent.messages).toEqual([
        expect.objectContaining({ workflowId: "first-run-branch", stepId }),
      ]);
    }
  });

  it.each(["rest", "mcp"] as const)(
    "requires confirmation and workspace approval when only No can send, through %s",
    async (surface) => {
      const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
      const id = "no-branch-sends";
      const saved = await callAction(surface, p1, "workflows.upsert", {
        id,
        name: "No branch sends",
        definition: {
          trigger: { type: "event", event: "branch.test" },
          steps: [
            {
              id: "choose",
              type: "if_else",
              match: "any",
              conditions: [{ source: "attribute", attribute: "plan", operator: "exists" }],
            },
            {
              id: "nudge",
              type: "send_email",
              from: "team@example.test",
              subject: "Choose a plan",
              body: "Hello",
            },
          ],
          graph: {
            version: 1,
            entryStepId: "choose",
            transitions: { choose: { yes: null, no: "nudge" }, nudge: { next: null } },
          },
        },
      });
      expect(saved).toMatchObject({ ok: true, body: { status: "draft" } });
      const first = await callAction(surface, p1, "workflows.activate", { id });
      expect(first).toMatchObject({
        ok: true,
        body: {
          status: "confirmation_required",
          preview: {
            sends: [
              {
                subject: "Choose a plan",
                body: "Hello",
                branchPath: [{ stepId: "choose", branch: "no" }],
              },
            ],
          },
        },
      });
      const confirmation = first.body.confirmation.token;
      const done = await callAction(surface, p1, "workflows.activate", { id, confirmation });
      expect(done).toMatchObject({
        ok: true,
        body: {
          status: "done",
          result: { status: "draft", liveVersion: null, sendApproval: { status: "pending" } },
        },
      });
    },
  );

  it("sets a workflow's tracking on both surfaces without a new version, and answers not_found for a missing one", async () => {
    const { p1 } = await seedIsolationFixture();
    const saved = await callTool(p1, "workflows_upsert", {
      id: "quiet",
      name: "Quiet",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [{ id: "wait", type: "delay", seconds: 60 }],
      },
    });
    expect(saved.structuredContent.tracking).toEqual({ opens: true, clicks: true });

    const byTool = await callTool(p1, "workflows_setTracking", {
      id: "quiet",
      opens: false,
      clicks: true,
    });
    expect(byTool.structuredContent).toEqual({
      workflowId: "quiet",
      tracking: { opens: false, clicks: true },
    });
    const byRest = await api(p1, "PUT", "/api/workflows/quiet/tracking", {
      opens: false,
      clicks: false,
    });
    expect(byRest).toMatchObject({
      status: 200,
      body: { workflowId: "quiet", tracking: { opens: false, clicks: false } },
    });
    const read = await api(p1, "GET", "/api/workflows/quiet");
    expect(read.body).toMatchObject({
      latestVersion: 1,
      tracking: { opens: false, clicks: false },
    });

    const missing = await callTool(p1, "workflows_setTracking", {
      id: "nope",
      opens: false,
      clicks: false,
    });
    expect(JSON.parse(missing.content[0].text).error.code).toBe("not_found");
    const restMissing = await api(p1, "PUT", "/api/workflows/nope/tracking", {
      opens: false,
      clicks: false,
    });
    expect(restMissing.status).toBe(404);
  });
});
