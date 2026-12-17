// SPDX-License-Identifier: AGPL-3.0-only
import type {
  AlertOccurrence,
  AttemptResult,
  ChangeRecord,
  DeliveryJob,
  EventRecord,
  IdGenerator,
  ProjectCommand,
  ProjectExecutor,
  ProjectScope,
  ProjectTx,
  ReentryPolicy,
  SendApprovalLinkRecord,
  SendApprovalRecord,
  TrackingSettings,
  MessageEvent,
  UpsertWorkflowResult,
  WebhookBatchJob,
  WorkflowVersionRecord,
  WorkflowView,
} from "@customer-lite/core";
import { projectCommands } from "@customer-lite/core";
import { makeLatestLive, type ManualClock } from "@customer-lite/core/testing";

// The commands and the harness every ProjectExecutor contract suite runs with.

const job = (scope: ProjectScope, messageId: string): DeliveryJob => ({
  v: 1,
  kind: "deliver",
  workspaceId: scope.workspaceId,
  projectId: scope.projectId,
  messageId,
});

const bumpCounter = async (
  tx: Parameters<ProjectCommand<unknown, unknown>>[0],
  id: string,
  now: number,
) => {
  const current = await tx.customers.get(id);
  const n = Number(current?.attributes.n ?? 0);
  await tx.customers.put({
    id,
    email: null,
    attributes: { n: n + 1 },
    unsubscribedAt: null,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
  });
};

