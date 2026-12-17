// SPDX-License-Identifier: AGPL-3.0-only
import { approvalDecision } from "@customer-lite/core/testing";
import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activate,
  api,
  callAction,
  confirmedAction,
  postJson,
  seedIsolationFixture,
  type Surface,
} from "./fixture";

// Send approval by a human (ADR 0033) on what the Worker serves: a sending
// version goes live only through a decision posted with a link's secret, which
// no API key or MCP tool can make.

afterEach(() => vi.restoreAllMocks());

const welcome = {
  name: "Welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hi" },
    ],
  },
};

describe.each<Surface>(["rest", "mcp"])("send approvals over %s", (surface) => {
  it("leaves a sending workflow unchanged and returns the same pending approval each time", async () => {
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    await callAction(surface, p1, "workflows.upsert", { id: "welcome", ...welcome });
    const first = await confirmedAction(surface, p1, "workflows.activate", { id: "welcome" });
    expect(first).toMatchObject({
      ok: true,
      body: {
        status: "draft",
        liveVersion: null,
        activationEpoch: 0,
        sendApproval: { workflowId: "welcome", version: 1, status: "pending" },
        approvalLink: expect.stringMatching(
          new RegExp(
            `^https://api\\.test/approvals/${p1.projectId}/apl_[0-9a-f]+#cl_apsec_[\\w-]{43}$`,
          ),
        ),
      },
    });
    const again = await confirmedAction(surface, p1, "workflows.activate", { id: "welcome" });
    expect(again.body.sendApproval).toEqual(first.body.sendApproval);
    expect(again.body.approvalLink).not.toBe(first.body.approvalLink);
    const read = await callAction(surface, p1, "sendApprovals.get", {
      id: first.body.sendApproval.id,
    });
    expect(read).toEqual({ ok: true, body: first.body.sendApproval });

    // Only the newest link decides; then the workflow is live.
    const stale = approvalDecision(first.body.approvalLink);
    expect((await postJson(stale.path, stale.body)).status).toBe(404);
    const fresh = approvalDecision(again.body.approvalLink);
    expect(await postJson(fresh.path, fresh.body)).toMatchObject({
      status: 200,
      body: { sendApproval: { status: "approved", decidedBy: "caller" } },
    });
    expect(
      await confirmedAction(surface, p1, "workflows.activate", { id: "welcome" }),
    ).toMatchObject({
      ok: true,
      body: { status: "active", liveVersion: 1, sendApproval: null },
    });
  });
});

describe.each<Surface>(["rest", "mcp"])("the sender check at approval over %s", (surface) => {
  const mailFrom = (from: string) => ({
    ...welcome,
    definition: {
      ...welcome.definition,
      steps: [{ ...welcome.definition.steps[0]!, from }],
    },
  });

  it("refuses a version whose from domain is not verified, and creates no approval", async () => {
    // Each workspace of the fixture has example.test verified, and nothing else.
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    await callAction(surface, p1, "workflows.upsert", {
      id: "elsewhere",
      ...mailFrom("team@other.test"),
    });
    const refused = await confirmedAction(surface, p1, "workflows.activate", { id: "elsewhere" });
    expect(refused).toEqual({
      ok: false,
      body: {
        error: {
          code: "sender_not_verified",
          message:
            'send step "mail": the from domain is not a verified sending domain of this workspace',
        },
      },
    });
    // Nothing changed: the workflow is still a draft with no live version.
    expect(
      await callAction(surface, p1, "workflows.upsert", {
        id: "elsewhere",
        ...mailFrom("team@other.test"),
      }),
    ).toMatchObject({ ok: true, body: { status: "draft", liveVersion: null, latestVersion: 1 } });
  });

  it("saves the from domain normalized and lets it request its approval", async () => {
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    const saved = await callAction(surface, p1, "workflows.upsert", {
      id: "welcome",
      ...mailFrom("team@EXAMPLE.test."),
    });
    expect(saved.body.definition.steps[0].from).toBe("team@example.test");
    expect(
      await confirmedAction(surface, p1, "workflows.activate", { id: "welcome" }),
    ).toMatchObject({
      ok: true,
      body: { sendApproval: { status: "pending" } },
    });
  });
});

describe("the decision endpoint", () => {
  it("decides nothing for an API key: the key is ignored and the secret is required", async () => {
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    await api(p1, "PUT", "/api/workflows/welcome", welcome);
    const requested = await activate(p1, "welcome");
    const { path } = approvalDecision(requested.body.approvalLink);
    const withKey = await SELF.fetch(`https://api.test${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${p1.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    });
    expect(withKey.status).toBe(400);
    expect(
      (await api(p1, "GET", `/api/send-approvals/${requested.body.sendApproval.id}`)).body,
    ).toMatchObject({ status: "pending" });
  });

  it("carries the secret only in the link's fragment and the POST body, and logs no secret", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    await api(p1, "PUT", "/api/workflows/welcome", welcome);
    const requested = await activate(p1, "welcome");
    const link: string = requested.body.approvalLink;
    const secret = link.split("#")[1]!;
    const { path, body } = approvalDecision(link);
    expect(path).not.toContain(secret);
    expect(new URL(link).pathname + new URL(link).search).not.toContain(secret);

    const decided = await postJson(path, body);
    const reads = [
      await api(p1, "GET", `/api/send-approvals/${requested.body.sendApproval.id}`),
      await callAction("mcp", p1, "sendApprovals.get", { id: requested.body.sendApproval.id }),
      decided,
      await postJson(path, body),
      await activate(p1, "welcome"),
    ];
    for (const read of reads) expect(JSON.stringify(read.body)).not.toContain(secret);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });
});
