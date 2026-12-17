// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1ApiKeyStore,
  createD1WorkspaceChangeStore,
  createD1ControlStore,
  createD1SenderSetupStore,
  createD1WorkspaceStore,
  createDurableObjectProjectExecutor,
} from "@customer-lite/adapter-cloudflare";
import { fakeProviderMessageId } from "@customer-lite/adapter-email-fake";
import { createSesEmailProvider } from "@customer-lite/adapter-email-ses";
import { randomIdGenerator, webCryptoSigner } from "@customer-lite/adapter-webcrypto";
import {
  DEFAULT_SENDING_DOMAIN_LIMITS,
  noAbuseScreening,
  noOrganizationBilling,
  noFunnelCounts,
  unrestrictedApiAccess,
  type ProjectCommands,
} from "@customer-lite/core";
import { unusedProvisioningStore } from "@customer-lite/core/testing";
import { createHttpApp } from "@customer-lite/surface-http";
import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { sesEventBody, sesEventsRequest } from "@customer-lite/adapter-email-ses/testing";
import { sendApprovalFromEnv } from "@customer-lite/composition";
import { sendConfirmationFromEnv, systemMailerFromEnv } from "../src/config";
import {
  api,
  makeLive,
  DAY_MS,
  messagesOf,
  passTime,
  seedIsolationFixture,
  signupWorkflow,
} from "./fixture";
import { clock } from "./worker";

/**
 * The provider event endpoint as it serves SES (ADR 0034), on this Worker's
 * project stores and control plane, while sending goes through the fake: the
 * SES events report on its sends. email-provider-selection.test.ts runs the
 * Worker with EMAIL_PROVIDER=ses.
 */
const SES_EVENTS_SECRET = "test-ses-events-secret";
const controlStore = createD1ControlStore(env.CONTROL_DB);
const sesEndpoint = createHttpApp({
  executor: createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS),
  controlStore,
  ids: randomIdGenerator,
  clock,
  workspaces: {
    store: createD1WorkspaceStore(env.CONTROL_DB),
    maxPerUser: 3,
    installationAdmins: [],
    directMemberAdd: false,
    signInList: null,
    senderSetup: createD1SenderSetupStore(env.CONTROL_DB),
    providerRegions: null,
    sendingDomains: {
      limits: DEFAULT_SENDING_DOMAIN_LIMITS,
      screening: noAbuseScreening,
      store: unusedProvisioningStore,
      provisioning: () => null,
    },
  },
  apiKeys: createD1ApiKeyStore(env.CONTROL_DB),
  workspaceChanges: createD1WorkspaceChangeStore(env.CONTROL_DB),
  invitations: undefined as never,
  webhooks: {
    cipher: null,
    ownHosts: [],
    http: { post: async () => ({ status: null, errorClass: "network" }) },
    signer: webCryptoSigner,
    queueBound: true,
  },
  authorizationServer: undefined as never,
  creditSales: null,
  creditGrants: null,
  organizationBilling: noOrganizationBilling,
  apiAccess: unrestrictedApiAccess,
  funnelCounts: noFunnelCounts,
  sendApproval: sendApprovalFromEnv(
    env,
    controlStore,
    async () => true,
    () => systemMailerFromEnv(env),
  ),
  sendConfirmation: sendConfirmationFromEnv(env),
  emailProvider: createSesEmailProvider({
    config: {
      regions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "unused-in-this-test",
      configurationSets: { transactional: "cl-transactional", marketing: "cl-marketing" },
    },
    events: { secret: SES_EVENTS_SECRET, accountId: null },
    fetch: () => Promise.reject(new Error("this test sends nothing through SES")),
  }),
});