/** Core's commands plus probes that exercise the executor through ProjectTx only. */
export const contractCommands = {
  ...projectCommands,
  contractIncrement: (async (tx, _input, env) => {
    await bumpCounter(tx, "counter", env.clock.now());
  }) satisfies ProjectCommand<Record<string, never>, void>,
  contractWriteThenThrow: (async (tx, input, env) => {
    await bumpCounter(tx, "doomed", env.clock.now());
    await tx.outbox(job(env.scope, "msg_doomed"));
    await tx.wakeAt(input.wakeAt);
    throw new Error("contract: rollback");
  }) satisfies ProjectCommand<{ wakeAt: number }, void>,
  /** Records an outcome as `recordOutcome` does, then fails, so the transaction rolls back. */
  contractRecordOutcomeThenThrow: (async (tx, input, env) => {
    await projectCommands.recordOutcome(tx, input, env);
    throw new Error("contract: rollback");
  }) satisfies ProjectCommand<
    {
      messageId: string;
      attemptId: string;
      tracked: { clicks: boolean; opens: boolean };
      result: AttemptResult;
    },
    void
  >,
  /** Claims a send, and fails while it reads the event it fills in. */
  contractClaimSendEventReadThrows: (async (tx, input, env) => {
    const events = new Proxy(tx.events, {
      get: (target, key, receiver) =>
        key === "get"
          ? () => Promise.reject(new Error("contract: event read"))
          : Reflect.get(target, key, receiver),
    });
    const failing = new Proxy(tx, {
      get: (target, key, receiver) =>
        key === "events" ? events : Reflect.get(target, key, receiver),
    });
    await projectCommands.claimSend(failing, input, env);
  }) satisfies ProjectCommand<{ messageId: string; provider: string }, void>,
  /** Saves a workflow's first version as `upsertWorkflow` does, then fails, so it rolls back. */
  contractRecordChangeThenThrow: (async (tx, _input, env) => {
    await projectCommands.upsertWorkflow(
      tx,
      {
        id: "doomed",
        name: "Doomed",
        definition: {
          trigger: { type: "event", event: "doomed" },
          steps: [{ id: "end", type: "exit" }],
        },
        by: { kind: "project_key", id: "key_contract" },
      },
      env,
    );
    throw new Error("contract: rollback");
  }) satisfies ProjectCommand<Record<string, never>, void>,
  /**
   * Stores a change as a newer build might: a kind, or a principal, this build does not know.
   * The input is spread over a version_saved change made by a key.
   */
  contractInsertChange: (async (tx, input, env) => {
    await tx.changes.insert({
      kind: "version_saved",
      workflowId: "later",
      version: 1,
      id: env.ids.next("chg"),
      createdAt: env.clock.now(),
      by: { kind: "project_key", id: "key_contract" },
      ...input,
    } as unknown as ChangeRecord);
  }) satisfies ProjectCommand<Record<string, unknown>, void>,
  /** The tracking settings as stored, null when the project never set them. */
  contractStoredTracking: ((tx) => tx.projectSettings.getTracking()) satisfies ProjectCommand<
    Record<string, never>,
    TrackingSettings | null
  >,
  contractOutbox: (async (tx, input, env) => {
    await tx.outbox(job(env.scope, input.messageId));
  }) satisfies ProjectCommand<{ messageId: string }, void>,
  contractScheduleWake: (async (tx, input) => {
    await tx.wakeAt(input.at);
  }) satisfies ProjectCommand<{ at: number }, void>,
  contractRecordWake: (async (tx, _input, env) => {
    await bumpCounter(tx, "wakes", env.clock.now());
  }) satisfies ProjectCommand<Record<string, never>, void>,
  contractWorkflowVersion: (async (tx, input) =>
    tx.workflows.getVersion(input.workflowId, input.version)) satisfies ProjectCommand<
    { workflowId: string; version: number },
    WorkflowVersionRecord | null
  >,
  /** Seeds the large recipient-cap fixture in bounded store transactions. */
  contractScheduleMembers: (async (tx, { start, count }, env) => {
    const at = env.clock.now();
    for (let i = start; i < start + count; i++) {
      await tx.customers.put({
        id: "member" + i,
        email: `member${i}@example.test`,
        attributes: { member: true },
        createdAt: at,
        updatedAt: at,
        unsubscribedAt: null,
      });
    }
  }) satisfies ProjectCommand<{ start: number; count: number }, void>,
  /** Saves `count` event workflows as `upsertWorkflow` does, in one store transaction. */
  contractSaveWorkflows: (async (tx, { prefix, count }, env) => {
    for (let i = 0; i < count; i++) {
      await projectCommands.upsertWorkflow(
        tx,
        {
          id: prefix + i,
          name: "Welcome",
          definition: {
            trigger: { type: "event", event: prefix },
            steps: [{ id: "done", type: "exit" }],
          },
          by: { kind: "project_key", id: "key_contract" },
        },
        env,
      );
    }
  }) satisfies ProjectCommand<{ prefix: string; count: number }, void>,
  /** What a stop (not built yet, ADR 0017) does to the workflow row. */
  contractStopWorkflow: (async (tx, input) => {
    const workflow = await tx.workflows.get(input.workflowId);
    if (workflow) await tx.workflows.put({ ...workflow, status: "stopped" });
  }) satisfies ProjectCommand<{ workflowId: string }, void>,
  /**
   * Moves a run to a step its pinned version does not have, as a version saved without the step
   * would leave it if versions could change; its next wake fails it with `step_missing`.
   */
  contractMoveRunToStep: (async (tx, input) => {
    const run = await tx.runs.get(input.runId);
    if (run) await tx.runs.put({ ...run, currentStepId: input.stepId });
  }) satisfies ProjectCommand<{ runId: string; stepId: string }, void>,
  /** Changes the re-entry policy, which only a stopped workflow may do once that is built. */
  contractSetReentryPolicy: (async (tx, input) => {
    const workflow = await tx.workflows.get(input.workflowId);
    if (workflow) {
      await tx.workflows.put({ ...workflow, reentryPolicy: input.policy as ReentryPolicy });
    }
  }) satisfies ProjectCommand<{ workflowId: string; policy: string }, void>,
  /** Binds a stored approval to another definition hash than its version's. */
  contractRebindApproval: (async (tx, input) => {
    const approval = await tx.sendApprovals.get(input.approvalId);
    if (approval) await tx.sendApprovals.put({ ...approval, definitionHash: input.definitionHash });
  }) satisfies ProjectCommand<{ approvalId: string; definitionHash: string }, void>,
  contractApprovalLinks: (async (tx, input) =>
    tx.sendApprovals.listLinks(input.approvalId)) satisfies ProjectCommand<
    { approvalId: string },
    SendApprovalLinkRecord[]
  >,
  /** What a concurrent request's commit does to a link before its own delivery: a new secret, not yet delivered. */
  contractRemintLink: (async (tx, input) => {
    const link = await tx.sendApprovals.getLink(input.linkId);
    if (link)
      await tx.sendApprovals.putLink({ ...link, secretHash: "f".repeat(64), mailedAt: null });
  }) satisfies ProjectCommand<{ linkId: string }, void>,
  /**
   * Makes the latest version live without an approval, as an approval decided
   * before its sender's domain was removed did, so a message can be queued from
   * a domain the replica does not verify.
   */
  contractMakeLatestLive: (async (tx, input, env) => {
    const workflow = await tx.workflows.get(input.workflowId);
    const live = workflow && makeLatestLive(workflow, env.clock.now());
    if (live) await tx.workflows.put(live);
  }) satisfies ProjectCommand<{ workflowId: string }, void>,
  contractEvent: (async (tx, input) => tx.events.get(input.id)) satisfies ProjectCommand<
    { id: string },
    EventRecord | null
  >,
  /** Points a run at another event, as a store that lost or mixed up its trigger event would. */
  contractSetRunEvent: (async (tx, input) => {
    const run = await tx.runs.get(input.runId);
    if (run) await tx.runs.put({ ...run, eventId: input.eventId });
  }) satisfies ProjectCommand<{ runId: string; eventId: string }, void>,
  contractIsSuppressed: (async (tx, input) =>
    tx.suppressions.has(input.address)) satisfies ProjectCommand<{ address: string }, boolean>,
  /** What another transaction using the token does: marks it used, if it is unused. */
  contractMarkSendConfirmationUsed: (async (tx, input, env) =>
    tx.sendConfirmations.markUsed(input.tokenHash, env.clock.now())) satisfies ProjectCommand<
    { tokenHash: string },
    boolean
  >,
  /**
   * Runs a core command with a transaction that counts the preview's costly
   * query, `events.countCustomersSince`, so a test can check which paths run it.
   */
  contractCountingQueries: (async (tx, input, env) => {
    let countCustomersSince = 0;
    const events = new Proxy(tx.events, {
      get: (target, key, receiver) =>
        key === "countCustomersSince"
          ? (...args: Parameters<ProjectTx["events"]["countCustomersSince"]>) => {
              countCustomersSince += 1;
              return target.countCustomersSince(...args);
            }
          : Reflect.get(target, key, receiver),
    });
    const counted = new Proxy(tx, {
      get: (target, key, receiver) =>
        key === "events" ? events : Reflect.get(target, key, receiver),
    });
    const command = (
      projectCommands as unknown as Record<string, ProjectCommand<unknown, unknown>>
    )[input.command]!;
    return { output: await command(counted, input.input, env), countCustomersSince };
  }) satisfies ProjectCommand<
    { command: string; input: unknown },
    { output: unknown; countCustomersSince: number }
  >,
  /** Writes `count` webhook outbox rows for one endpoint, as the producer would, each its own event. */
  contractWebhookRows: (async (tx, input) => {
    for (let n = 0; n < input.count; n += 1) {
      await tx.webhookOutbox({
        endpointId: input.endpointId,
        event: { ...input.event, id: `${input.event.id}_${n}` },
      });
    }
  }) satisfies ProjectCommand<{ endpointId: string; count: number; event: MessageEvent }, void>,
  contractLatestPendingApproval: (async (tx, input) =>
    tx.sendApprovals.latestPending(input.workflowId, input.version)) satisfies ProjectCommand<
    { workflowId: string; version: number },
    SendApprovalRecord | null
  >,
};
export type ContractCommands = typeof contractCommands;

