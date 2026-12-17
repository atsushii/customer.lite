// SPDX-License-Identifier: AGPL-3.0-only
import { sesEventBody, sesEventsRequest } from "@customer-lite/adapter-email-ses/testing";
import { buildFakeWebhook, fakeProviderEvent } from "@customer-lite/adapter-email-fake";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import {
  activate,
  api,
  approveWorkflow,
  callTool,
  makeLive,
  cloudModeTestEnv,
  DAY_MS,
  messagesOf,
  operator,
  passTime,
  seedIsolationFixture,
  sesTestEnv,
  signupWorkflow,
  type TestProject,
} from "./fixture";
import { inPaidOrganization } from "./paid-organization";
import { clock, envOverrides, raisedAlerts, sentEmails, sesRequests } from "./worker";

// `EMAIL_PROVIDER` selects the provider the Worker wires (B4, ADR 0034). With
// `ses`, every send goes through the SES adapter, here with a stubbed `fetch`
// that accepts each request; CI never calls AWS.

const ses = sesTestEnv;

interface SesSend {
  url: string;
  messageId: string;
  body: {
    FromEmailAddress: string;
    ConfigurationSetName: string;
    TenantName?: string;
    EmailTags: Array<{ Name: string; Value: string }>;
    Content: { Simple: { Headers?: Array<{ Name: string; Value: string }> } };
  };
}

/** The SendEmail requests made for the project's messages. */
function sesSendsOf(project: TestProject): SesSend[] {
  return (sesRequests as SesSend[]).filter((s) =>
    s.body.EmailTags.some((t) => t.Name === "project_id" && t.Value === project.projectId),
  );
}

async function postSesEvent(body: string, secret: string | null = ses.SES_EVENTS_SECRET) {
  const request = sesEventsRequest(secret, body);
  const response = await SELF.fetch("https://api.test/provider-events/ses", {
    method: "POST",
    headers: request.headers,
    body: request.body,
  });
  return { status: response.status, body: await response.json() };
}

async function setUpCustomer(project: TestProject, customerId: string) {
  const customer = await api(project, "PUT", `/api/customers/${customerId}`, {
    email: `${customerId}@example.test`,
    attributes: { plan: "trial" },
  });
  expect(customer.status).toBe(200);
}

async function signupAndWait(project: TestProject, customerId: string) {
  expect((await api(project, "POST", "/api/events", { customerId, name: "signup" })).status).toBe(
    200,
  );
  await passTime(project, DAY_MS + 1_000);
}

async function settledMessage(project: TestProject, customerId: string, expected: object) {
  let message: Record<string, unknown> | undefined;
  await vi.waitFor(
    async () => {
      [message] = await messagesOf(project, customerId);
      expect(message).toMatchObject(expected);
    },
    { timeout: 20_000, interval: 50 },
  );
  return message!;
}

