// SPDX-License-Identifier: AGPL-3.0-only
import {
  buildFakeWebhook,
  fakeProviderEvent,
  fakeProviderMessageId,
} from "@customer-lite/adapter-email-fake";
import { approvalView } from "@customer-lite/core/testing";
import { systemMailTime } from "@customer-lite/core";
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  activate,
  api,
  DAY_MS,
  mcp,
  messagesOf,
  operator,
  passTime,
  postJson,
  seedIsolationFixture,
  setUpSignupFlow,
  signupWorkflow,
  waitForDelivery,
  type TestProject,
} from "./fixture";
import { applyGrantEnv, grantFor, type GrantHolder } from "./grants";
import { addMembership, asUser, signInUser, type SessionUser } from "./session";
import { clock, envOverrides, sentEmails } from "./worker";

// Closing a workspace and reopening it (ADR 0064), through what the Worker serves. p1 and p2
// share workspace A, which the operator closes; p3 is in workspace B, which stays open. Every
// credential and link of A is refused as if A did not exist, while its unsubscribe links and
// provider events still record; its store does no work of its own until A is reopened, and then
// resumes where it stopped.

let p1: TestProject;
let p3: TestProject;
let admin: SessionUser;
let grant: GrantHolder;
/** A message of p1 sent before the closure: its one-click path, and its provider message ID. */
let sent: { id: string; unsubscribePath: string; providerMessageId: string; attemptId: string };
/** A pending approval of p1's, with the link `response` delivery gave. */
let approvalLink: string;
/** The system mails the closure sent, by the stubbed Email Service binding. */
const systemMails: Array<{ to: string; subject: string; text: string }> = [];

/** The project store's armed alarm, or null when it has none. */
const alarmOf = (project: TestProject) =>
  runInDurableObject(env.PROJECTS.get(env.PROJECTS.idFromName(project.projectId)), (_, state) =>
    state.storage.getAlarm(),
  );

const closePath = () => `/operator/workspaces/${p1.workspaceId}/close`;
const reopenPath = () => `/operator/workspaces/${p1.workspaceId}/reopen`;

beforeEach(() => {
  applyGrantEnv();
  envOverrides.SYSTEM_MAIL = {
    async send(message: { to: string; subject: string; text: string }) {
      systemMails.push(message);
      return { messageId: `system-${systemMails.length}` };
    },
  } as unknown as SendEmail;
  envOverrides.SYSTEM_MAIL_FROM = "notices@system.test";
});

beforeAll(async () => {
  applyGrantEnv();
  ({ p1, p3 } = await seedIsolationFixture());
  admin = await signInUser("closing-admin");
  await addMembership(p1.workspaceId, admin.userId, "admin");
  grant = await grantFor(admin, p1);
  // A message that went out before the closure, whose recipient can still unsubscribe.
  await setUpSignupFlow(p1, "before");
  await api(p1, "POST", "/api/events", { customerId: "before", name: "signup" });
  await passTime(p1, DAY_MS + 1_000);
  await waitForDelivery(p1, "before");
  const [message] = await messagesOf(p1, "before");
  const email = sentEmails.find((s) => s.tags.messageId === message!.id)!;
  sent = {
    id: message!.id as string,
    unsubscribePath: new URL(/^<(.+)>$/.exec(email.email.headers!["List-Unsubscribe"]!)![1]!)
      .pathname,
    providerMessageId: fakeProviderMessageId(message!.attemptId as string),
    attemptId: message!.attemptId as string,
  };
  // A pending approval, once the workspace requires approval (ADR 0044).
  const required = await asUser(admin, "PUT", "/api/workspace/send-approval", {
    workspace: p1.workspaceId,
    body: { required: true },
  });
  expect(required.status).toBe(200);
  const pending = { ...signupWorkflow, name: "Pending" };
  expect((await api(p1, "PUT", "/api/workflows/pending", pending)).status).toBe(200);
  const requested = await activate(p1, "pending");
  expect(requested.body.sendApproval).toMatchObject({ status: "pending" });
  approvalLink = requested.body.approvalLink;
});