/** The workflow a save without `expectedLatestVersion` wrote, which nothing refuses. */
export function savedWorkflow(result: UpsertWorkflowResult): WorkflowView {
  if (result.status !== "saved") throw new Error("a save without a precondition was refused");
  return result.workflow;
}

/** A sender replica under which the contract workflows' `team@example.test` may send (ADR 0034). */
export const verifiedExampleTest = {
  version: 1,
  providerTenant: "tenant-a",
  providerRegion: "eu-west-1",
  verifiedDomains: ["example.test"],
  workspaceState: "open" as const,
};

export interface ProjectExecutorHarness {
  executor: ProjectExecutor<ContractCommands>;
  clock: ManualClock;
  /** The IdGenerator the target wires in production; action handlers mint secrets with it. */
  ids: IdGenerator;
  /** Every row of every table in the project's store, as text, to check what is stored. */
  storedText(scope: ProjectScope): Promise<string>;
  /** A scope for a project not used by any other test. */
  newProject(): ProjectScope;
  /** Jobs that reached the delivery queue so far. */
  deliveredJobs(): Promise<DeliveryJob[]>;
  /** Alert occurrences that reached `OperatorAlerts` so far. */
  raisedAlerts(): Promise<AlertOccurrence[]>;
  /** Each send that reached the webhooks queue so far, as its batches (ADR 0059). */
  webhookSends(): Promise<WebhookBatchJob[][]>;
  /**
   * Fires the project's platform wake now (for example the DO alarm), whether
   * or not it is due. A failing wake handler must not make this reject.
   */
  fireWake(scope: ProjectScope): Promise<void>;
}