describe("EMAIL_PROVIDER=ses", () => {
  it("runs the milestone flow through SES, sending only after approval where it is required", async () => {
    Object.assign(envOverrides, ses);
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    expect((await api(p1, "PUT", "/api/workflows/trial-welcome", signupWorkflow)).status).toBe(200);
    await setUpCustomer(p1, "ada");

    // Requested, not approved: the workflow stays a draft, so the event starts no run and nothing is sent.
    const requested = await activate(p1, "trial-welcome");
    expect(requested.body).toMatchObject({
      status: "draft",
      sendApproval: { status: "pending" },
    });
    await signupAndWait(p1, "ada");
    expect(await messagesOf(p1, "ada")).toEqual([]);
    expect(sesSendsOf(p1)).toEqual([]);

    await approveWorkflow(p1, "trial-welcome");
    await signupAndWait(p1, "ada");
    const message = await settledMessage(p1, "ada", { state: "accepted", deliveryStatus: null });
    const sends = sesSendsOf(p1);
    expect(sends).toHaveLength(1);
    const [send] = sends;
    expect(send!.url).toBe("https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails");
    expect(send!.body).toMatchObject({
      FromEmailAddress: "team@example.test",
      ConfigurationSetName: "cl-eu-west-1-marketing",
    });
    // A self-hosted workspace may have no provider tenant, and sends without one (ADR 0034).
    expect(send!.body.TenantName).toBeUndefined();
    const headers = send!.body.Content.Simple.Headers ?? [];
    expect(headers.find((h) => h.Name === "List-Unsubscribe")?.Value).toMatch(
      /^<https:\/\/api\.test\/u\//,
    );
    // ADR 0077: the SES message ID stays with the operator.
    expect(message).not.toHaveProperty("providerMessageId");
    expect(sentEmails.filter((s) => s.tags.projectId === p1.projectId)).toEqual([]);

    // The message's SES events arrive through the provider event endpoint.
    const report = {
      tags: {
        projectId: p1.projectId,
        messageId: message.id as string,
        attemptId: message.attemptId as string,
      },
      messageId: send!.messageId,
    };
    for (const fixture of ["send", "delivery"] as const) {
      expect(
        await postSesEvent(
          sesEventBody(fixture, { ...report, id: `${report.tags.messageId}-${fixture}` }),
        ),
      ).toEqual({ status: 200, body: { applied: 1, duplicates: 0, unmatched: 0 } });
    }
    expect((await messagesOf(p1, "ada"))[0]).toMatchObject({ deliveryStatus: "delivered" });
    expect((await api(p1, "GET", "/api/metrics")).body).toMatchObject({
      billableEmails: 1,
      delivered: 1,
    });
    expect((await postSesEvent(sesEventBody("send"), "not-the-secret")).status).toBe(401);
  }, 60_000);

  it("gives the operator endpoints the Regions the SES adapter sends through", async () => {
    Object.assign(envOverrides, ses);
    const { p1 } = await seedIsolationFixture();
    const path = `/operator/workspaces/${p1.workspaceId}/provider-tenant`;
    // SES_REGIONS of the test bindings: eu-west-1 and ap-southeast-2.
    expect(
      await operator("PUT", path, { providerTenant: "tenant-a", providerRegion: "us-east-1" }),
    ).toMatchObject({ status: 400, body: { error: { issues: [{ path: "providerRegion" }] } } });
    expect(
      (
        await operator("PUT", path, {
          providerTenant: "tenant-a",
          providerRegion: "ap-southeast-2",
        })
      ).status,
    ).toBe(200);
    expect((await api(p1, "PUT", "/api/workflows/trial-welcome", signupWorkflow)).status).toBe(200);
    await makeLive(p1, "trial-welcome");
    await setUpCustomer(p1, "bea");
    await signupAndWait(p1, "bea");
    await settledMessage(p1, "bea", { state: "accepted" });
    const [send] = sesSendsOf(p1);
    expect(send!.url).toBe("https://email.ap-southeast-2.amazonaws.com/v2/email/outbound-emails");
    expect(send!.body).toMatchObject({
      TenantName: "tenant-a",
      ConfigurationSetName: "cl-ap-southeast-2-marketing",
    });
  }, 60_000);

  it("in cloud mode, makes no provider call for a workspace whose replica has no provider tenant", async () => {
    Object.assign(envOverrides, ses);
    const { p1, p3 } = await seedIsolationFixture();
    // In cloud mode a project key reaches only an organization in a paid period (ADR 0076).
    await inPaidOrganization(p1.workspaceId, p3.workspaceId);
    expect(
      (
        await operator("PUT", `/operator/workspaces/${p3.workspaceId}/provider-tenant`, {
          providerTenant: "tenant-b",
        })
      ).status,
    ).toBe(200);
    for (const p of [p1, p3]) {
      expect((await api(p, "PUT", "/api/workflows/trial-welcome", signupWorkflow)).status).toBe(
        200,
      );
      await makeLive(p, "trial-welcome");
      await setUpCustomer(p, "cy");
    }
    // The approvals above used `response` delivery; the deliveries run in cloud mode.
    Object.assign(envOverrides, cloudModeTestEnv);
    // p3 first: the projects share the clock, so p1's signup comes last for its retry below to
    // stay within 24 hours of its first attempt.
    await signupAndWait(p3, "cy");
    await settledMessage(p3, "cy", { state: "accepted" });
    expect(sesSendsOf(p3).map((s) => s.body.TenantName)).toEqual(["tenant-b"]);
    await signupAndWait(p1, "cy");
    // No tenant: the store requeues the message as the provider being unavailable, and it may send
    // once the operator records the tenant (within 24 hours of its first attempt).
    const requeued = await settledMessage(p1, "cy", {
      state: "queued",
      reason: "unavailable",
    });
    // REST and MCP say alike that it is tried again by itself, when next, and until when: the
    // last attempt starts within an hour, the longest wait, after a day from its first attempt, its
    // one attempt so far, 30 seconds before the next.
    const retry = { nextAttemptAt: requeued.nextAttemptAt, retryUntil: requeued.retryUntil };
    expect(requeued.attemptCount).toBe(1);
    const firstAttemptedAt = (retry.nextAttemptAt as number) - 30_000;
    expect(retry.retryUntil).toBeGreaterThanOrEqual(firstAttemptedAt + DAY_MS);
    expect(retry.retryUntil).toBeLessThan(firstAttemptedAt + DAY_MS + 60 * 60 * 1000);
    const viaMcp = await callTool(p1, "messages_get", { id: requeued.id });
    expect(viaMcp.structuredContent).toMatchObject(retry);
    expect(sesSendsOf(p1)).toEqual([]);
    await expectAlerted(p1, "ses", "provider_tenant_missing");

    // Once the operator records the tenant, the requeued message sends with it.
    expect(
      (
        await operator("PUT", `/operator/workspaces/${p1.workspaceId}/provider-tenant`, {
          providerTenant: "tenant-a",
        })
      ).status,
    ).toBe(200);
    await passTime(p1, 31_000);
    await settledMessage(p1, "cy", { state: "accepted" });
    expect(sesSendsOf(p1).map((s) => s.body.TenantName)).toEqual(["tenant-a"]);
  }, 60_000);
});

