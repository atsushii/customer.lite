// SPDX-License-Identifier: AGPL-3.0-only
import { describeAudienceSelection } from "./audience-selection";
import {
  PROJECT_STORE_SCOPE_MISMATCH,
  runWake,
  type DeliveryJob,
  type DeliveryQueue,
  type ProjectScope,
  type WakeHandler,
  type WorkflowDefinition,
} from "@customer-lite/core";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { approvalClient } from "./approval-client";
import { describeChanges } from "./changes";
import { describeCustomerEventReads } from "./customer-event-reads";
import { describeDeliveryMetrics } from "./delivery-metrics";
import {
  savedWorkflow,
  verifiedExampleTest,
  type ContractCommands,
  type ProjectExecutorHarness,
} from "./harness";
import { describeMessageFacts } from "./message-facts";
import { describeEngagementRecording } from "./engagement-recording";
import { describeMessageList } from "./message-list";
import { describeRunList } from "./run-list";
import { describeOneClickUnsubscribe } from "./one-click-unsubscribe";
import { describeOperatorAlerts } from "./operator-alerts";
import { describeProviderEvents } from "./provider-events";
import { describeSendApprovals } from "./send-approvals";
import { describeSendConfirmations } from "./send-confirmations";
import { describeSendRendering } from "./send-rendering";
import { describeOnceSchedules } from "./once-schedules";
import { describeWorkflowReads } from "./workflow-reads";
import { describeWorkflowMetrics } from "./workflow-metrics";
import { describeWorkflowSavePrecondition } from "./workflow-save-precondition";
import { describeWorkflowPause } from "./workflow-pause";
import { describeSendingPause } from "./sending-pause";
import { describeSendingDomainUse } from "./sending-domain-use";
import { describeSendBudget } from "./send-budget";
import { describeWebhookDelivery } from "./webhook-delivery";
import { describeWebhookOutbox } from "./webhook-outbox";
import { describeWebhookEndpoints } from "./webhook-endpoints";

export {
  contractCommands,
  savedWorkflow,
  type ContractCommands,
  type ProjectExecutorHarness,
} from "./harness";

import {
  contractDuringNextWake,
  contractQueueFaults,
  contractWakeFaults,
  expectNoMixedSends,
  projectOfSend,
  takeContractFault,
} from "./faults";

// The ProjectExecutor contract (ADR 0009). Every executor adapter runs this suite.

export {
  contractDuringNextWake,
  contractQueueFaults,
  contractWakeFaults,
  expectNoMixedSends,
} from "./faults";

/**
 * The wake handler of executors under contract test: it counts each wake, then
 * runs core's `runWake`, so waiting workflow runs advance as in production.
 */
export const contractWakeHandler: WakeHandler<ContractCommands> = async (execute, { scope }) => {
  if (takeContractFault(contractWakeFaults, scope.projectId)) {
    throw new Error("contract: wake handler failed");
  }
  await execute("contractRecordWake", {});
  const action = contractDuringNextWake.get(scope.projectId);
  contractDuringNextWake.delete(scope.projectId);
  if (action !== undefined) await action();
  return runWake(execute);
};

/**
 * The delivery queue executors under contract test send to: it appends to `sink`. Each send
 * carries one project's jobs, from its store's drain, so its faults are that project's.
 */
export function contractDeliveryQueue(sink: DeliveryJob[]): DeliveryQueue {
  return {
    async send(jobs) {
      const projectId = projectOfSend(jobs);
      if (projectId !== undefined && takeContractFault(contractQueueFaults, projectId)) {
        throw new Error("contract: queue unavailable");
      }
      sink.push(...jobs);
    },
  };
}

async function counter(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  id: string,
): Promise<number> {
  const customer = await h.executor.execute(scope, "getCustomer", { id });
  return Number(customer?.attributes.n ?? 0);
}

