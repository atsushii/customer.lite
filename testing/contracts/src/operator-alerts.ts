// SPDX-License-Identifier: AGPL-3.0-only
import {
  ALERT_WINDOW_MS,
  incidentId,
  MAX_SEND_ATTEMPTS,
  SEND_EVENT_WINDOW_MS,
  type AlertOccurrence,
  type AttemptResult,
  type ClaimSendResult,
  type OperatorAlerts,
  type ProjectScope,
} from "@customer-lite/core";
import { describe, expect, it, vi } from "vitest";
import { approvalClient } from "./approval-client";
import { projectOfSend, takeContractFault } from "./faults";
import type { ProjectExecutorHarness } from "./harness";

// Operator alerts (ADR 0034, ADR 0038) on every target: an alerting outcome
// writes its occurrence to the outbox in the transaction that records it, and
// only the drain from the store's wake hands it to OperatorAlerts, never a
// command's return. Occurrences of one incident carry one key in every project,
// so the implementation can raise one alert for it.

// The faults and holds are kept per project, as the queue faults are: another project's wake can
// raise at any time, and its raise must not take them.

/** By project: makes that many of the project's next raises throw. */
export const contractAlertFaults = new Map<string, number>();

/** By project: while set, every raise of the project's occurrences waits for it. */
export const contractAlertHolds = new Map<string, Promise<void>>();

/**
 * The operator alerts executors under contract test hand occurrences to: they append to `sink`.
 * Each raise carries one project's occurrences, from its store's wake, so its faults are that
 * project's.
 */
export function contractOperatorAlerts(sink: AlertOccurrence[]): OperatorAlerts {
  return {
    async raise(occurrences) {
      const projectId = projectOfSend(occurrences);
      if (projectId !== undefined) {
        await contractAlertHolds.get(projectId);
        if (takeContractFault(contractAlertFaults, projectId)) {
          throw new Error("contract: alerts unavailable");
        }
      }
      sink.push(...occurrences);
    },
    async raiseProvisioning() {},
    async forgetProjects() {},
    async forgetWorkspace() {},
  };
}

const HOUR = 60 * 60 * 1000;
const PROVIDER = "fake";
const SUBJECT = "Your account";
const BODY = "Hello there";

/** A project with `count` queued messages, one per customer `c1`, `c2`, …. */
export async function queuedMessages(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  count = 1,
): Promise<string[]> {
  await h.executor.execute(scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: null,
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
        { id: "mail", type: "send_email", from: "team@example.test", subject: SUBJECT, body: BODY },
      ],
    },
  });
  const client = approvalClient(h, scope);
  await client.activate("welcome");
  const ids: string[] = [];
  for (let n = 1; n <= count; n += 1) {
    const customerId = `c${n}`;
    await h.executor.execute(scope, "upsertCustomer", {
      id: customerId,
      email: `${customerId}@example.test`,
    });
    await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
    const [message] = (await h.executor.execute(scope, "listMessages", { customerId, limit: 1 }))
      .items;
    ids.push(message!.id);
  }
  return ids;
}

async function claim(h: ProjectExecutorHarness, scope: ProjectScope, messageId: string) {
  const claimed: ClaimSendResult = await h.executor.execute(scope, "claimSend", {
    messageId,
    provider: PROVIDER,
  });
  if (claimed.status !== "claimed") throw new Error(`not claimed: ${JSON.stringify(claimed)}`);
  return claimed;
}

/** Claims the message and records `result` for the attempt. */
export async function attempt(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  messageId: string,
  result: AttemptResult,
) {
  const claimed = await claim(h, scope, messageId);
  await h.executor.execute(scope, "recordOutcome", {
    messageId,
    attemptId: claimed.tags.attemptId,
    tracked: { clicks: false, opens: false },
    result,
  });
  return claimed;
}

/** The project's occurrences handed over so far, after firing its wake, which is what drains them. */
export async function alertsOf(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
): Promise<AlertOccurrence[]> {
  await h.fireWake(scope);
  return (await h.raisedAlerts()).filter((a) => a.projectId === scope.projectId);
}