async function postSesEvent(body: string, secret: string | null = SES_EVENTS_SECRET) {
  const request = sesEventsRequest(secret, body);
  const response = await sesEndpoint.fetch(
    new Request("https://api.test/provider-events/ses", {
      method: "POST",
      headers: request.headers,
      body: request.body,
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** A delivery event without this service's send-time tags, which no stored message can match. */
function untaggedDelivery(): string {
  const event = JSON.parse(sesEventBody("delivery")) as {
    detail: { mail: { tags: Record<string, string[]> } };
  };
  for (const name of ["project_id", "message_id", "attempt_id"])
    delete event.detail.mail.tags[name];
  return JSON.stringify(event);
}

describe("walking skeleton: duplicate SES events do not inflate metrics", () => {
  it("counts one billable email and one delivery however often EventBridge and SES repeat the events", async () => {
    const { p1 } = await seedIsolationFixture();
    expect((await api(p1, "PUT", "/api/workflows/trial-welcome", signupWorkflow)).status).toBe(200);
    await makeLive(p1, "trial-welcome");
    // `silent+`: the fake accepts the send and emits no events, so only SES events report on it.
    await api(p1, "PUT", "/api/customers/grace", {
      email: "silent+grace@example.test",
      attributes: { plan: "trial" },
    });
    await api(p1, "POST", "/api/events", { customerId: "grace", name: "signup" });
    await passTime(p1, DAY_MS + 1_000);
    let message: Record<string, unknown> | undefined;
    await vi.waitFor(
      async () => {
        [message] = await messagesOf(p1, "grace");
        expect(message).toMatchObject({ state: "accepted", deliveryStatus: null });
      },
      { timeout: 10_000, interval: 50 },
    );
    const report = {
      tags: {
        projectId: p1.projectId,
        messageId: message!.id as string,
        attemptId: message!.attemptId as string,
      },
      messageId: fakeProviderMessageId(message!.attemptId as string),
    };
    const send = sesEventBody("send", { ...report, id: `${report.tags.messageId}-send` });
    const delivery = sesEventBody("delivery", { ...report, id: `${report.tags.messageId}-dlv` });

    expect(await postSesEvent(send)).toEqual({
      status: 200,
      body: { applied: 1, duplicates: 0, unmatched: 0 },
    });
    // From another Region: message events are matched by tags and provider message ID (ADR 0037).
    const elsewhere = sesEventBody("delivery", {
      ...report,
      id: `${report.tags.messageId}-dlv`,
      region: "ap-southeast-2",
    });
    expect(await postSesEvent(elsewhere)).toEqual({
      status: 200,
      body: { applied: 1, duplicates: 0, unmatched: 0 },
    });
    // EventBridge retries keep the event ID; SES may publish an event again under a new one.
    for (let i = 0; i < 3; i += 1) {
      expect((await postSesEvent(send)).body).toEqual({ applied: 0, duplicates: 1, unmatched: 0 });
      expect((await postSesEvent(delivery)).body).toEqual({
        applied: 0,
        duplicates: 1,
        unmatched: 0,
      });
    }
    const republished = sesEventBody("send", { ...report, id: `${report.tags.messageId}-again` });
    expect((await postSesEvent(republished)).body).toEqual({
      applied: 1,
      duplicates: 0,
      unmatched: 0,
    });

    expect((await api(p1, "GET", "/api/metrics")).body).toEqual({
      billableEmails: 1,
      delivered: 1,
      bounced: 0,
      complained: 0,
      timezone: "UTC",
      report: null,
    });
    expect((await messagesOf(p1, "grace"))[0]).toMatchObject({
      state: "accepted",
      deliveryStatus: "delivered",
    });
  });

  it("refuses a wrong or missing secret with 401, before reading the event", async () => {
    for (const secret of [null, "not-the-secret"]) {
      expect((await postSesEvent(sesEventBody("send"), secret)).status).toBe(401);
      expect((await postSesEvent("not json", secret)).status).toBe(401);
    }
  });

  it("answers 400, which EventBridge dead-letters for replay, to an event it cannot read once the secret matches", async () => {
    const unreadable = JSON.parse(sesEventBody("bounce-permanent")) as {
      detail: { mail: { messageId?: string } };
    };
    delete unreadable.detail.mail.messageId;
    for (const body of [JSON.stringify(unreadable), "not json", "[]"]) {
      expect((await postSesEvent(body)).status).toBe(400);
    }
  });

  it("answers 2xx to events it does not use, so EventBridge neither retries nor dead-letters them", async () => {
    for (const body of [
      sesEventBody("tenant-sending-status-disabled"),
      sesEventBody("tenant-sending-status-enabled"),
      sesEventBody("send", { detailType: "Email Opened" }),
      untaggedDelivery(),
    ]) {
      expect(await postSesEvent(body)).toEqual({
        status: 200,
        body: { applied: 0, duplicates: 0, unmatched: 0 },
      });
    }
  });
});