export function describeProjectExecutor(name: string, harness: () => ProjectExecutorHarness): void {
  describe(`ProjectExecutor contract: ${name}`, () => {
    afterEach(expectNoMixedSends);
    // A send after the last test, from an alarm or a drain no test waited for.
    afterAll(expectNoMixedSends);

    it("serializes commands of one project (no lost updates)", async () => {
      const h = harness();
      const scope = h.newProject();
      await Promise.all(
        Array.from({ length: 25 }, () => h.executor.execute(scope, "contractIncrement", {})),
      );
      expect(await counter(h, scope, "counter")).toBe(25);
    });

    it("keeps projects apart: one project cannot read another's rows", async () => {
      const h = harness();
      const a = h.newProject();
      const b = h.newProject();
      await h.executor.execute(a, "upsertCustomer", { id: "same-id", email: "a@example.test" });
      expect(await h.executor.execute(b, "getCustomer", { id: "same-id" })).toBeNull();
      await h.executor.execute(b, "upsertCustomer", { id: "same-id", email: "b@example.test" });
      expect((await h.executor.execute(a, "getCustomer", { id: "same-id" }))?.email).toBe(
        "a@example.test",
      );
    });

    it("refuses a scope that pairs the project with another workspace, and changes nothing", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "upsertCustomer", { id: "c1", email: "a@example.test" });
      const before = await h.storedText(scope);
      const elsewhere = { ...scope, workspaceId: `${scope.workspaceId}_other` };
      await expect(
        h.executor.execute(elsewhere, "upsertCustomer", { id: "c1", email: "b@example.test" }),
      ).rejects.toMatchObject({ message: PROJECT_STORE_SCOPE_MISMATCH });
      await expect(
        h.executor.execute(elsewhere, "getCustomer", { id: "c1" }),
      ).rejects.toMatchObject({ message: PROJECT_STORE_SCOPE_MISMATCH });
      expect(await h.storedText(scope)).toBe(before);
      expect((await h.executor.execute(scope, "getCustomer", { id: "c1" }))?.email).toBe(
        "a@example.test",
      );
    });

    it("rolls back state, outbox, and wake writes when a command throws", async () => {
      const h = harness();
      const scope = h.newProject();
      const wakeAt = h.clock.now() + 1_000;
      await expect(h.executor.execute(scope, "contractWriteThenThrow", { wakeAt })).rejects.toThrow(
        "contract: rollback",
      );
      expect(await h.executor.execute(scope, "getCustomer", { id: "doomed" })).toBeNull();
      h.clock.advance(2_000);
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(0);
      expect(
        (await h.deliveredJobs()).some(
          (j) => j.projectId === scope.projectId && j.messageId === "msg_doomed",
        ),
      ).toBe(false);
    });

    it("delivers an outbox job to the queue after commit", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "contractOutbox", { messageId: "msg_outbox" });
      await vi.waitFor(async () => {
        const jobs = await h.deliveredJobs();
        expect(
          jobs.filter((j) => j.projectId === scope.projectId && j.messageId === "msg_outbox"),
        ).toHaveLength(1);
      });
    });

    it("never fires a wake early, fires it once when due, and coalesces wakes", async () => {
      const h = harness();
      const scope = h.newProject();
      const t = h.clock.now() + 60_000;
      await h.executor.execute(scope, "contractScheduleWake", { at: t });
      await h.executor.execute(scope, "contractScheduleWake", { at: t + 1_000 });
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(0);

      h.clock.set(t + 5_000);
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(1);
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(1);
    });

    it("replaces the due wakes of a failed handler with one retry wake, fired after a delay", async () => {
      const h = harness();
      const scope = h.newProject();
      const t = h.clock.now() + 60_000;
      await h.executor.execute(scope, "contractScheduleWake", { at: t });
      await h.executor.execute(scope, "contractScheduleWake", { at: t + 500 });
      h.clock.set(t + 1_000);
      contractWakeFaults.set(scope.projectId, 1);
      await h.fireWake(scope);
      expect(contractWakeFaults.get(scope.projectId)).toBe(0);
      expect(await counter(h, scope, "wakes")).toBe(0);

      // Not retried at once, so a failing handler cannot spin.
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(0);

      // Retried after the delay, once: the due wakes became a single retry wake.
      h.clock.advance(60_000);
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(1);
      h.clock.advance(60_000);
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(1);
    });

    it.each([
      ["a new time", (t: number, now: number) => now],
      ["the running wake's own time", (t: number) => t],
    ])(
      "keeps a wake a command registers at %s while a wake runs, and fires it at the next wake",
      async (_, registeredAt) => {
        const h = harness();
        const scope = h.newProject();
        const t = h.clock.now() + 60_000;
        await h.executor.execute(scope, "contractScheduleWake", { at: t });
        h.clock.set(t + 1_000);
        // Due already, so only the running wake's settling could remove it.
        contractDuringNextWake.set(scope.projectId, () =>
          h.executor.execute(scope, "contractScheduleWake", {
            at: registeredAt(t, h.clock.now()),
          }),
        );
        await h.fireWake(scope);
        expect(contractDuringNextWake.has(scope.projectId)).toBe(false);
        expect(await counter(h, scope, "wakes")).toBe(1);

        await h.fireWake(scope);
        expect(await counter(h, scope, "wakes")).toBe(2);
        await h.fireWake(scope);
        expect(await counter(h, scope, "wakes")).toBe(2);
      },
    );

    it("leaves a project's wake action and fault to that project's wake, whatever other wake runs first", async () => {
      const h = harness();
      const scope = h.newProject();
      const other = h.newProject();
      const t = h.clock.now() + 60_000;
      await h.executor.execute(scope, "contractScheduleWake", { at: t });
      await h.executor.execute(other, "contractScheduleWake", { at: t });
      h.clock.set(t + 1_000);
      let ran = 0;
      contractDuringNextWake.set(scope.projectId, async () => {
        ran += 1;
      });
      contractWakeFaults.set(scope.projectId, 1);
      // A platform alarm can run another project's wake at any time on a target whose wake
      // handler is shared, as the Durable Objects of one test isolate share it.
      await h.fireWake(other);
      expect(await counter(h, other, "wakes")).toBe(1);
      expect(ran).toBe(0);
      expect(contractWakeFaults.get(scope.projectId)).toBe(1);

      await h.fireWake(scope);
      expect(contractWakeFaults.get(scope.projectId)).toBe(0);
      h.clock.advance(60_000);
      await h.fireWake(scope);
      expect(ran).toBe(1);
      expect(await counter(h, scope, "wakes")).toBe(1);
    });

    it("keeps a wake registered again after an overlapping wake settled the same time", async () => {
      const h = harness();
      const scope = h.newProject();
      const t = h.clock.now() + 60_000;
      await h.executor.execute(scope, "contractScheduleWake", { at: t });
      h.clock.set(t + 1_000);
      // A second wake runs and settles the wake at `t` while the first still runs, as one can on a
      // target whose wake lease expired; then a command registers `t` again.
      contractDuringNextWake.set(scope.projectId, async () => {
        await h.fireWake(scope);
        await h.executor.execute(scope, "contractScheduleWake", { at: t });
      });
      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(2);

      await h.fireWake(scope);
      expect(await counter(h, scope, "wakes")).toBe(3);
    });

    it("stores the same definition hash, computed when a version is saved, on every target", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "upsertWorkflow", {
        by: { kind: "project_key", id: "key_test" },
        id: "welcome",
        name: "Welcome",
        definition: {
          trigger: { type: "event", event: "signup" },
          steps: [
            {
              id: "welcome",
              type: "send_email",
              from: "team@example.test",
              subject: "Hi",
              body: "Hello",
            },
          ],
        },
      });
      const saved = await h.executor.execute(scope, "contractWorkflowVersion", {
        workflowId: "welcome",
        version: 1,
      });
      // SHA-256 of the RFC 8785 canonical JSON, pinned so every target must agree.
      expect(saved?.definitionHash).toBe(
        "49726db2da0a7a54703a6cfddcc284cc01339e117a27614f7048f97bf1ade531",
      );
    });

    describeAudienceSelection(harness);
    describeOnceSchedules(harness);
    describeWorkflowVersions(harness);
    describeWorkflowReads(harness);
    describeWorkflowSavePrecondition(harness);
    describeWorkflowPause(harness);
    describeSendingPause(harness);
    describeSendingDomainUse(harness);
    describeSendBudget(harness);
    describeCustomerEventReads(harness);
    describeSenderReplica(harness);
    describeProjectSettings(harness);
    describeWorkflowTracking(harness);
    describeSendApprovals(harness);
    describeSendConfirmations(harness);
    describeSendRendering(harness);
    describeOneClickUnsubscribe(harness);
    describeOperatorAlerts(harness);
    describeProviderEvents(harness);
    describeMessageFacts(harness);
    describeEngagementRecording(harness);
    describeDeliveryMetrics(harness);
    describeWorkflowMetrics(harness);
    describeMessageList(harness);
    describeRunList(harness);
    describeChanges(harness);
    describeWebhookEndpoints(harness);
    describeWebhookDelivery(harness);
    describeWebhookOutbox(harness);

    it("keeps a new project's store empty on its first email preview", async () => {
      const h = harness();
      const scope = h.newProject();
      expect(
        await h.executor.execute(scope, "getEmailPreviewData", { customerId: "absent" }),
      ).toBeNull();
      expect(JSON.parse(await h.storedText(scope))).toEqual([]);
      await h.executor.execute(scope, "upsertCustomer", { id: "now-present" });
      expect(
        await h.executor.execute(scope, "getEmailPreviewData", { customerId: "now-present" }),
      ).toMatchObject({ customer: { id: "now-present" } });
    });

    it("leaves pending deliveries for their own wake when reading an email preview", async () => {
      const h = harness();
      const scope = h.newProject();
      // Keep the platform's real alarm in the future until this test explicitly fires the wake.
      h.clock.advance(86_400_000);
      await h.executor.execute(scope, "upsertCustomer", { id: "preview-customer" });
      contractQueueFaults.set(scope.projectId, 1);
      await h.executor.execute(scope, "contractOutbox", { messageId: "msg_preview_pending" });
      const deliveries = async () =>
        (await h.deliveredJobs()).filter((job) => job.projectId === scope.projectId);
      expect(await deliveries()).toEqual([]);
      const beforePreview = await h.storedText(scope);
      expect(
        await h.executor.execute(scope, "getEmailPreviewData", { customerId: "preview-customer" }),
      ).toMatchObject({ customer: { id: "preview-customer" } });
      expect(await deliveries()).toEqual([]);
      expect(await h.storedText(scope)).toEqual(beforePreview);
      h.clock.advance(60_000);
      await h.fireWake(scope);
      expect(await deliveries()).toMatchObject([{ messageId: "msg_preview_pending" }]);
    });

    it("retries the outbox drain while the queue fails and delivers once it recovers", async () => {
      const h = harness();
      const scope = h.newProject();
      const delivered = async () =>
        (await h.deliveredJobs()).filter(
          (j) => j.projectId === scope.projectId && j.messageId === "msg_retry",
        );
      // More failures than the drain after commit and the first wake's drains use up.
      contractQueueFaults.set(scope.projectId, 3);
      await h.executor.execute(scope, "contractOutbox", { messageId: "msg_retry" });
      for (let wake = 0; wake < 5 && (await delivered()).length === 0; wake += 1) {
        h.clock.advance(60_000);
        await h.fireWake(scope);
      }
      expect(contractQueueFaults.get(scope.projectId)).toBe(0);
      expect(await delivered()).toHaveLength(1);
      h.clock.advance(60_000);
      await h.fireWake(scope);
      expect(await delivered()).toHaveLength(1);
    });

    it("leaves a project's delivery queue fault to that project's sends, whatever other project sends first", async () => {
      const h = harness();
      // Keep the platform's real alarms in the future: only the commands' drains send here.
      h.clock.advance(86_400_000);
      const scope = h.newProject();
      const other = h.newProject();
      const jobsOf = async (of: ProjectScope) =>
        (await h.deliveredJobs()).filter((job) => job.projectId === of.projectId);
      contractQueueFaults.set(scope.projectId, 1);
      await h.executor.execute(other, "contractOutbox", { messageId: "msg_other_send" });
      await vi.waitFor(async () => expect(await jobsOf(other)).toHaveLength(1));

      await h.executor.execute(scope, "contractOutbox", { messageId: "msg_own_send" });
      await vi.waitFor(() => expect(contractQueueFaults.get(scope.projectId)).toBe(0));
      expect(await jobsOf(scope)).toEqual([]);
    });
  });
}

