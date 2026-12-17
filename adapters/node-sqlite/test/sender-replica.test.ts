// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  deliverJob,
  noOperatorAlerts,
  projectCommands,
  runWake,
  type DeliveryJob,
  type EmailProvider,
  type ProjectScope,
  type SendContext,
} from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { approvalClient } from "@customer-lite/testing-contracts";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createNodeSqliteExecutor } from "../src/index";

// The sender check of ADR 0034 on the delivery path: claimSend reads the project
// store's replica of the workspace's sending domains and provider tenant, so an
// unverified sender reaches no provider.

function setup(options: { openDatabase?: (projectId: string) => DatabaseSync } = {}) {
  const jobs: DeliveryJob[] = [];
  const executor = createNodeSqliteExecutor({
    commands: projectCommands,
    clock: new ManualClock(Date.UTC(2026, 0, 1)),
    ids: randomIdGenerator,
    deliveryQueue: { send: async (batch) => void jobs.push(...batch) },
    operatorAlerts: noOperatorAlerts,
    webhookQueue: { send: async () => {} },
    onWake: (execute) => runWake(execute),
    ...options,
  });
  const sent: SendContext[] = [];
  const emailProvider: EmailProvider = {
    name: "recording",
    capabilities: { idempotencyKeys: false, statusLookup: false },
    send: async (_email, tags, context) => {
      sent.push(context);
      return { status: "accepted", providerMessageId: `pm_${tags.attemptId}` };
    },
    verifyWebhook: async () => false,
    normalizeEvents: () => [],
  };
  return {
    jobs,
    executor,
    emailProvider,
    appOrigin: "https://app.example.test",
    providerTenantRequired: false,
    budget: null,
    linkTracking: null,
    sent,
  };
}

/** Queues a message from `team@example.test`, made live while `example.test` is verified at replica version 1. */
async function queueMessage(h: ReturnType<typeof setup>, scope: ProjectScope) {
  await h.executor.execute(scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: "tenant-a",
    providerRegion: null,
    verifiedDomains: ["example.test"],
    workspaceState: "open",
  });
  await h.executor.execute(scope, "upsertWorkflow", {
    by: { kind: "project_key", id: "key_test" },
    id: "welcome",
    name: "Welcome",
    definition: {
      trigger: { type: "event", event: "signup" },
      steps: [
        { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hi" },
      ],
    },
  });
  const client = approvalClient({ executor: h.executor, ids: randomIdGenerator }, scope);
  await client.activate("welcome");
  await h.executor.execute(scope, "upsertCustomer", { id: "ada", email: "ada@example.test" });
  await h.executor.execute(scope, "ingestEvent", { customerId: "ada", name: "signup" });
  const job = h.jobs.find((j) => j.projectId === scope.projectId);
  if (job === undefined) throw new Error("expected a delivery job");
  return job;
}

describe("sender check on the delivery path", () => {
  it("makes no provider call for a message whose from domain is not verified", async () => {
    const h = setup();
    const scope = scopeForTest("wsp_1", "prj_unverified");
    const job = await queueMessage(h, scope);
    // The domain is removed after the version went live.
    await h.executor.execute(scope, "replaceSenderReplica", {
      version: 2,
      providerTenant: "tenant-a",
      providerRegion: null,
      verifiedDomains: ["other.test"],
      workspaceState: "open",
    });

    await deliverJob(h, job);

    expect(h.sent).toEqual([]);
    expect(await h.executor.execute(scope, "getMessage", { id: job.messageId })).toMatchObject({
      state: "skipped",
      reason: "sender_not_verified",
    });
  });

  // That the send path reads no control plane is guaranteed by types: neither
  // DeliveryDeps nor ProjectTx gives the delivery consumer a ControlStore.
  it("sends a verified sender's message with the replica's tenant", async () => {
    const h = setup();
    const scope = scopeForTest("wsp_1", "prj_verified");
    const job = await queueMessage(h, scope);

    await deliverJob(h, job);

    expect(h.sent).toEqual([
      { stream: "marketing", providerTenant: "tenant-a", providerRegion: null },
    ]);
    expect(await h.executor.execute(scope, "getMessage", { id: job.messageId })).toMatchObject({
      state: "accepted",
    });
  });

  it("with a provider tenant required (cloud mode), makes no provider call for a replica without one", async () => {
    const h = { ...setup(), providerTenantRequired: true };
    const withoutTenant = scopeForTest("wsp_1", "prj_no_tenant");
    const job = await queueMessage(h, withoutTenant);
    await h.executor.execute(withoutTenant, "replaceSenderReplica", {
      version: 2,
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: ["example.test"],
      workspaceState: "open",
    });

    await deliverJob(h, job);

    expect(h.sent).toEqual([]);
    // Not sent, and not about this message: the store retries it, and sends it once the tenant is replicated.
    expect(
      await h.executor.execute(withoutTenant, "getMessage", { id: job.messageId }),
    ).toMatchObject({
      state: "queued",
      reason: "provider_unavailable",
      providerReason: "provider_tenant_missing",
    });

    const withTenant = scopeForTest("wsp_1", "prj_tenant");
    await deliverJob(h, await queueMessage(h, withTenant));
    expect(h.sent).toEqual([
      { stream: "marketing", providerTenant: "tenant-a", providerRegion: null },
    ]);
  });

  it("reads only its own project's replica when projects share one database", async () => {
    // One database for every project, as the Postgres target will have, so the
    // project filter of the replica's queries is what keeps projects apart.
    const shared = new DatabaseSync(":memory:");
    const h = setup({ openDatabase: () => shared });
    const verified = scopeForTest("wsp_1", "prj_shared_verified");
    const unverified = scopeForTest("wsp_1", "prj_shared_unverified");
    const otherJob = await queueMessage(h, unverified);
    const ownJob = await queueMessage(h, verified);
    await h.executor.execute(unverified, "replaceSenderReplica", {
      version: 2,
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: [],
      workspaceState: "open",
    });

    await deliverJob(h, otherJob);
    await deliverJob(h, ownJob);

    expect(
      await h.executor.execute(unverified, "getMessage", { id: otherJob.messageId }),
    ).toMatchObject({ state: "skipped", reason: "sender_not_verified" });
    expect(h.sent).toEqual([
      { stream: "marketing", providerTenant: "tenant-a", providerRegion: null },
    ]);
  });

  it("checks an approval request against its own project's replica when projects share one database", async () => {
    const shared = new DatabaseSync(":memory:");
    const h = setup({ openDatabase: () => shared });
    const verified = scopeForTest("wsp_1", "prj_approval_verified");
    const unverified = scopeForTest("wsp_1", "prj_approval_unverified");
    await h.executor.execute(verified, "replaceSenderReplica", {
      version: 1,
      providerTenant: "tenant-a",
      providerRegion: null,
      verifiedDomains: ["example.test"],
      workspaceState: "open",
    });
    for (const scope of [verified, unverified]) {
      await h.executor.execute(scope, "upsertWorkflow", {
        by: { kind: "project_key", id: "key_test" },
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
              body: "Hi",
            },
          ],
        },
      });
    }
    const client = (scope: ProjectScope) =>
      approvalClient({ executor: h.executor, ids: randomIdGenerator }, scope, {
        approvalRequired: true,
      });
    await expect(client(unverified).activate("welcome")).rejects.toMatchObject({
      code: "sender_not_verified",
    });
    expect((await client(verified).activate("welcome")).sendApproval).toMatchObject({
      status: "pending",
    });
  });
});
