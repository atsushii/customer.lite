// SPDX-License-Identifier: AGPL-3.0-only
import { advanceRun } from "../engine/run";
import { deriveId } from "../hash";
import { logError } from "../log";
import { readPage, type Page, type PagePosition } from "../page";
import type { ProjectCommand } from "../ports";
import type { Attributes, EventRecord, RunRecord } from "../records";

export type IngestEventResult =
  { status: "accepted"; eventId: string; duplicate: boolean } | { status: "customer_not_found" };

/**
 * Stores an event and starts the runs it triggers. A replay (the same
 * idempotency key) resolves to the original event ID and changes nothing
 * (ADR 0017). An event-triggered run's ID is derived from the project, the
 * workflow, and the event, so a replay can never start a second run.
 */
export const ingestEvent: ProjectCommand<
  {
    customerId: string;
    name: string;
    properties?: Attributes | undefined;
    idempotencyKey?: string | undefined;
  },
  IngestEventResult
> = async (tx, input, env) => {
  const now = env.clock.now();
  const eventId =
    input.idempotencyKey === undefined
      ? env.ids.next("evt")
      : deriveId("evt", env.scope.projectId, input.idempotencyKey);

  const customer = await tx.customers.get(input.customerId);
  if (customer === null) return { status: "customer_not_found" };

  const inserted = await tx.events.insertIfAbsent({
    id: eventId,
    customerId: input.customerId,
    name: input.name,
    properties: input.properties ?? {},
    idempotencyKey: input.idempotencyKey ?? null,
    receivedAt: now,
  });
  if (!inserted) return { status: "accepted", eventId, duplicate: true };

  for (const workflow of await tx.workflows.listActive()) {
    // Runs start on the live version only; a saved but unpublished version waits (ADR 0033).
    if (workflow.liveVersion === null) {
      // An active workflow always has a live version. One without it (for example
      // activated by code older than ADR 0033 after a rollback) starts no runs
      // until it is activated again, and the broken invariant is reported.
      logError(
        `invariant broken: active workflow ${workflow.id} of project ${env.scope.projectId} has no live version; event ${eventId} started no run of it`,
      );
      continue;
    }
    const version = await tx.workflows.getVersion(workflow.id, workflow.liveVersion);
    if (
      version === null ||
      version.definition.trigger.type !== "event" ||
      version.definition.trigger.event !== input.name
    )
      continue;

    const run: RunRecord = {
      id: deriveId("run", env.scope.projectId, workflow.id, eventId),
      workflowId: workflow.id,
      version: version.version,
      activationEpoch: workflow.activationEpoch,
      customerId: input.customerId,
      eventId,
      status: "active",
      reason: null,
      currentStepId: null,
      wakeAt: null,
      wakeFailures: 0,
      quarantinedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const entered = await tx.entries.tryEnter({
      runId: run.id,
      workflowId: workflow.id,
      customerId: input.customerId,
      activationEpoch: workflow.activationEpoch,
    });
    if (!entered) {
      await tx.stepLogs.append({
        runId: run.id,
        stepId: "trigger",
        outcome: "skipped:already_active",
        messageId: null,
        at: now,
      });
      continue;
    }
    // The run ID derives from a newly stored event, so it cannot exist yet; if it
    // did, failing the command rolls back the entry instead of leaving it active.
    if (!(await tx.runs.insertIfAbsent(run))) throw new Error(`run ${run.id} already exists`);
    await tx.stepLogs.append({
      runId: run.id,
      stepId: "trigger",
      outcome: "started",
      messageId: null,
      at: now,
    });
    await advanceRun(tx, env, run, version.definition);
  }
  return { status: "accepted", eventId, duplicate: false };
};

/** A page of the project's events, or of one customer's, the newest received first. */
export const listEvents: ProjectCommand<
  { customerId: string | null; limit: number; after: PagePosition | null },
  Page<EventRecord>
> = (tx, input) =>
  readPage(
    input.limit,
    (limit) => tx.events.list({ customerId: input.customerId, limit, after: input.after }),
    (e) => ({ at: e.receivedAt, id: e.id }),
  );