const HOUR_MS = 60 * 60 * 1000;
/** Who the contract's tracking changes are recorded as (ADR 0057). */
const KEY = { kind: "project_key", id: "key_test" } as const;

/** A workflow whose only email's subject names its version; `delayed` waits an hour first. */
function versionedDefinition(subject: string, delayed = false): WorkflowDefinition {
  return {
    trigger: { type: "event", event: "signup" },
    steps: [
      ...(delayed ? [{ id: "wait", type: "delay" as const, seconds: 3_600 }] : []),
      { id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hello" },
    ],
  };
}

/**
 * A workflow's live version, separate from its latest saved version (ADR 0033):
 * saving never changes what new runs start on; activation makes the latest
 * version live with a new epoch, and publishing does so without one.
 */
function describeWorkflowVersions(harness: () => ProjectExecutorHarness): void {
  describe("workflow versions", () => {
    const setUp = async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const save = async (definition: WorkflowDefinition) =>
        savedWorkflow(
          await h.executor.execute(scope, "upsertWorkflow", {
            by: { kind: "project_key", id: "key_test" },
            id: "welcome",
            name: "Welcome",
            definition,
          }),
        );
      const client = approvalClient(h, scope);
      /** Activates or publishes the latest version; send approval is off (ADR 0060). */
      const activate = () => client.activate("welcome");
      const signUp = async (customerId: string) => {
        await h.executor.execute(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
        });
        await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
      };
      const messagesOf = async (customerId: string) =>
        (await h.executor.execute(scope, "listMessages", { customerId, limit: 10 })).items;
      const subjectsOf = async (customerId: string) =>
        (await messagesOf(customerId)).map((m) => m.subject);
      return { h, scope, client, save, activate, signUp, messagesOf, subjectsOf };
    };

    it("activating a draft makes the latest version live and increments the epoch", async () => {
      const t = await setUp();
      expect(await t.save(versionedDefinition("v1"))).toMatchObject({
        status: "draft",
        latestVersion: 1,
        liveVersion: null,
        activationEpoch: 0,
      });
      await t.save(versionedDefinition("v2"));
      expect(await t.activate()).toMatchObject({
        status: "active",
        latestVersion: 2,
        liveVersion: 2,
        activationEpoch: 1,
      });
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual(["v2"]);
    });

    it("saving v2 of an active workflow does not change the version new runs pin", async () => {
      const t = await setUp();
      await t.save(versionedDefinition("v1"));
      await t.activate();
      expect(await t.save(versionedDefinition("v2"))).toMatchObject({
        status: "active",
        latestVersion: 2,
        liveVersion: 1,
      });
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual(["v1"]);
    });

    it("publishing v2 leaves in-flight runs on v1 running and sending", async () => {
      const t = await setUp();
      await t.h.executor.execute(t.scope, "replaceSenderReplica", verifiedExampleTest);
      await t.save(versionedDefinition("v1", true));
      await t.activate();
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual([]);

      await t.save(versionedDefinition("v2", true));
      expect(await t.activate()).toMatchObject({
        status: "active",
        latestVersion: 2,
        liveVersion: 2,
        activationEpoch: 1,
      });
      await t.signUp("bob");
      t.h.clock.advance(HOUR_MS);
      await t.h.fireWake(t.scope);

      expect(await t.subjectsOf("ada")).toEqual(["v1"]);
      expect(await t.subjectsOf("bob")).toEqual(["v2"]);
      const [message] = await t.messagesOf("ada");
      expect(message).toMatchObject({ state: "queued" });
      expect(
        await t.h.executor.execute(t.scope, "claimSend", {
          messageId: message!.id,
          provider: "fake",
        }),
      ).toMatchObject({ status: "claimed" });
    });

    it("puts the workflow and the run's version on a message, not the version live when it is created", async () => {
      const t = await setUp();
      await t.save(versionedDefinition("v1", true));
      await t.activate();
      await t.signUp("ada");
      await t.save(versionedDefinition("v2", true));
      await t.activate();
      await t.signUp("bob");
      t.h.clock.advance(HOUR_MS);
      await t.h.fireWake(t.scope);

      expect(await t.messagesOf("ada")).toMatchObject([
        { workflowId: "welcome", workflowVersion: 1 },
      ]);
      expect(await t.messagesOf("bob")).toMatchObject([
        { workflowId: "welcome", workflowVersion: 2 },
      ]);
    });

    it("activating an active workflow whose live version is the latest is a no-op", async () => {
      const t = await setUp();
      await t.save(versionedDefinition("v1"));
      const activated = await t.activate();
      expect(activated).toMatchObject({ liveVersion: 1, activationEpoch: 1 });
      t.h.clock.advance(HOUR_MS);
      const again = await t.client.activate("welcome");
      expect(again).toMatchObject({ liveVersion: 1, activationEpoch: 1, sendApproval: null });
      expect(again).toEqual(activated);
    });

    it("saving the same definition with its keys in another order keeps the version", async () => {
      const t = await setUp();
      const first = await t.save(versionedDefinition("v1"));
      const reordered = JSON.parse(
        '{"steps":[{"body":"Hello","subject":"v1","from":"team@example.test","type":"send_email","id":"mail"}],' +
          '"trigger":{"event":"signup","type":"event"}}',
      ) as WorkflowDefinition;
      const second = await t.save(reordered);
      expect(second).toMatchObject({ latestVersion: 1 });
      expect(second).toEqual(first);
    });
  });
}