describe("a closed workspace", () => {
  it("is closed by the operator, who learns the purge date, and its admins are mailed", async () => {
    // A run waits in its delay when the workspace closes.
    await api(p1, "PUT", "/api/customers/later", {
      email: "later@example.test",
      attributes: { plan: "trial" },
    });
    expect(
      (await api(p1, "POST", "/api/events", { customerId: "later", name: "signup" })).status,
    ).toBe(200);
    const closedAt = clock.now();
    const closed = await operator("POST", closePath());
    expect(closed).toEqual({
      status: 200,
      body: {
        workspaceId: p1.workspaceId,
        version: expect.any(Number),
        projectIds: expect.arrayContaining([p1.projectId]),
        failedProjectIds: [],
        closedAt,
        purgeAfter: closedAt + 7 * DAY_MS,
        adminMail: { mailed: 1, failed: 0 },
        organizationMail: null,
      },
    });
    expect(systemMails).toEqual([
      expect.objectContaining({
        to: admin.email,
        subject: `Your workspace ${p1.workspaceId} has been closed`,
        text: expect.stringContaining(systemMailTime(closedAt + 7 * DAY_MS)),
      }),
    ]);
  });

  it("refuses its API keys on REST and MCP as unknown keys, and leaves another workspace's working", async () => {
    expect(await api(p1, "GET", "/api/customers/before")).toMatchObject({
      status: 401,
      body: { error: { code: "unauthorized" } },
    });
    expect((await mcp(p1, "tools/list")).status).toBe(401);
    expect((await api(p3, "GET", "/api/customers")).status).toBe(200);
  });

  it("refuses its admin's session as not_found, and lists the workspace no more", async () => {
    const project = await asUser(admin, "GET", "/api/customers/before", { project: p1.projectId });
    expect(project).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    const workspace = await asUser(admin, "GET", "/api/workspace/members", {
      workspace: p1.workspaceId,
    });
    expect(workspace).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    const listed = await asUser(admin, "GET", "/api/workspaces");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(p1.workspaceId);
  });

  it("refuses its OAuth grant on MCP, and its approval link as an unknown link", async () => {
    expect((await mcp(grant, "tools/list")).status).toBe(401);
    const { path, body } = approvalView(approvalLink);
    expect(await postJson(path, body)).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
  });

  it("still records a provider event and a one-click unsubscribe, which only stop mail", async () => {
    const tags = { projectId: p1.projectId, messageId: sent.id, attemptId: sent.attemptId };
    const webhook = await buildFakeWebhook(env.FAKE_EMAIL_WEBHOOK_SECRET, {
      events: [fakeProviderEvent("complaint", sent.providerMessageId, tags, clock.now())],
    });
    const events = await SELF.fetch("https://api.test/provider-events/fake", {
      method: "POST",
      headers: webhook.headers,
      body: webhook.body,
    });
    expect(await events.json()).toMatchObject({ applied: 1 });
    const unsubscribed = await SELF.fetch(`https://api.test${sent.unsubscribePath}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(unsubscribed.status).toBe(200);
  });

  it("runs no wake and leaves its alarm off: the waiting run does not advance and nothing is mailed", async () => {
    const mailsBefore = sentEmails.length;
    await passTime(p1, DAY_MS + 1_000);
    expect(sentEmails.length).toBe(mailsBefore);
    expect(await alarmOf(p1)).toBeNull();
  });

  it("is refused a reopen once its purge has started, and otherwise reopens and resumes", async () => {
    await env.CONTROL_DB.prepare("UPDATE workspaces SET purge_started_at = ? WHERE id = ?")
      .bind(clock.now(), p1.workspaceId)
      .run();
    expect(await operator("POST", reopenPath())).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect((await api(p1, "GET", "/api/customers/before")).status).toBe(401);
    // Not a state the purge leaves; cleared here only to show the reopen that is not refused.
    await env.CONTROL_DB.prepare("UPDATE workspaces SET purge_started_at = NULL WHERE id = ?")
      .bind(p1.workspaceId)
      .run();
    expect(await operator("POST", reopenPath())).toMatchObject({
      status: 200,
      body: { workspaceId: p1.workspaceId, failedProjectIds: [] },
    });
    // Everything works as before the closure, and what was recorded while closed is kept.
    expect(await api(p1, "GET", "/api/customers/before")).toMatchObject({
      status: 200,
      body: { unsubscribed: true },
    });
    expect((await mcp(grant, "tools/list")).status).toBe(200);
    // The run that waited through the closure goes on, and its mail is sent.
    expect(await alarmOf(p1)).not.toBeNull();
    await passTime(p1, 1_000);
    await waitForDelivery(p1, "later");
  });
});