/** Waits for the project's alarm to hand over an unavailable-provider alert with this cause. */
async function expectAlerted(project: TestProject, provider: string, providerReason: string) {
  await vi.waitFor(async () => {
    // The alarm hands the occurrences over; the test clock does not fire it by itself.
    await passTime(project, 0);
    expect(
      raisedAlerts.filter((a) => a.projectId === project.projectId).map((a) => a.incident),
    ).toContainEqual(
      expect.objectContaining({
        provider,
        condition: "queued:provider_unavailable",
        providerReason,
      }),
    );
  });
}

describe("the fake provider in cloud mode", () => {
  it.each([undefined, "fake"])(
    "with EMAIL_PROVIDER %s, sends nothing, marks nothing delivered, bills nothing, and alerts",
    async (provider) => {
      const { p1 } = await seedIsolationFixture();
      // In cloud mode a project key reaches only an organization in a paid period (ADR 0076).
      await inPaidOrganization(p1.workspaceId);
      expect((await api(p1, "PUT", "/api/workflows/trial-welcome", signupWorkflow)).status).toBe(
        200,
      );
      await makeLive(p1, "trial-welcome");
      await setUpCustomer(p1, "dee");
      await setUpCustomer(p1, "eve");
      // With a tenant, so the fake provider's refusal is what stops the send.
      expect(
        (
          await operator("PUT", `/operator/workspaces/${p1.workspaceId}/provider-tenant`, {
            providerTenant: "tenant-a",
          })
        ).status,
      ).toBe(200);
      // Mail sent before the deploy below carries a one-click unsubscribe link.
      await signupAndWait(p1, "eve");
      await settledMessage(p1, "eve", { state: "accepted" });
      const eveMail = sentEmails.find(
        (s) => s.tags.projectId === p1.projectId && s.email.to === "eve@example.test",
      );
      const link = /^<(https:\/\/api\.test\/u\/[^>]+)>$/.exec(
        eveMail?.email.headers?.["List-Unsubscribe"] ?? "",
      )?.[1];
      expect(link).toBeDefined();

      // A cloud deploy that lost EMAIL_PROVIDER, or names fake: the unsubscribe and approval links stay up.
      Object.assign(envOverrides, cloudModeTestEnv, { EMAIL_PROVIDER: provider });
      expect((await SELF.fetch("https://api.test/api/openapi.json")).status).toBe(200);
      await signupAndWait(p1, "dee");

      const message = await settledMessage(p1, "dee", {
        state: "queued",
        reason: "unavailable",
        deliveryStatus: null,
      });
      expect(
        sentEmails.filter(
          (s) => s.tags.projectId === p1.projectId && s.email.to !== "eve@example.test",
        ),
      ).toEqual([]);
      await expectAlerted(p1, "fake", "fake_in_cloud_mode");
      const unsubscribed = await SELF.fetch(link!, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      });
      expect({ status: unsubscribed.status, body: await unsubscribed.json() }).toEqual({
        status: 200,
        body: { unsubscribed: true },
      });
      // No event of the fake provider is accepted in cloud mode, so none can mark the message sent.
      const forged = await buildFakeWebhook(env.FAKE_EMAIL_WEBHOOK_SECRET, {
        events: [
          fakeProviderEvent(
            "delivered",
            "pm_forged",
            {
              projectId: p1.projectId,
              messageId: message.id as string,
              attemptId: message.attemptId as string,
            },
            clock.now(),
          ),
        ],
      });
      const posted = await SELF.fetch("https://api.test/provider-events/fake", {
        method: "POST",
        headers: forged.headers,
        body: forged.body,
      });
      expect(posted.status).toBe(401);
      // A day after its first attempt, the message fails, still unbilled.
      await passTime(p1, DAY_MS);
      await settledMessage(p1, "dee", {
        state: "failed",
        reason: "unavailable",
        nextAttemptAt: null,
        retryUntil: null,
      });
      // Only eve's mail, sent before the deploy, is billed and delivered.
      expect((await api(p1, "GET", "/api/metrics")).body).toMatchObject({
        billableEmails: 1,
        delivered: 1,
      });
    },
    60_000,
  );
});

describe("provider events for a provider that is not selected", () => {
  it("answers 503 for SES events while EMAIL_PROVIDER is not ses, so EventBridge retries them", async () => {
    for (const provider of [undefined, "fake"]) {
      envOverrides.EMAIL_PROVIDER = provider;
      const response = await SELF.fetch("https://api.test/provider-events/ses", {
        method: "POST",
        headers: sesEventsRequest(ses.SES_EVENTS_SECRET, "{}").headers,
        body: sesEventBody("send"),
      });
      expect({ provider, status: response.status }).toEqual({ provider, status: 503 });
    }
  });

  it("answers 503 for fake events while EMAIL_PROVIDER is ses, and 404 for a provider it does not know", async () => {
    Object.assign(envOverrides, ses);
    const post = (provider: string) =>
      SELF.fetch(`https://api.test/provider-events/${provider}`, { method: "POST", body: "{}" });
    expect((await post("fake")).status).toBe(503);
    expect((await post("sendgrid")).status).toBe(404);
    delete envOverrides.EMAIL_PROVIDER;
    expect((await post("sendgrid")).status).toBe(404);
  });
});