/**
 * The project's own settings in its store (ADR 0046): tracking is on until set,
 * a write replaces it, and each project keeps its own.
 */
function describeProjectSettings(harness: () => ProjectExecutorHarness): void {
  describe("project settings", () => {
    it("tracks opens and clicks until the project sets its tracking", async () => {
      const h = harness();
      expect(await h.executor.execute(h.newProject(), "getTrackingSettings", {})).toEqual({
        opens: true,
        clicks: true,
      });
    });

    it("keeps the latest tracking a project set", async () => {
      const h = harness();
      const scope = h.newProject();
      for (const tracking of [
        { opens: false, clicks: true },
        { opens: true, clicks: false },
        { opens: false, clicks: false },
      ]) {
        expect(
          await h.executor.execute(scope, "setTrackingSettings", {
            ...tracking,
            by: { kind: "project_key", id: "key_test" },
          }),
        ).toEqual(tracking);
        expect(await h.executor.execute(scope, "getTrackingSettings", {})).toEqual(tracking);
      }
    });

    it("keeps settings per project: one project's change leaves another's on", async () => {
      const h = harness();
      const [a, b] = [h.newProject(), h.newProject()];
      await h.executor.execute(a, "setTrackingSettings", {
        by: { kind: "project_key", id: "key_test" },
        opens: false,
        clicks: false,
      });
      expect(await h.executor.execute(b, "getTrackingSettings", {})).toEqual({
        opens: true,
        clicks: true,
      });
    });
  });
}