const windowOf = (at: number) => at - (at % ALERT_WINDOW_MS);
const unavailable: AttemptResult = { status: "unavailable", providerReason: "sending_paused" };

export function describeOperatorAlerts(harness: () => ProjectExecutorHarness): void {
  describe("operator alerts", () => {
    it("hands an unavailable outcome's occurrence to the alerts after it is recorded", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      await attempt(h, scope, messageId!, unavailable);
      const at = h.clock.now();
      await vi.waitFor(async () =>
        expect(await alertsOf(h, scope)).toEqual([
          {
            v: 1,
            kind: "alert",
            incident: {
              provider: PROVIDER,
              condition: "queued:provider_unavailable",
              providerReason: "sending_paused",
              windowStart: windowOf(at),
            },
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            messageId,
            at,
          },
        ]),
      );
      // Delivery jobs stay apart from alert occurrences.
      expect((await h.deliveredJobs()).every((job) => job.kind === "deliver")).toBe(true);
    });

    it("gives every occurrence of one incident the same key, without the project, in every project", async () => {
      const h = harness();
      const a = h.newProject();
      const b = h.newProject();
      for (const scope of [a, b]) {
        for (const messageId of await queuedMessages(h, scope, 2)) {
          await attempt(h, scope, messageId, unavailable);
        }
      }
      const occurrences = [...(await alertsOf(h, a)), ...(await alertsOf(h, b))];
      // One per message, so the implementation can raise one alert per incident.
      expect(occurrences).toHaveLength(4);
      expect(new Set(occurrences.map((o) => incidentId(o.incident))).size).toBe(1);
      const key = JSON.stringify(occurrences[0]!.incident);
      expect(key).not.toContain(a.projectId);
      expect(key).not.toContain(a.workspaceId);
    });

    it("raises nothing for an outcome whose transaction rolls back", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      const claimed = await claim(h, scope, messageId!);
      await expect(
        h.executor.execute(scope, "contractRecordOutcomeThenThrow", {
          messageId: messageId!,
          attemptId: claimed.tags.attemptId,
          tracked: { clicks: false, opens: false },
          result: unavailable,
        }),
      ).rejects.toThrow("contract: rollback");
      h.clock.advance(60_000);
      await h.fireWake(scope);
      expect(await alertsOf(h, scope)).toEqual([]);
      expect(await h.executor.execute(scope, "getMessage", { id: messageId! })).toMatchObject({
        state: "sending",
      });
    });

    it("keeps occurrences while the alerts fail, hands them over once they recover, and never holds back delivery", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      // More failures than the first wakes' drains use up.
      contractAlertFaults.set(scope.projectId, 3);
      try {
        await attempt(h, scope, messageId!, unavailable);
        await h.executor.execute(scope, "contractOutbox", { messageId: "msg_beside_alerts" });
        expect(
          (await h.deliveredJobs()).filter(
            (j) => j.projectId === scope.projectId && j.messageId === "msg_beside_alerts",
          ),
        ).toHaveLength(1);
        for (let wake = 0; wake < 5 && (await alertsOf(h, scope)).length === 0; wake += 1) {
          h.clock.advance(60_000);
          await h.fireWake(scope);
        }
        expect(contractAlertFaults.get(scope.projectId)).toBe(0);
      } finally {
        // A failure above must not leave faults for the tests after it.
        contractAlertFaults.delete(scope.projectId);
      }
      expect((await alertsOf(h, scope)).map((o) => o.messageId)).toEqual([messageId]);
    });

    it("never makes a command wait for OperatorAlerts: a hanging raise delays no command", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      let release = () => {};
      contractAlertHolds.set(scope.projectId, new Promise<void>((resolve) => (release = resolve)));
      try {
        // A command that waited for the raise would hang here until the test times out.
        await attempt(h, scope, messageId!, unavailable);
        await h.executor.execute(scope, "contractOutbox", { messageId: "msg_beside_hang" });
        expect(
          (await h.deliveredJobs()).filter(
            (j) => j.projectId === scope.projectId && j.messageId === "msg_beside_hang",
          ),
        ).toHaveLength(1);
      } finally {
        contractAlertHolds.delete(scope.projectId);
        release();
      }
      await vi.waitFor(async () =>
        expect((await alertsOf(h, scope)).map((o) => o.messageId)).toEqual([messageId]),
      );
    });

    it("keeps a project's alert fault and hold to it: another project's raise takes neither", async () => {
      const h = harness();
      const mine = h.newProject();
      const other = h.newProject();
      const [messageId] = await queuedMessages(h, other);
      let release = () => {};
      contractAlertFaults.set(mine.projectId, 1);
      contractAlertHolds.set(mine.projectId, new Promise<void>((resolve) => (release = resolve)));
      try {
        await attempt(h, other, messageId!, unavailable);
        // A shared hold would make this wake wait until the test times out; a shared fault would
        // fail its raise and leave the occurrence undelivered.
        expect((await alertsOf(h, other)).map((o) => o.messageId)).toEqual([messageId]);
        expect(contractAlertFaults.get(mine.projectId)).toBe(1);
      } finally {
        contractAlertFaults.delete(mine.projectId);
        contractAlertHolds.delete(mine.projectId);
        release();
      }
    });

    it("backs off while only alert occurrences are left: no retry within seconds, one within a minute", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      contractAlertFaults.set(scope.projectId, 100);
      try {
        await attempt(h, scope, messageId!, unavailable);
        await h.fireWake(scope);
        expect(contractAlertFaults.get(scope.projectId)).toBe(99);
        // A delivery job's retry delay would retry it here.
        h.clock.advance(10_000);
        await h.fireWake(scope);
        expect(contractAlertFaults.get(scope.projectId)).toBe(99);
        h.clock.advance(50_000);
        await h.fireWake(scope);
        expect(contractAlertFaults.get(scope.projectId)).toBe(98);
      } finally {
        contractAlertFaults.delete(scope.projectId);
      }
      h.clock.advance(60_000);
      expect((await alertsOf(h, scope)).map((o) => o.messageId)).toEqual([messageId]);
    });

    it("keeps the backoff however often the store is woken early: alerts are retried once a minute", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      contractAlertFaults.set(scope.projectId, 100);
      try {
        await attempt(h, scope, messageId!, unavailable);
        await h.fireWake(scope);
        expect(contractAlertFaults.get(scope.projectId)).toBe(99);
        // Early wakes every 10 seconds for two minutes must not add retries of their own.
        for (let poll = 0; poll < 12; poll += 1) {
          h.clock.advance(10_000);
          await h.fireWake(scope);
        }
        expect(contractAlertFaults.get(scope.projectId)).toBe(97);
      } finally {
        contractAlertFaults.delete(scope.projectId);
      }
    });

    it("alerts a permanent rejection as a bad request, and no other permanent rejection", async () => {
      const h = harness();
      const scope = h.newProject();
      const [bad, rejected] = await queuedMessages(h, scope, 2);
      await attempt(h, scope, bad!, {
        status: "rejected",
        retryable: false,
        providerReason: "bad_request",
      });
      await attempt(h, scope, rejected!, {
        status: "rejected",
        retryable: false,
        providerReason: "message_rejected",
      });
      expect(
        (await alertsOf(h, scope)).map((o) => [
          o.messageId,
          o.incident.condition,
          o.incident.providerReason,
        ]),
      ).toEqual([[bad, "failed:provider_rejected", "bad_request"]]);
    });

    it("alerts every unknown outcome: the provider's, an adapter error, and an expired lease", async () => {
      const h = harness();
      const scope = h.newProject();
      const [provider, adapter, lease] = await queuedMessages(h, scope, 3);
      await attempt(h, scope, provider!, { status: "unknown", providerReason: "provider_5xx" });
      await attempt(h, scope, adapter!, { status: "adapter_error" });
      await claim(h, scope, lease!);
      h.clock.advance(10 * 60 * 1000);
      await h.fireWake(scope);
      expect(
        (await alertsOf(h, scope)).map((o) => [
          o.messageId,
          o.incident.condition,
          o.incident.providerReason,
        ]),
      ).toEqual([
        [provider, "unknown:provider", "provider_5xx"],
        [adapter, "unknown:adapter_error", null],
        [lease, "unknown:lease_expired", null],
      ]);
    });

    it("alerts an unknown outcome again when it expires unresolved after 72 hours", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      await attempt(h, scope, messageId!, { status: "unknown", providerReason: "timeout" });
      h.clock.advance(72 * HOUR);
      await h.fireWake(scope);
      expect((await alertsOf(h, scope)).map((o) => o.incident.condition)).toEqual([
        "unknown:provider",
        "failed:outcome_unknown",
      ]);
    });

    it("alerts a message failed as retries_exhausted after throttled rejections, and not the retries before", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      const throttled: AttemptResult = {
        status: "rejected",
        retryable: true,
        providerReason: "throttled",
      };
      for (let n = 1; n <= MAX_SEND_ATTEMPTS; n += 1) {
        await attempt(h, scope, messageId!, throttled);
        if (n < MAX_SEND_ATTEMPTS) expect(await alertsOf(h, scope)).toEqual([]);
        h.clock.advance(2 * HOUR);
      }
      expect(await h.executor.execute(scope, "getMessage", { id: messageId! })).toMatchObject({
        state: "failed",
        reason: "retries_exhausted",
      });
      expect((await alertsOf(h, scope)).map((o) => o.incident)).toEqual([
        expect.objectContaining({
          condition: "failed:retries_exhausted",
          providerReason: "throttled",
        }),
      ]);
    });

    it("alerts once when an accepted send's Send event does not arrive within the window", async () => {
      const h = harness();
      const scope = h.newProject();
      const [missing, arrived] = await queuedMessages(h, scope, 2);
      const acceptedAt = h.clock.now();
      await attempt(h, scope, missing!, { status: "accepted", providerMessageId: "pm_missing" });
      const sent = await attempt(h, scope, arrived!, {
        status: "accepted",
        providerMessageId: "pm_arrived",
      });
      await h.executor.execute(scope, "applyProviderEvents", {
        events: [
          {
            providerEventId: "ev_send",
            type: "send",
            providerMessageId: "pm_arrived",
            occurredAt: acceptedAt,
            tags: sent.tags,
          },
        ],
      });

      h.clock.set(acceptedAt + SEND_EVENT_WINDOW_MS - 1);
      await h.fireWake(scope);
      expect(await alertsOf(h, scope)).toEqual([]);

      h.clock.set(acceptedAt + SEND_EVENT_WINDOW_MS);
      await h.fireWake(scope);
      h.clock.advance(HOUR);
      await h.fireWake(scope);
      expect(
        (await alertsOf(h, scope)).map((o) => [
          o.messageId,
          o.incident.condition,
          o.incident.provider,
        ]),
      ).toEqual([[missing, "accepted:send_event_missing", PROVIDER]]);
      // ADR 0011's budget settlement deadline follows; reaching it raises nothing more.
      expect(await h.executor.execute(scope, "getMessage", { id: missing! })).toMatchObject({
        state: "accepted",
        deadlineAt: acceptedAt + 72 * HOUR,
      });
      h.clock.set(acceptedAt + 72 * HOUR);
      await h.fireWake(scope);
      expect(await alertsOf(h, scope)).toHaveLength(1);
      expect(await h.executor.execute(scope, "getMessage", { id: missing! })).toMatchObject({
        state: "accepted",
        deadlineAt: null,
      });
    });

    it("carries IDs and codes only: no address, content, or provider text", async () => {
      const h = harness();
      const scope = h.newProject();
      const [coded, texted] = await queuedMessages(h, scope, 2);
      await attempt(h, scope, coded!, unavailable);
      await attempt(h, scope, texted!, {
        status: "unknown",
        providerReason: "Mailbox c2@example.test said: try later",
      });
      const occurrences = await alertsOf(h, scope);
      expect(occurrences).toHaveLength(2);
      const text = JSON.stringify(occurrences);
      for (const personal of ["@", "example.test", SUBJECT, BODY, "try later"]) {
        expect(text).not.toContain(personal);
      }
      expect(occurrences[1]!.incident.providerReason).toBe("invalid_provider_reason");
    });
  });
}