/**
 * A workflow's own tracking settings (ADR 0046, amendment of 2026-11-23): kept on the workflow,
 * outside its versions, so a change applies at once and makes no version; each project keeps its own.
 */
function describeWorkflowTracking(harness: () => ProjectExecutorHarness): void {
  describe("workflow tracking", () => {
    const save = (h: ProjectExecutorHarness, scope: ProjectScope, subject: string) =>
      h.executor.execute(scope, "upsertWorkflow", {
        by: KEY,
        id: "welcome",
        name: "Welcome",
        definition: {
          trigger: { type: "event", event: "signup" },
          steps: [
            { id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hello" },
          ],
        },
      });
    const read = (h: ProjectExecutorHarness, scope: ProjectScope) =>
      h.executor.execute(scope, "getWorkflow", { id: "welcome" });

    it("follows the project until the workflow's tracking is set", async () => {
      const h = harness();
      const scope = h.newProject();
      await save(h, scope, "v1");
      expect(await read(h, scope)).toMatchObject({ tracking: { opens: true, clicks: true } });
    });

    it("keeps the latest tracking set, without a new version, and through a save of one", async () => {
      const h = harness();
      const scope = h.newProject();
      await save(h, scope, "v1");
      const off = { opens: false, clicks: true };
      expect(
        await h.executor.execute(scope, "setWorkflowTracking", { id: "welcome", ...off, by: KEY }),
      ).toEqual(off);
      expect(await read(h, scope)).toMatchObject({ latestVersion: 1, tracking: off });
      await save(h, scope, "v2");
      expect(await read(h, scope)).toMatchObject({ latestVersion: 2, tracking: off });
    });

    it("changes the workflow's updatedAt only when its tracking changes", async () => {
      const h = harness();
      const scope = h.newProject();
      await save(h, scope, "v1");
      const before = (await read(h, scope))!.updatedAt;
      h.clock.advance(1_000);
      const on = { id: "welcome", opens: true, clicks: true, by: KEY };
      await h.executor.execute(scope, "setWorkflowTracking", on);
      expect((await read(h, scope))!.updatedAt).toBe(before);
      await h.executor.execute(scope, "setWorkflowTracking", { ...on, clicks: false });
      expect((await read(h, scope))!.updatedAt).toBe(before + 1_000);
    });

    it("answers null for a workflow the project does not have, and creates none", async () => {
      const h = harness();
      const scope = h.newProject();
      expect(
        await h.executor.execute(scope, "setWorkflowTracking", {
          id: "welcome",
          opens: false,
          clicks: false,
          by: KEY,
        }),
      ).toBeNull();
      expect(await read(h, scope)).toBeNull();
    });

    it("keeps settings per project: one project's change leaves another's workflow of the same ID", async () => {
      const h = harness();
      const [a, b] = [h.newProject(), h.newProject()];
      await save(h, a, "v1");
      await save(h, b, "v1");
      await h.executor.execute(a, "setWorkflowTracking", {
        id: "welcome",
        opens: false,
        clicks: false,
        by: KEY,
      });
      expect(await read(h, b)).toMatchObject({ tracking: { opens: true, clicks: true } });
    });
  });
}

/**
 * The project store's replica of its workspace's provider tenant and verified
 * sending domains (ADR 0034): `claimSend` reads it in its own transaction and
 * skips a message whose `from` domain is not verified, failing closed when the
 * replica was never written.
 */
function describeSenderReplica(harness: () => ProjectExecutorHarness): void {
  describe("sender replica", () => {
    const queueMessage = async (h: ProjectExecutorHarness, scope: ProjectScope, from: string) => {
      await h.executor.execute(scope, "upsertWorkflow", {
        by: { kind: "project_key", id: "key_test" },
        id: "welcome",
        name: "Welcome",
        definition: {
          trigger: { type: "event", event: "signup" },
          steps: [{ id: "mail", type: "send_email", from, subject: "Hi", body: "Hello" }],
        },
      });
      // Not through an approval: the domain may be unverified here (ADR 0034 checks it there too).
      await h.executor.execute(scope, "contractMakeLatestLive", { workflowId: "welcome" });
      await h.executor.execute(scope, "upsertCustomer", { id: "ada", email: "ada@example.test" });
      await h.executor.execute(scope, "ingestEvent", { customerId: "ada", name: "signup" });
      const [message] = (
        await h.executor.execute(scope, "listMessages", {
          customerId: "ada",
          limit: 10,
        })
      ).items;
      expect(message).toMatchObject({ state: "queued" });
      return message!;
    };

    const expectSkippedAsUnverified = async (
      h: ProjectExecutorHarness,
      scope: ProjectScope,
      messageId: string,
    ) => {
      expect(await h.executor.execute(scope, "claimSend", { messageId, provider: "fake" })).toEqual(
        {
          status: "not_claimable",
          state: "skipped",
        },
      );
      const message = await h.executor.execute(scope, "getMessage", { id: messageId });
      expect(message).toMatchObject({
        state: "skipped",
        reason: "sender_not_verified",
        attemptId: null,
        attemptCount: 0,
        deadlineAt: null,
      });
      const logs = await h.executor.execute(scope, "listStepLogs", { runId: message!.runId });
      expect(logs.map((l) => l.outcome)).toContain("skipped:sender_not_verified");
      // Terminal: a later job, even once the domain is verified, cannot claim it.
      await h.executor.execute(scope, "replaceSenderReplica", {
        ...verifiedExampleTest,
        version: 1_000,
        workspaceState: "open",
      });
      expect(await h.executor.execute(scope, "claimSend", { messageId, provider: "fake" })).toEqual(
        {
          status: "not_claimable",
          state: "skipped",
        },
      );
    };

    it("claims a message from a verified domain and carries the replica's provider tenant and Region", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const message = await queueMessage(h, scope, "Team@Example.TEST");
      const claim = await h.executor.execute(scope, "claimSend", {
        messageId: message.id,
        provider: "fake",
      });
      expect(claim).toMatchObject({
        status: "claimed",
        context: { stream: "marketing", providerTenant: "tenant-a", providerRegion: "eu-west-1" },
      });
    });

    it("carries a null provider tenant when the workspace has none", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", {
        version: 1,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: ["example.test"],
        workspaceState: "open",
      });
      const message = await queueMessage(h, scope, "team@example.test");
      expect(
        await h.executor.execute(scope, "claimSend", { messageId: message.id, provider: "fake" }),
      ).toMatchObject({ status: "claimed", context: { providerTenant: null } });
    });

    it("skips a message whose from domain is not verified", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", {
        version: 1,
        providerTenant: "tenant-a",
        providerRegion: null,
        verifiedDomains: ["other.test", "mail.example.test"],
        workspaceState: "open",
      });
      const message = await queueMessage(h, scope, "team@example.test");
      await expectSkippedAsUnverified(h, scope, message.id);
    });

    it("skips a message from a subdomain of a verified domain: a subdomain is another domain", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const message = await queueMessage(h, scope, "team@mail.example.test");
      await expectSkippedAsUnverified(h, scope, message.id);
    });

    it("stores verified domains in lower case, once each", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", {
        version: 1,
        providerTenant: "tenant-a",
        providerRegion: null,
        verifiedDomains: ["Example.TEST", "EXAMPLE.test"],
        workspaceState: "open",
      });
      const message = await queueMessage(h, scope, "team@example.test");
      expect(
        await h.executor.execute(scope, "claimSend", { messageId: message.id, provider: "fake" }),
      ).toMatchObject({ status: "claimed" });
    });

    it("normalizes the from domain it checks: an IDN in U-labels and a trailing dot match", async () => {
      // Saved through the command, as versions saved before normalization on save were.
      for (const [from, domain] of [
        ["team@Bücher.example", "xn--bcher-kva.example"],
        ["team@example.test.", "example.test"],
      ] as const) {
        const h = harness();
        const scope = h.newProject();
        await h.executor.execute(scope, "replaceSenderReplica", {
          version: 1,
          providerTenant: null,
          providerRegion: null,
          verifiedDomains: [domain],
          workspaceState: "open",
        });
        const message = await queueMessage(h, scope, from);
        expect(message.fromAddress).toBe(from);
        expect(
          await h.executor.execute(scope, "claimSend", { messageId: message.id, provider: "fake" }),
        ).toMatchObject({ status: "claimed" });
      }
    });

    it("ignores a stale replica write that carries another Region (ADR 0037)", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", {
        ...verifiedExampleTest,
        version: 2,
        workspaceState: "open",
      });
      expect(
        await h.executor.execute(scope, "replaceSenderReplica", {
          ...verifiedExampleTest,
          version: 1,
          providerRegion: "ap-southeast-2",
          workspaceState: "open",
        }),
      ).toEqual({ applied: false });
      const message = await queueMessage(h, scope, "team@example.test");
      expect(
        await h.executor.execute(scope, "claimSend", { messageId: message.id, provider: "fake" }),
      ).toMatchObject({
        status: "claimed",
        context: { providerRegion: "eu-west-1" },
      });
    });

    it("replaces the provider tenant with each write", async () => {
      const h = harness();
      const scope = h.newProject();
      let version = 0;
      const claimTenant = async (providerTenant: string | null, customerId: string) => {
        version += 1;
        await h.executor.execute(scope, "replaceSenderReplica", {
          version,
          providerTenant,
          providerRegion: null,
          verifiedDomains: ["example.test"],
          workspaceState: "open",
        });
        await h.executor.execute(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
        });
        await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
        const [message] = (
          await h.executor.execute(scope, "listMessages", {
            customerId,
            limit: 10,
          })
        ).items;
        const claim = await h.executor.execute(scope, "claimSend", {
          messageId: message!.id,
          provider: "fake",
        });
        return claim.status === "claimed" ? claim.context.providerTenant : claim.status;
      };
      await queueMessage(h, scope, "team@example.test");
      expect(await claimTenant("tenant-a", "bob")).toBe("tenant-a");
      expect(await claimTenant("tenant-b", "cy")).toBe("tenant-b");
      expect(await claimTenant(null, "dee")).toBeNull();
    });

    it("keeps an ineligible customer's own reason when the sender is also unverified", async () => {
      const h = harness();
      const scope = h.newProject();
      const message = await queueMessage(h, scope, "team@example.test");
      await h.executor.execute(scope, "unsubscribeCustomer", { id: "ada" });
      await h.executor.execute(scope, "claimSend", { messageId: message.id, provider: "fake" });
      expect(await h.executor.execute(scope, "getMessage", { id: message.id })).toMatchObject({
        state: "skipped",
        reason: "unsubscribed",
      });
    });

    it("skips a message whose from domain was removed after it was queued", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const message = await queueMessage(h, scope, "team@example.test");
      await h.executor.execute(scope, "replaceSenderReplica", {
        version: 2,
        providerTenant: "tenant-a",
        providerRegion: null,
        verifiedDomains: ["other.test"],
        workspaceState: "open",
      });
      await expectSkippedAsUnverified(h, scope, message.id);
    });

    it("ignores a stale write: an older replica cannot bring back a removed domain", async () => {
      const h = harness();
      const scope = h.newProject();
      const removed = {
        version: 2,
        providerTenant: "tenant-b",
        providerRegion: null,
        verifiedDomains: ["other.test"],
        workspaceState: "open" as const,
      };
      expect(await h.executor.execute(scope, "replaceSenderReplica", removed)).toEqual({
        applied: true,
      });
      // The write of version 1, delayed past version 2's.
      expect(await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest)).toEqual({
        applied: false,
      });
      const message = await queueMessage(h, scope, "team@other.test");
      expect(
        await h.executor.execute(scope, "claimSend", { messageId: message.id, provider: "fake" }),
      ).toMatchObject({
        status: "claimed",
        context: { providerTenant: "tenant-b" },
      });
      await h.executor.execute(scope, "upsertCustomer", { id: "bob", email: "bob@example.test" });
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
      await h.executor.execute(scope, "contractMakeLatestLive", { workflowId: "welcome" });
      await h.executor.execute(scope, "ingestEvent", { customerId: "bob", name: "signup" });
      const [fromRemoved] = (
        await h.executor.execute(scope, "listMessages", {
          customerId: "bob",
          limit: 10,
        })
      ).items;
      await expectSkippedAsUnverified(h, scope, fromRemoved!.id);
    });

    it("ignores a write of the version it already holds, and applies a newer one", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      expect(
        await h.executor.execute(scope, "replaceSenderReplica", {
          ...verifiedExampleTest,
          verifiedDomains: [],
          workspaceState: "open",
        }),
      ).toEqual({ applied: false });
      const message = await queueMessage(h, scope, "team@example.test");
      expect(
        await h.executor.execute(scope, "claimSend", { messageId: message.id, provider: "fake" }),
      ).toMatchObject({
        status: "claimed",
      });
      expect(
        await h.executor.execute(scope, "replaceSenderReplica", {
          ...verifiedExampleTest,
          version: 2,
          verifiedDomains: [],
          workspaceState: "open",
        }),
      ).toEqual({ applied: true });
    });

    it("fails closed: with no replica written, nothing is verified", async () => {
      const h = harness();
      const scope = h.newProject();
      const message = await queueMessage(h, scope, "team@example.test");
      await expectSkippedAsUnverified(h, scope, message.id);
    });

    it("keeps replicas per project: another project's verified domain does not verify this one", async () => {
      const h = harness();
      const verified = h.newProject();
      const unverified = h.newProject();
      await h.executor.execute(verified, "replaceSenderReplica", verifiedExampleTest);
      const own = await queueMessage(h, verified, "team@example.test");
      const other = await queueMessage(h, unverified, "team@example.test");
      await expectSkippedAsUnverified(h, unverified, other.id);
      expect(
        await h.executor.execute(verified, "claimSend", { messageId: own.id, provider: "fake" }),
      ).toMatchObject({
        status: "claimed",
        context: { providerTenant: "tenant-a" },
      });
    });

    // ADR 0064: a closed workspace's store does no work of its own until a reopen.
    describe("closed workspace", () => {
      const closed = { ...verifiedExampleTest, version: 2, workspaceState: "closed" as const };
      const reopened = { ...verifiedExampleTest, version: 3, workspaceState: "open" as const };
      const jobsOf = async (h: ProjectExecutorHarness, messageId: string) =>
        (await h.deliveredJobs()).filter((j) => j.messageId === messageId).length;

      it("claims nothing and keeps the message queued; its wake does nothing; a reopen resumes it", async () => {
        const h = harness();
        const scope = h.newProject();
        await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
        const message = await queueMessage(h, scope, "team@example.test");
        expect(await jobsOf(h, message.id)).toBe(1);
        expect(await h.executor.execute(scope, "replaceSenderReplica", closed)).toEqual({
          applied: true,
        });
        const claim = { messageId: message.id, provider: "fake" };
        expect(await h.executor.execute(scope, "claimSend", claim)).toEqual({
          status: "not_claimable",
          state: "queued",
        });
        // Past the claim deadline, which would enqueue the message again: the wake does nothing.
        h.clock.advance(24 * HOUR_MS);
        expect(await h.executor.execute(scope, "listDueWork", {})).toEqual({
          items: [],
          closed: true,
        });
        // An item a wake listed before the closure does nothing either: its deadline stays.
        const before = await h.executor.execute(scope, "getMessage", { id: message.id });
        await h.executor.execute(scope, "processDueItem", {
          item: { kind: "message", id: message.id },
        });
        expect(await h.executor.execute(scope, "getMessage", { id: message.id })).toEqual(before);
        await h.fireWake(scope);
        expect(await jobsOf(h, message.id)).toBe(1);
        expect(await h.executor.execute(scope, "getMessage", { id: message.id })).toMatchObject({
          state: "queued",
          attemptCount: 0,
        });
        await h.executor.execute(scope, "replaceSenderReplica", reopened);
        await h.fireWake(scope);
        expect(await jobsOf(h, message.id)).toBe(2);
        expect(await h.executor.execute(scope, "claimSend", claim)).toMatchObject({
          status: "claimed",
        });
      });

      it("hands no delivery job over while closed, and hands it over after a reopen", async () => {
        const h = harness();
        const scope = h.newProject();
        const delivered = async () =>
          (await h.deliveredJobs()).filter(
            (j) => j.projectId === scope.projectId && j.messageId === "msg_closed",
          );
        await h.executor.execute(scope, "replaceSenderReplica", closed);
        await h.executor.execute(scope, "contractOutbox", { messageId: "msg_closed" });
        h.clock.advance(60_000);
        await h.fireWake(scope);
        expect(await delivered()).toEqual([]);
        await h.executor.execute(scope, "replaceSenderReplica", reopened);
        h.clock.advance(60_000);
        await h.fireWake(scope);
        expect(await delivered()).toHaveLength(1);
      });
    });
  });
}
