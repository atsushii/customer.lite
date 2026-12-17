// SPDX-License-Identifier: AGPL-3.0-only
import type {
  SavedAudience,
  Attributes,
  ChangeRecord,
  CustomerRecord,
  EngagementRecord,
  DeliveryStatus,
  EventRecord,
  MessageListItem,
  MessageRecord,
  MessageStatus,
  OutboxEntry,
  OnceOccurrence,
  ScheduleFailure,
  ProjectTx,
  ReentryPolicy,
  RunRecord,
  RunStatus,
  SendApprovalLinkRecord,
  SendApprovalRecord,
  StoredSendApprovalStatus,
  UserPause,
  WorkflowDefinition,
  WorkflowRecord,
  WorkflowStatus,
  WorkflowVersionRecord,
} from "@customer-lite/core";
import { FAILED_OCCURRENCE_STATES, WEBHOOK_BATCH_WAIT_MS } from "@customer-lite/core";
import { sql, type Kysely, type Selectable } from "kysely";
import { changeFromRow, changeToRow, principalFromColumns, principalUserId } from "./change-rows";
import { countMessages } from "./message-counts";
import { countEndedAtSteps, countReachedSteps, countStartedRuns, firstRuns } from "./run-counts";
import { messageListQueries, type MessageListRow } from "./message-list";
import { runListQueries } from "./run-list";
import { readScannedPage } from "./scanned-page";
import { earliestWakeAt, takeWakeSequence, workspaceStateOf, writeWake } from "./store-queue";
import { webhookEndpointFromRow, webhookEndpointToRow } from "./webhook-endpoint-rows";
import { MESSAGE_WAITING, type DB } from "./schema";
import type { StoreDialect } from "./store-dialect";

// Repositories take a Kysely<DB> and never call db.transaction(); the target's
// transaction runner owns the transaction (ADR 0010). Every query is filtered by
// the project the transaction was opened for, and types are normalized here.

function audienceFromRow(row: Selectable<DB["audiences"]>): SavedAudience {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    condition: JSON.parse(row.condition) as SavedAudience["condition"],
  };
}
type Row<T extends keyof DB> = Selectable<DB[T]>;

/**
 * A recorded click's link. The column is null for an open, which has none; a
 * click always has one, so a null here is a broken row, never link 0.
 */
const clickLinkIndex = (linkIndex: number | null): number => {
  if (linkIndex === null) throw new Error("a recorded click has no link index");
  return linkIndex;
};

/** The kind and link of a recorded click or open, as its row holds them. */
const engagementTarget = (
  kind: string,
  linkIndex: number | null,
): { kind: "click"; linkIndex: number } | { kind: "open"; linkIndex: null } => {
  if (kind === "click") return { kind, linkIndex: clickLinkIndex(linkIndex) };
  if (kind === "open" && linkIndex === null) return { kind, linkIndex };
  throw new Error(`a recorded ${kind} is not a click or an open without a link`);
};

const customerFromRow = (r: Row<"customers">): CustomerRecord => ({
  id: r.id,
  email: r.email,
  attributes: JSON.parse(r.attributes) as Attributes,
  unsubscribedAt: r.unsubscribed_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/**
 * The newest created customer whose email, lower-cased, is `email`: an equality on the
 * `customers_email` index, read in its order, so it reads one row.
 */
export const customerByEmailQuery = (projectId: string, email: string) =>
  sql<Row<"customers">>`SELECT * FROM customers
    WHERE project_id = ${projectId} AND lower(email) = ${email}
    ORDER BY created_at DESC, id DESC LIMIT 1`;

/** How many of a workflow's messages wait with `reason`: one range of the partial index of migration 29. */
export const waitingCountQuery = (projectId: string, workflowId: string, reason: string) =>
  sql<{ n: number }>`SELECT count(*) AS n FROM messages
    WHERE project_id = ${projectId} AND ${sql.raw(MESSAGE_WAITING)}
      AND reason = ${reason} AND workflow_id = ${workflowId}`;

/** The `waiting:paused` messages whose workflow is not paused, through the partial index of migration 29. */
const pausedOfUnpausedWorkflows = (projectId: string) =>
  sql`project_id = ${projectId} AND ${sql.raw(MESSAGE_WAITING)} AND reason = 'paused'
      AND workflow_id IN (SELECT id FROM workflows WHERE project_id = ${projectId} AND paused_at IS NULL)`;

/**
 * The `waiting:paused` messages a resume releases: through the partial index of migration 29, one
 * range per workflow that is not paused, in the index's order, so the messages a paused workflow
 * still holds are never read. Its "not paused" is the workflow's half of `isHeldByPause` in SQL;
 * `listDueWork` lists none while the project's sending is paused, which is the other half. Change
 * them together, or a release listed here is never processed and the wake lists it again each
 * round. One whose release failed is left to its back-off: the deadline that `deferDueItem` set
 * releases it (ADR 0011).
 */
export const pausedToReleaseQuery = (projectId: string, limit: number) =>
  sql<Row<"messages">>`SELECT * FROM messages
    WHERE ${pausedOfUnpausedWorkflows(projectId)} AND wake_failures = 0
    ORDER BY workflow_id, first_waiting_at, id LIMIT ${limit}`;

/**
 * The `waiting:plan_limit` messages a wake of the budget releases (ADR 0013), through the partial
 * index of migration 29 in its order. One whose release failed is left to its back-off, as
 * `pausedToReleaseQuery` leaves it.
 */
export const planLimitedToReleaseQuery = (projectId: string, limit: number) =>
  sql<Row<"messages">>`SELECT * FROM messages
    WHERE project_id = ${projectId} AND ${sql.raw(MESSAGE_WAITING)} AND reason = 'plan_limit'
      AND wake_failures = 0
    ORDER BY workflow_id, first_waiting_at, id LIMIT ${limit}`;

/**
 * The expired leases left to report (ADR 0013), through the partial index of those leases, so a
 * wake's listing does not grow with the leases the store ever installed. The count reported is the
 * units consumed or still held. The store-migration contract test pins this plan.
 */
export const leasesToReportQuery = (projectId: string, at: number, limit: number) =>
  sql<{ grant_id: string; reserved: number }>`SELECT grant_id, reserved FROM send_budget_leases
    WHERE project_id = ${projectId} AND expires_at <= ${at}
      AND (reported IS NULL OR reserved < reported)
    ORDER BY expires_at, grant_id LIMIT ${limit}`;

/**
 * How many messages `pausedToReleaseQuery` releases over all its rounds, those backed off
 * included: what a resume of the project's sending releases. Named, since a count has no order to
 * lead the planner to the partial index, and another index of `state` and `reason` would read the
 * messages paused workflows hold too. SQLite's `INDEXED BY` makes a missing index an error rather
 * than a scan; the store-migration contract test pins this plan.
 */
export const pausedToReleaseCountQuery = (dialect: StoreDialect, projectId: string) =>
  sql<{ n: number }>`SELECT count(*) AS n FROM messages ${dialect.indexHint("messages_waiting")}
    WHERE ${pausedOfUnpausedWorkflows(projectId)}`;

const eventFromRow = (r: Row<"events">): EventRecord => ({
  id: r.id,
  customerId: r.customer_id,
  name: r.name,
  properties: JSON.parse(r.properties) as Attributes,
  idempotencyKey: r.idempotency_key,
  receivedAt: r.received_at,
});

/** The columns a pause is stored in: the time, and who paused it in three columns. */
type PauseColumns = Pick<
  Row<"workflows">,
  "paused_at" | "paused_by_kind" | "paused_by_id" | "paused_by_user_id"
>;

/** A workflow's or the project's pause as its row holds it (ADR 0044); null while not paused. */
function pausedFromRow(r: PauseColumns, of: "workflow" | "project"): UserPause | null {
  if (r.paused_at === null) return null;
  const by =
    r.paused_by_kind === null || r.paused_by_id === null
      ? null
      : principalFromColumns(r.paused_by_kind, r.paused_by_id, r.paused_by_user_id);
  // Only an API caller pauses, so this is a broken row: it fails rather than read as resumed.
  if (by === null || by.kind === "approver") {
    throw new Error(`a paused ${of} without the caller who paused it`);
  }
  return { at: r.paused_at, by };
}

/** A pause in the columns `pausedFromRow` reads. */
function pauseToColumns(pause: UserPause | null): PauseColumns {
  return {
    paused_at: pause?.at ?? null,
    paused_by_kind: pause?.by.kind ?? null,
    paused_by_id: pause?.by.id ?? null,
    paused_by_user_id: pause === null ? null : principalUserId(pause.by),
  };
}

const workflowFromRow = (r: Row<"workflows">): WorkflowRecord => ({
  id: r.id,
  name: r.name,
  status: r.status as WorkflowStatus,
  latestVersion: r.current_version,
  liveVersion: r.live_version,
  activationEpoch: r.activation_epoch,
  reentryPolicy: r.reentry_policy as ReentryPolicy,
  tracking: { opens: r.tracking_opens === 1, clicks: r.tracking_clicks === 1 },
  paused: pausedFromRow(r, "workflow"),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const workflowVersionFromRow = (r: Row<"workflow_versions">): WorkflowVersionRecord => ({
  workflowId: r.workflow_id,
  version: r.version,
  definition: JSON.parse(r.definition) as WorkflowDefinition,
  definitionHash: r.definition_hash,
  createdAt: r.created_at,
});

const runFromRow = (r: Row<"runs">): RunRecord => ({
  id: r.id,
  workflowId: r.workflow_id,
  version: r.version,
  activationEpoch: r.activation_epoch,
  customerId: r.customer_id,
  eventId: r.event_id || null,
  status: r.status as RunStatus,
  reason: r.reason,
  currentStepId: r.current_step_id,
  wakeAt: r.wake_at,
  wakeFailures: r.wake_failures,
  quarantinedAt: r.quarantined_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const runToRow = (projectId: string, r: RunRecord): DB["runs"] => ({
  project_id: projectId,
  id: r.id,
  workflow_id: r.workflowId,
  version: r.version,
  activation_epoch: r.activationEpoch,
  customer_id: r.customerId,
  event_id: r.eventId ?? "",
  status: r.status,
  reason: r.reason,
  current_step_id: r.currentStepId,
  wake_at: r.wakeAt,
  wake_failures: r.wakeFailures,
  quarantined_at: r.quarantinedAt,
  created_at: r.createdAt,
  updated_at: r.updatedAt,
});

const messageFromRow = (r: Row<"messages">): MessageRecord => ({
  ...messageListItemFromRow(r),
  body: r.body,
});

const messageListItemFromRow = (r: MessageListRow): MessageListItem => ({
  id: r.id,
  runId: r.run_id,
  workflowId: r.workflow_id,
  workflowVersion: r.workflow_version,
  stepId: r.step_id,
  customerId: r.customer_id,
  toAddress: r.to_address,
  fromAddress: r.from_address,
  subject: r.subject,
  ...({ state: r.state, reason: r.reason } as MessageStatus),
  attemptId: r.attempt_id,
  attemptCount: r.attempt_count,
  unavailableAttemptCount: r.unavailable_attempt_count,
  firstAttemptedAt: r.first_attempted_at,
  attemptedAt: r.attempted_at,
  deadlineAt: r.deadline_at,
  notBefore: r.not_before,
  firstWaitingAt: r.first_waiting_at,
  provider: r.provider,
  providerMessageId: r.provider_message_id,
  providerReason: r.provider_reason,
  unsubscribeTokenHash: r.unsubscribe_token_hash,
  deliveryStatus: r.delivery_status as DeliveryStatus | null,
  trackedClicks: r.tracked_clicks === 1,
  trackedOpens: r.tracked_opens === 1,
  acceptedAt: r.accepted_at,
  sentAt: r.sent_at,
  deliveredAt: r.delivered_at,
  delayedAt: r.delayed_at,
  softBouncedAt: r.soft_bounced_at,
  bouncedAt: r.bounced_at,
  complainedAt: r.complained_at,
  rejectedAt: r.rejected_at,
  unsubscribedAt: r.unsubscribed_at,
  firstClickAt: r.first_click_at,
  firstHumanClickAt: r.first_human_click_at,
  firstOpenAt: r.first_open_at,
  firstHumanOpenAt: r.first_human_open_at,
  wakeFailures: r.wake_failures,
  quarantinedAt: r.quarantined_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const messageToRow = (projectId: string, m: MessageRecord): DB["messages"] => ({
  project_id: projectId,
  id: m.id,
  run_id: m.runId,
  workflow_id: m.workflowId,
  workflow_version: m.workflowVersion,
  step_id: m.stepId,
  customer_id: m.customerId,
  to_address: m.toAddress,
  from_address: m.fromAddress,
  subject: m.subject,
  body: m.body,
  state: m.state,
  reason: m.reason,
  attempt_id: m.attemptId,
  attempt_count: m.attemptCount,
  unavailable_attempt_count: m.unavailableAttemptCount,
  first_attempted_at: m.firstAttemptedAt,
  attempted_at: m.attemptedAt,
  deadline_at: m.deadlineAt,
  not_before: m.notBefore,
  first_waiting_at: m.firstWaitingAt,
  provider: m.provider,
  provider_message_id: m.providerMessageId,
  provider_reason: m.providerReason,
  unsubscribe_token_hash: m.unsubscribeTokenHash,
  delivery_status: m.deliveryStatus,
  tracked_clicks: m.trackedClicks ? 1 : 0,
  tracked_opens: m.trackedOpens ? 1 : 0,
  accepted_at: m.acceptedAt,
  sent_at: m.sentAt,
  delivered_at: m.deliveredAt,
  delayed_at: m.delayedAt,
  soft_bounced_at: m.softBouncedAt,
  bounced_at: m.bouncedAt,
  complained_at: m.complainedAt,
  rejected_at: m.rejectedAt,
  unsubscribed_at: m.unsubscribedAt,
  first_click_at: m.firstClickAt,
  first_human_click_at: m.firstHumanClickAt,
  first_open_at: m.firstOpenAt,
  first_human_open_at: m.firstHumanOpenAt,
  wake_failures: m.wakeFailures,
  quarantined_at: m.quarantinedAt,
  created_at: m.createdAt,
  updated_at: m.updatedAt,
});

const sendApprovalFromRow = (r: Row<"send_approvals">): SendApprovalRecord => ({
  id: r.id,
  workflowId: r.workflow_id,
  version: r.version,
  definitionHash: r.definition_hash,
  reentryPolicy: r.reentry_policy as ReentryPolicy,
  status: r.status as StoredSendApprovalStatus,
  requestedAt: r.requested_at,
  expiresAt: r.expires_at,
  decidedLinkId: r.decided_link_id,
  decidedBy: r.decided_by,
  decidedAt: r.decided_at,
});

const sendApprovalLinkFromRow = (r: Row<"send_approval_links">): SendApprovalLinkRecord => ({
  id: r.id,
  approvalId: r.approval_id,
  approverId: r.approver_id,
  secretHash: r.secret_hash,
  mailedAt: r.mailed_at,
});

/**
 * Builds the project-scoped repositories over a Kysely instance bound to one project's store, for
 * one transaction: build one per transaction, as its wakes share a write sequence.
 */
export function createProjectTx(
  db: Kysely<DB>,
  dialect: StoreDialect,
  projectId: string,
  now: () => number,
): ProjectTx {
  const p = projectId;
  const dropWebhookRows = async (endpointId: string) => {
    await db
      .deleteFrom("webhook_outbox")
      .where("project_id", "=", p)
      .where("endpoint_id", "=", endpointId)
      .execute();
  };
  // One write sequence per transaction: every wake it registers is newer than any wake a running
  // wake read, so one sequence serves them all, and a time registered twice is written once.
  let sequence: number | undefined;
  const registered = new Set<number>();
  const wakeAt = async (at: number) => {
    if (registered.has(at)) return;
    sequence ??= await takeWakeSequence(db, p);
    await writeWake(db, p, at, sequence);
    registered.add(at);
  };
  return {
    audiences: {
      async get(id) {
        const r = await db
          .selectFrom("audiences")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return r ? { ...audienceFromRow(r), fingerprint: r.fingerprint } : null;
      },
      async named(name) {
        return !!(await db
          .selectFrom("audiences")
          .select("id")
          .where("project_id", "=", p)
          .where("name", "=", name)
          .executeTakeFirst());
      },
      async insert(a) {
        await db
          .insertInto("audiences")
          .values({
            project_id: p,
            id: a.id,
            name: a.name,
            condition: JSON.stringify(a.condition),
            created_at: a.createdAt,
            fingerprint: a.fingerprint,
          })
          .execute();
      },
      async list(after, limit) {
        let q = db.selectFrom("audiences").selectAll().where("project_id", "=", p);
        if (after)
          q = q.where((eb) =>
            eb(eb.refTuple("created_at", "id"), "<", eb.tuple(after.at, after.id)),
          );
        return (
          await q.orderBy("created_at", "desc").orderBy("id", "desc").limit(limit).execute()
        ).map(audienceFromRow);
      },
      async customerKey(id) {
        return (
          (
            await db
              .selectFrom("audience_customers")
              .select("customer_key")
              .where("project_id", "=", p)
              .where("customer_id", "=", id)
              .executeTakeFirst()
          )?.customer_key ?? null
        );
      },
      async observe(names, since) {
        if (!names.length) return true;
        const existing = await db
          .selectFrom("audience_event_names")
          .select("name")
          .where("project_id", "=", p)
          .execute();
        const fresh = names.filter((n) => !existing.some((e) => e.name === n));
        if (existing.length + fresh.length > 200) return false;
        for (const name of fresh) {
          await db
            .insertInto("audience_event_names")
            .values({ project_id: p, name, since })
            .execute();
          // The first observed millisecond is inclusive. An event may already have
          // committed at that same clock value before the tracking row was created.
          await sql`INSERT INTO customer_event_stats (project_id, customer_id, name, last_at)
            SELECT project_id, customer_id, name, max(received_at)
            FROM events WHERE project_id = ${p} AND name = ${name} AND received_at >= ${since}
            GROUP BY project_id, customer_id, name`.execute(db);
        }
        return true;
      },
      async observedSince(name) {
        return (
          (
            await db
              .selectFrom("audience_event_names")
              .select("since")
              .where("project_id", "=", p)
              .where("name", "=", name)
              .executeTakeFirst()
          )?.since ?? null
        );
      },
      async lastEvent(id, name) {
        return (
          (
            await db
              .selectFrom("customer_event_stats")
              .select("last_at")
              .where("project_id", "=", p)
              .where("customer_id", "=", id)
              .where("name", "=", name)
              .executeTakeFirst()
          )?.last_at ?? null
        );
      },
    },
    occurrences: {
      async get(id) {
        const row = await db
          .selectFrom("schedule_occurrences")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row === undefined
          ? null
          : {
              id: row.id,
              workflowId: row.workflow_id,
              version: Number(row.version),
              activationEpoch: Number(row.activation_epoch),
              fireAt: Number(row.fire_at),
              dueAt: row.due_at === null ? null : Number(row.due_at),
              status: row.status as OnceOccurrence["status"],
              cursor:
                row.cursor === null ? null : (JSON.parse(row.cursor) as OnceOccurrence["cursor"]),
              remaining: JSON.parse(row.remaining) as string[],
              cleanupOnly: Boolean(row.cleanup_only),
              selected: Number(row.selected),
              wakeFailures: Number(row.wake_failures),
            };
      },
      async put(o) {
        const row = {
          project_id: p,
          id: o.id,
          workflow_id: o.workflowId,
          version: o.version,
          activation_epoch: o.activationEpoch,
          fire_at: o.fireAt,
          due_at: o.dueAt,
          status: o.status,
          cursor: o.cursor === null ? null : JSON.stringify(o.cursor),
          remaining: JSON.stringify(o.remaining),
          cleanup_only: o.cleanupOnly ? 1 : 0,
          selected: o.selected,
          wake_failures: o.wakeFailures,
        };
        await db
          .insertInto("schedule_occurrences")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
        if (o.dueAt !== null) await wakeAt(o.dueAt);
      },
      async listDue(at, limit) {
        const rows = await db
          .selectFrom("schedule_occurrences")
          .select("id")
          .where("project_id", "=", p)
          .where("due_at", "<=", at)
          .orderBy("due_at")
          .orderBy("id")
          .limit(limit)
          .execute();
        return rows.map((r) => r.id);
      },
      async listFailures(after, limit) {
        let query = db
          .selectFrom("schedule_occurrences as o")
          .innerJoin("workflows as w", (join) =>
            join.onRef("w.project_id", "=", "o.project_id").onRef("w.id", "=", "o.workflow_id"),
          )
          .select(["o.id", "o.workflow_id", "o.version", "o.fire_at", "o.status", "w.name"])
          .where("o.project_id", "=", p)
          .where("o.status", "in", FAILED_OCCURRENCE_STATES);
        if (after)
          query = query.where((eb) =>
            eb(eb.refTuple("o.fire_at", "o.id"), "<", eb.tuple(after.at, after.id)),
          );
        const rows = await query
          .orderBy("o.fire_at", "desc")
          .orderBy("o.id", "desc")
          .limit(limit)
          .execute();
        return rows.map((r) => ({
          id: r.id,
          workflowId: r.workflow_id,
          name: r.name,
          version: Number(r.version),
          fireAt: Number(r.fire_at),
          status: r.status as ScheduleFailure["status"],
        }));
      },
      async addChunk(id, position, recipients) {
        await db
          .insertInto("schedule_recipient_chunks")
          .values({
            project_id: p,
            occurrence_id: id,
            position,
            recipients: JSON.stringify(recipients),
          })
          .execute();
      },
      async takeChunk(id) {
        const row = await db
          .selectFrom("schedule_recipient_chunks")
          .select(["position", "recipients"])
          .where("project_id", "=", p)
          .where("occurrence_id", "=", id)
          .orderBy("position")
          .limit(1)
          .executeTakeFirst();
        if (!row) return [];
        await db
          .deleteFrom("schedule_recipient_chunks")
          .where("project_id", "=", p)
          .where("occurrence_id", "=", id)
          .where("position", "=", row.position)
          .execute();
        return JSON.parse(row.recipients) as string[];
      },
      async discardChunks(id, limit) {
        const positions = db
          .selectFrom("schedule_recipient_chunks")
          .select("position")
          .where("project_id", "=", p)
          .where("occurrence_id", "=", id)
          .orderBy("position")
          .limit(limit);
        const removed = await db
          .deleteFrom("schedule_recipient_chunks")
          .where("project_id", "=", p)
          .where("occurrence_id", "=", id)
          .where("position", "in", positions)
          .executeTakeFirst();
        return Number(removed.numDeletedRows) === limit;
      },
      async cancelPending(workflowId, keepId, now) {
        let query = db
          .updateTable("schedule_occurrences")
          .where("project_id", "=", p)
          .where("workflow_id", "=", workflowId)
          .where("due_at", "is not", null);
        if (keepId !== null) query = query.where("id", "!=", keepId);
        await query
          .where("status", "=", "scheduled")
          .set({ status: "superseded", due_at: null })
          .execute();
        // The workflows' previously started runs keep their own versions. This wake only
        // clears frozen selection chunks; it must not run explicit cancellation's run drain.
        const cancelled = await query
          .where("status", "in", ["selecting", "sending"])
          .set({
            status: "cancelled",
            cleanup_only: 1,
            due_at: now,
            cursor: null,
            remaining: "[]",
            wake_failures: 0,
          })
          .executeTakeFirst();
        if (Number(cancelled.numUpdatedRows) > 0) await wakeAt(now);
      },
    },
    customers: {
      async get(id) {
        const row = await db
          .selectFrom("customers")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row ? customerFromRow(row) : null;
      },
      async put(c) {
        const row = {
          project_id: p,
          id: c.id,
          email: c.email,
          attributes: JSON.stringify(c.attributes),
          unsubscribed_at: c.unsubscribedAt,
          created_at: c.createdAt,
          updated_at: c.updatedAt,
        };
        await db
          .insertInto("customers")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
      },
      async list({ limit, after, createdBy }) {
        let query = db.selectFrom("customers").selectAll().where("project_id", "=", p);
        if (createdBy !== undefined) query = query.where("created_at", "<=", createdBy);
        if (after !== null) {
          // After the position in the order below: older, or as old with a lower ID.
          query = query.where((eb) =>
            eb(eb.refTuple("created_at", "id"), "<", eb.tuple(after.at, after.id)),
          );
        }
        const rows = await query
          .orderBy("created_at", "desc")
          .orderBy("id", "desc")
          .limit(limit)
          .execute();
        return rows.map(customerFromRow);
      },
      async getByEmail(email) {
        const { rows } = await customerByEmailQuery(p, email).execute(db);
        return rows[0] ? customerFromRow(rows[0]) : null;
      },
    },

    events: {
      async insertIfAbsent(e) {
        const rows = await db
          .insertInto("events")
          .values({
            project_id: p,
            id: e.id,
            customer_id: e.customerId,
            name: e.name,
            properties: JSON.stringify(e.properties),
            idempotency_key: e.idempotencyKey,
            received_at: e.receivedAt,
          })
          .onConflict((oc) => oc.doNothing())
          .returning("id")
          .execute();
        return rows.length > 0;
      },
      async get(id) {
        const row = await db
          .selectFrom("events")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row ? eventFromRow(row) : null;
      },
      async countCustomersSince(name, at) {
        const row = await db
          .selectFrom("events")
          .select((eb) => eb.fn.count<number>("customer_id").distinct().as("customers"))
          .where("project_id", "=", p)
          .where("name", "=", name)
          .where("received_at", ">=", at)
          .executeTakeFirst();
        return Number(row?.customers ?? 0);
      },
      async list({ customerId, limit, after }) {
        let query = db.selectFrom("events").selectAll().where("project_id", "=", p);
        if (customerId !== null) query = query.where("customer_id", "=", customerId);
        if (after !== null) {
          // After the position in the order below: older, or as old with a lower ID.
          query = query.where((eb) =>
            eb(eb.refTuple("received_at", "id"), "<", eb.tuple(after.at, after.id)),
          );
        }
        const rows = await query
          .orderBy("received_at", "desc")
          .orderBy("id", "desc")
          .limit(limit)
          .execute();
        return rows.map(eventFromRow);
      },
    },

    workflows: {
      async searchNames(query, limit) {
        // Match literal text, including the escape character and SQL LIKE wildcards.
        const pattern = "%" + query.replace(/[!%_]/g, "!$&") + "%";
        return db
          .selectFrom("workflows")
          .select(["id", "name"])
          .where("project_id", "=", p)
          .where(sql<boolean>`lower(name) like lower(${pattern}) escape '!'`)
          .orderBy("updated_at", "desc")
          .orderBy("id", "desc")
          .limit(limit)
          .execute();
      },
      async get(id) {
        const row = await db
          .selectFrom("workflows")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row ? workflowFromRow(row) : null;
      },
      async put(w) {
        const row = {
          project_id: p,
          id: w.id,
          name: w.name,
          status: w.status,
          current_version: w.latestVersion,
          live_version: w.liveVersion,
          activation_epoch: w.activationEpoch,
          reentry_policy: w.reentryPolicy,
          tracking_opens: w.tracking.opens ? 1 : 0,
          tracking_clicks: w.tracking.clicks ? 1 : 0,
          ...pauseToColumns(w.paused),
          created_at: w.createdAt,
          updated_at: w.updatedAt,
        };
        await db
          .insertInto("workflows")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
      },
      async list(limit, order, after) {
        const sortBy = order === "created" ? "created_at" : "updated_at";
        let query = db.selectFrom("workflows").selectAll().where("project_id", "=", p);
        if (after !== null) {
          query = query.where((eb) =>
            eb(eb.refTuple(sortBy, "id"), "<", eb.tuple(after.at, after.id)),
          );
        }
        const rows = await query
          .orderBy(sortBy, "desc")
          .orderBy("id", "desc")
          .limit(limit)
          .execute();
        return rows.map(workflowFromRow);
      },
      async listActive() {
        const rows = await db
          .selectFrom("workflows")
          .selectAll()
          .where("project_id", "=", p)
          .where("status", "=", "active")
          .orderBy("id")
          .execute();
        return rows.map(workflowFromRow);
      },
      async getVersion(workflowId, version) {
        const row = await db
          .selectFrom("workflow_versions")
          .selectAll()
          .where("project_id", "=", p)
          .where("workflow_id", "=", workflowId)
          .where("version", "=", version)
          .executeTakeFirst();
        return row ? workflowVersionFromRow(row) : null;
      },
      async listVersions(workflowId, limit) {
        const rows = await db
          .selectFrom("workflow_versions")
          .selectAll()
          .where("project_id", "=", p)
          .where("workflow_id", "=", workflowId)
          .orderBy("version", "desc")
          .limit(limit)
          .execute();
        return rows.map(workflowVersionFromRow);
      },
      async putVersion(v) {
        // Versions are immutable: a second write of the same version is ignored.
        await db
          .insertInto("workflow_versions")
          .values({
            project_id: p,
            workflow_id: v.workflowId,
            version: v.version,
            definition: JSON.stringify(v.definition),
            definition_hash: v.definitionHash,
            created_at: v.createdAt,
          })
          .onConflict((oc) => oc.doNothing())
          .execute();
      },
    },

    runs: {
      async get(id) {
        const row = await db
          .selectFrom("runs")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row ? runFromRow(row) : null;
      },
      async insertIfAbsent(r) {
        const rows = await db
          .insertInto("runs")
          .values(runToRow(p, r))
          .onConflict((oc) => oc.doNothing())
          .returning("id")
          .execute();
        return rows.length > 0;
      },
      async put(r) {
        const row = runToRow(p, r);
        await db
          .insertInto("runs")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
      },
      async listDue(at, limit) {
        const rows = await db
          .selectFrom("runs")
          .selectAll()
          .where("project_id", "=", p)
          .where("status", "=", "waiting")
          .where("quarantined_at", "is", null)
          .where("wake_at", "<=", at)
          .orderBy("wake_at")
          .limit(limit)
          .execute();
        return rows.map(runFromRow);
      },
      async listActivation(workflowId, epoch, after, limit) {
        let query = db
          .selectFrom("runs")
          .selectAll()
          .where("project_id", "=", p)
          .where("workflow_id", "=", workflowId)
          .where("activation_epoch", "=", epoch);
        if (after)
          query = query.where((eb) =>
            eb(eb.refTuple("created_at", "id"), ">", eb.tuple(after.at, after.id)),
          );
        const rows = await query.orderBy("created_at").orderBy("id").limit(limit).execute();
        return rows.map(runFromRow);
      },
      list: (query) => readScannedPage(db, runListQueries(dialect, p, query), runFromRow),
      countStarted: (query) => countStartedRuns(db, dialect, p, query),
      countReached: (query) => countReachedSteps(db, dialect, p, query),
      countEnded: (query) => countEndedAtSteps(db, dialect, p, query),
      firstRuns: (workflowId, versions) => firstRuns(db, p, workflowId, versions),
    },

    entries: {
      async tryEnter(e) {
        // A stopped epoch's bounded cleanup may still own this customer's entry when
        // the next activation fires. Release that one stale marker in the same transaction.
        if (e.activationEpoch > 1) {
          await sql`UPDATE workflow_entries SET active = 0
            WHERE project_id = ${p} AND workflow_id = ${e.workflowId} AND customer_id = ${e.customerId}
              AND active = 1 AND policy <> 'always' AND policy = 'no-while-active'
              AND EXISTS (SELECT 1 FROM runs WHERE project_id = ${p} AND id = workflow_entries.run_id
                AND activation_epoch < ${e.activationEpoch})`.execute(db);
        }
        const rows = await db
          .insertInto("workflow_entries")
          .values({
            project_id: p,
            run_id: e.runId,
            workflow_id: e.workflowId,
            customer_id: e.customerId,
            active: 1,
            policy: "no-while-active",
          })
          .onConflict((oc) => oc.doNothing())
          .returning("run_id")
          .execute();
        return rows.length > 0;
      },
      async leave(runId) {
        await db
          .updateTable("workflow_entries")
          .set({ active: 0 })
          .where("project_id", "=", p)
          .where("run_id", "=", runId)
          .execute();
      },
    },

    messages: {
      async get(id) {
        const row = await db
          .selectFrom("messages")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row ? messageFromRow(row) : null;
      },
      async insertIfAbsent(m) {
        const rows = await db
          .insertInto("messages")
          .values(messageToRow(p, m))
          .onConflict((oc) => oc.doNothing())
          .returning("id")
          .execute();
        return rows.length > 0;
      },
      async put(m) {
        const row = messageToRow(p, m);
        await db
          .insertInto("messages")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
      },
      list: (query) =>
        readScannedPage(db, messageListQueries(dialect, p, query), messageListItemFromRow),
      async listDue(at, limit) {
        const rows = await db
          .selectFrom("messages")
          .selectAll()
          .where("project_id", "=", p)
          .where("quarantined_at", "is", null)
          .where("deadline_at", "<=", at)
          .orderBy("deadline_at")
          .limit(limit)
          .execute();
        return rows.map(messageFromRow);
      },
      async listUnclaimed(runIds, limit) {
        const rows = await db
          .selectFrom("messages")
          .selectAll()
          .where("project_id", "=", p)
          .where("run_id", "in", runIds)
          .where("state", "in", ["queued", "waiting"])
          .limit(limit)
          .execute();
        return rows.map(messageFromRow);
      },
      async countWaiting(workflowId, reason) {
        const { rows } = await waitingCountQuery(p, workflowId, reason).execute(db);
        return Number(rows[0]?.n ?? 0);
      },
      async listPausedToRelease(limit) {
        const { rows } = await pausedToReleaseQuery(p, limit).execute(db);
        return rows.map(messageFromRow);
      },
      async listPlanLimitedToRelease(limit) {
        const { rows } = await planLimitedToReleaseQuery(p, limit).execute(db);
        return rows.map(messageFromRow);
      },
      async countPausedToRelease() {
        const { rows } = await pausedToReleaseCountQuery(dialect, p).execute(db);
        return Number(rows[0]?.n ?? 0);
      },
      count: (query) => countMessages(db, dialect, p, query),
      async countUnsentFrom(domain) {
        // The domain is in normal form (letters, digits, `-`, and dots), so it holds no LIKE
        // wildcard; the sender's address may hold capitals. The state index narrows the rows read.
        const { rows } = await sql<{ n: number }>`
          SELECT COUNT(*) AS n FROM messages
          WHERE project_id = ${p} AND state IN ('queued', 'waiting', 'sending')
            AND NOT (state = 'waiting' AND reason = 'paused')
            AND from_address ${dialect.caseInsensitiveLike} ${`%@${domain}`}`.execute(db);
        return Number(rows[0]?.n ?? 0);
      },
    },

    stepLogs: {
      async append(entry) {
        await db
          .insertInto("step_logs")
          .values({
            project_id: p,
            run_id: entry.runId,
            step_id: entry.stepId,
            outcome: entry.outcome,
            message_id: entry.messageId,
            at: entry.at,
          })
          .execute();
      },
      async listByRun(runId) {
        const rows = await db
          .selectFrom("step_logs")
          .selectAll()
          .where("project_id", "=", p)
          .where("run_id", "=", runId)
          .orderBy("seq")
          .execute();
        return rows.map((r) => ({
          runId: r.run_id,
          stepId: r.step_id,
          outcome: r.outcome,
          messageId: r.message_id,
          at: r.at,
        }));
      },
    },

    engagements: {
      async insertIfAbsent(e) {
        const rows = await db
          .insertInto("engagement_records")
          .values({
            project_id: p,
            event_id: e.eventId,
            message_id: e.messageId,
            kind: e.kind,
            link_index: e.linkIndex,
            at: e.at,
            class: e.class,
            reason: e.reason,
            classifier_version: e.classifierVersion,
            recorded_at: e.recordedAt,
          })
          .onConflict((oc) => oc.doNothing())
          .returning("event_id")
          .execute();
        return rows.length > 0;
      },
      async clicksBetween(messageId, from, to) {
        const rows = await db
          .selectFrom("engagement_records")
          .select(["link_index", "at"])
          .where("project_id", "=", p)
          .where("message_id", "=", messageId)
          .where("kind", "=", "click")
          .where("at", ">=", from)
          .where("at", "<=", to)
          .orderBy("at")
          .execute();
        return rows.map((r) => ({ linkIndex: clickLinkIndex(r.link_index), at: r.at }));
      },
      async count(messageId, kind) {
        const row = await db
          .selectFrom("engagement_records")
          .select((eb) => eb.fn.countAll<number>().as("n"))
          .where("project_id", "=", p)
          .where("message_id", "=", messageId)
          .where("kind", "=", kind)
          .executeTakeFirstOrThrow();
        return Number(row.n);
      },
      async listByMessage(messageId) {
        const rows = await db
          .selectFrom("engagement_records")
          .selectAll()
          .where("project_id", "=", p)
          .where("message_id", "=", messageId)
          .orderBy("at")
          .orderBy("event_id")
          .execute();
        return rows.map((r) => ({
          eventId: r.event_id,
          messageId: r.message_id,
          ...engagementTarget(r.kind, r.link_index),
          at: r.at,
          class: r.class as EngagementRecord["class"],
          reason: r.reason,
          classifierVersion: r.classifier_version,
          recordedAt: r.recorded_at,
        }));
      },
    },

    providerEvents: {
      async insertIfAbsent(e) {
        const rows = await db
          .insertInto("provider_events")
          .values({
            project_id: p,
            provider_event_id: e.providerEventId,
            message_id: e.messageId,
            type: e.type,
            received_at: e.receivedAt,
          })
          .onConflict((oc) => oc.doNothing())
          .returning("provider_event_id")
          .execute();
        return rows.length > 0;
      },
    },

    ledger: {
      async insertIfAbsent(row) {
        const rows = await db
          .insertInto("usage_ledger")
          .values({ project_id: p, message_id: row.messageId, kind: row.kind, at: row.at })
          .onConflict((oc) => oc.doNothing())
          .returning("seq")
          .execute();
        return rows.length > 0;
      },
      async billableCount() {
        const row = await db
          .selectFrom("usage_ledger as c")
          .select((eb) => eb.fn.countAll<number>().as("n"))
          .where("c.project_id", "=", p)
          .where("c.kind", "=", "charge")
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom("usage_ledger as r")
                  .select("r.seq")
                  .where("r.project_id", "=", p)
                  .whereRef("r.message_id", "=", "c.message_id")
                  .where("r.kind", "=", "reversal"),
              ),
            ),
          )
          .executeTakeFirstOrThrow();
        return Number(row.n);
      },
    },

    suppressions: {
      async has(address) {
        const row = await db
          .selectFrom("suppressions")
          .select("address")
          .where("project_id", "=", p)
          .where("address", "=", address.toLowerCase())
          .executeTakeFirst();
        return row !== undefined;
      },
      async add(entry) {
        await db
          .insertInto("suppressions")
          .values({
            project_id: p,
            address: entry.address.toLowerCase(),
            reason: entry.reason,
            at: entry.at,
          })
          .onConflict((oc) => oc.doNothing())
          .execute();
      },
    },

    sendApprovals: {
      async get(id) {
        const row = await db
          .selectFrom("send_approvals")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row ? sendApprovalFromRow(row) : null;
      },
      async put(a) {
        const row = {
          project_id: p,
          id: a.id,
          workflow_id: a.workflowId,
          version: a.version,
          definition_hash: a.definitionHash,
          reentry_policy: a.reentryPolicy,
          status: a.status,
          requested_at: a.requestedAt,
          expires_at: a.expiresAt,
          decided_link_id: a.decidedLinkId,
          decided_by: a.decidedBy,
          decided_at: a.decidedAt,
        };
        await db
          .insertInto("send_approvals")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
      },
      async latestPending(workflowId, version) {
        // A version has at most one unexpired pending approval; older ones expired a lifetime earlier.
        const row = await db
          .selectFrom("send_approvals")
          .selectAll()
          .where("project_id", "=", p)
          .where("workflow_id", "=", workflowId)
          .where("version", "=", version)
          .where("status", "=", "pending")
          .orderBy("requested_at", "desc")
          .orderBy("id", "desc")
          .limit(1)
          .executeTakeFirst();
        return row ? sendApprovalFromRow(row) : null;
      },
      async getLink(linkId) {
        const row = await db
          .selectFrom("send_approval_links")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", linkId)
          .executeTakeFirst();
        return row ? sendApprovalLinkFromRow(row) : null;
      },
      async listLinks(approvalId) {
        const rows = await db
          .selectFrom("send_approval_links")
          .selectAll()
          .where("project_id", "=", p)
          .where("approval_id", "=", approvalId)
          .orderBy("id")
          .execute();
        return rows.map(sendApprovalLinkFromRow);
      },
      async putLink(l) {
        const row = {
          project_id: p,
          id: l.id,
          approval_id: l.approvalId,
          approver_id: l.approverId,
          secret_hash: l.secretHash,
          mailed_at: l.mailedAt,
        };
        await db
          .insertInto("send_approval_links")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
      },
      async deleteLink(linkId) {
        await db
          .deleteFrom("send_approval_links")
          .where("project_id", "=", p)
          .where("id", "=", linkId)
          .execute();
      },
      async linksMintedOn(day) {
        const row = await db
          .selectFrom("send_approval_link_counts")
          .select("links")
          .where("project_id", "=", p)
          .where("day", "=", day)
          .executeTakeFirst();
        return row?.links ?? 0;
      },
      async countLinksMinted(day, count) {
        await db
          .insertInto("send_approval_link_counts")
          .values({ project_id: p, day, links: count })
          .onConflict((oc) =>
            oc
              .columns(["project_id", "day"])
              .doUpdateSet((eb) => ({ links: eb("send_approval_link_counts.links", "+", count) })),
          )
          .execute();
      },
    },

    sendConfirmations: {
      async get(tokenHash) {
        const row = await db
          .selectFrom("send_confirmations")
          .selectAll()
          .where("project_id", "=", p)
          .where("token_hash", "=", tokenHash)
          .executeTakeFirst();
        return row
          ? {
              tokenHash: row.token_hash,
              requestHash: row.request_hash,
              bindingHash: row.binding_hash,
              createdAt: row.created_at,
              expiresAt: row.expires_at,
              usedAt: row.used_at,
              resultReference: row.result_reference,
            }
          : null;
      },
      async put(c) {
        const row = {
          project_id: p,
          token_hash: c.tokenHash,
          request_hash: c.requestHash,
          binding_hash: c.bindingHash,
          created_at: c.createdAt,
          expires_at: c.expiresAt,
          used_at: c.usedAt,
          result_reference: c.resultReference,
        };
        await db
          .insertInto("send_confirmations")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "token_hash"]).doUpdateSet(row))
          .execute();
      },
      async markUsed(tokenHash, at) {
        const rows = await db
          .updateTable("send_confirmations")
          .set({ used_at: at })
          .where("project_id", "=", p)
          .where("token_hash", "=", tokenHash)
          .where("used_at", "is", null)
          .returning("token_hash")
          .execute();
        return rows.length === 1;
      },
      async countIssuedAfter(at) {
        const row = await db
          .selectFrom("send_confirmations")
          .select((eb) => eb.fn.countAll<number>().as("issued"))
          .where("project_id", "=", p)
          .where("created_at", ">", at)
          .executeTakeFirst();
        return Number(row?.issued ?? 0);
      },
      async deleteExpiredBy(at) {
        await db
          .deleteFrom("send_confirmations")
          .where("project_id", "=", p)
          .where("expires_at", "<=", at)
          .execute();
      },
    },

    senderReplica: {
      async get() {
        const replica = await db
          .selectFrom("sender_replica")
          .select(["provider_tenant", "provider_region", "version", "workspace_state"])
          .where("project_id", "=", p)
          .executeTakeFirst();
        if (replica === undefined) {
          return {
            version: -1,
            providerTenant: null,
            providerRegion: null,
            verifiedDomains: [],
            workspaceState: "open",
          };
        }
        const domains = await db
          .selectFrom("verified_sending_domains")
          .select("domain")
          .where("project_id", "=", p)
          .orderBy("domain")
          .execute();
        return {
          version: replica.version,
          providerTenant: replica.provider_tenant,
          providerRegion: replica.provider_region,
          verifiedDomains: domains.map((d) => d.domain),
          workspaceState: workspaceStateOf(replica.workspace_state),
        };
      },
      async replace(replica) {
        const before = await db
          .selectFrom("sender_replica")
          .select("workspace_state")
          .where("project_id", "=", p)
          .executeTakeFirst();
        if (
          workspaceStateOf(before?.workspace_state) === "closed" &&
          replica.workspaceState === "open"
        ) {
          // A reopen (ADR 0064): the webhook rows that waited through the closure count their
          // 28 hours from now, so the first wake after it does not drop them as expired.
          await db
            .updateTable("webhook_outbox")
            .set({ created_at: now() })
            .where("project_id", "=", p)
            .execute();
        }
        await db
          .insertInto("sender_replica")
          .values({
            project_id: p,
            provider_tenant: replica.providerTenant,
            provider_region: replica.providerRegion,
            version: replica.version,
            workspace_state: replica.workspaceState,
          })
          .onConflict((oc) =>
            oc.column("project_id").doUpdateSet({
              provider_tenant: replica.providerTenant,
              provider_region: replica.providerRegion,
              version: replica.version,
              workspace_state: replica.workspaceState,
            }),
          )
          .execute();
        await db.deleteFrom("verified_sending_domains").where("project_id", "=", p).execute();
        for (const domain of replica.verifiedDomains) {
          await db
            .insertInto("verified_sending_domains")
            .values({ project_id: p, domain })
            .execute();
        }
      },
    },

    changes: {
      async insert(change) {
        await db.insertInto("changes").values(changeToRow(p, change)).execute();
      },
      async list({ limit, after }) {
        let query = db.selectFrom("changes").selectAll().where("project_id", "=", p);
        if (after !== null) {
          // After the position in the order below: older, or as old with a lower ID.
          query = query.where((eb) =>
            eb(eb.refTuple("created_at", "id"), "<", eb.tuple(after.at, after.id)),
          );
        }
        const rows = await query
          .orderBy("created_at", "desc")
          .orderBy("id", "desc")
          .limit(limit)
          .execute();
        // A row this build cannot read is left out. The read still goes on after the last row it
        // read, so a page around such a row can be short and still have a next one.
        const last = rows.length === limit ? rows[rows.length - 1]! : null;
        return {
          rows: rows.map(changeFromRow).filter((c): c is ChangeRecord => c !== null),
          stoppedAt: last === null ? null : { at: last.created_at, id: last.id },
        };
      },
    },

    sendingPause: {
      async get() {
        const row = await db
          .selectFrom("project_sending")
          .selectAll()
          .where("project_id", "=", p)
          .executeTakeFirst();
        return row === undefined ? null : pausedFromRow(row, "project");
      },
      async set(pause) {
        const values = pauseToColumns(pause);
        await db
          .insertInto("project_sending")
          .values({ project_id: p, ...values })
          .onConflict((oc) => oc.column("project_id").doUpdateSet(values))
          .execute();
      },
    },

    sendBudget: {
      async state() {
        const row = await db
          .selectFrom("send_budget")
          .selectAll()
          .where("project_id", "=", p)
          .executeTakeFirst();
        return {
          pendingLeaseKey: row?.pending_lease_key ?? null,
          exhaustedLeaseKey: row?.exhausted_lease_key ?? null,
          planLimitedRelease: row?.plan_limited_release ?? "idle",
          checkedAt: row?.checked_at ?? null,
        };
      },
      async updateState(change) {
        const columns: Partial<
          Pick<
            DB["send_budget"],
            "pending_lease_key" | "exhausted_lease_key" | "plan_limited_release" | "checked_at"
          >
        > = {};
        if (change.pendingLeaseKey !== undefined)
          columns.pending_lease_key = change.pendingLeaseKey;
        if (change.exhaustedLeaseKey !== undefined) {
          columns.exhausted_lease_key = change.exhaustedLeaseKey;
        }
        if (change.planLimitedRelease !== undefined) {
          columns.plan_limited_release = change.planLimitedRelease;
        }
        if (change.checkedAt !== undefined) columns.checked_at = change.checkedAt;
        if (Object.keys(columns).length === 0) return;
        await db
          .insertInto("send_budget")
          .values({
            project_id: p,
            pending_lease_key: null,
            exhausted_lease_key: null,
            plan_limited_release: "idle",
            checked_at: null,
            ...columns,
          })
          .onConflict((oc) => oc.column("project_id").doUpdateSet(columns))
          .execute();
      },
      async installLease(key, lease) {
        const ended = await db
          .updateTable("send_budget")
          .set({ pending_lease_key: null, exhausted_lease_key: null })
          .where("project_id", "=", p)
          .where("pending_lease_key", "=", key)
          .executeTakeFirst();
        if (Number(ended.numUpdatedRows) === 0) return false;
        await db
          .insertInto("send_budget_leases")
          .values({
            project_id: p,
            grant_id: lease.grantId,
            amount: lease.amount,
            expires_at: lease.expiresAt,
            credit_grant_id: lease.source.kind === "credit" ? lease.source.creditGrantId : null,
            reserved: 0,
            consumed: 0,
            reported: null,
          })
          .onConflict((oc) => oc.doNothing())
          .execute();
        return true;
      },
      async reserve({ messageId, attemptId }, at) {
        const lease = await db
          .selectFrom("send_budget_leases")
          .select("grant_id")
          .where("project_id", "=", p)
          .where("expires_at", ">", at)
          .whereRef("reserved", "<", "amount")
          .orderBy("expires_at")
          .orderBy("grant_id")
          .limit(1)
          .executeTakeFirst();
        if (lease === undefined) return false;
        await db
          .updateTable("send_budget_leases")
          .set((eb) => ({ reserved: eb("reserved", "+", 1) }))
          .where("project_id", "=", p)
          .where("grant_id", "=", lease.grant_id)
          .execute();
        await db
          .insertInto("send_budget_reservations")
          .values({
            project_id: p,
            message_id: messageId,
            attempt_id: attemptId,
            grant_id: lease.grant_id,
            state: "held",
          })
          .execute();
        return true;
      },
      async reservation({ messageId, attemptId }) {
        const row = await db
          .selectFrom("send_budget_reservations as r")
          .innerJoin("send_budget_leases as l", (j) =>
            j.onRef("l.project_id", "=", "r.project_id").onRef("l.grant_id", "=", "r.grant_id"),
          )
          .select(["r.state", "l.expires_at"])
          .where("r.project_id", "=", p)
          .where("r.message_id", "=", messageId)
          .where("r.attempt_id", "=", attemptId)
          .executeTakeFirst();
        return row === undefined ? null : { state: row.state, leaseExpiresAt: row.expires_at };
      },
      async applySettlement({ messageId, attemptId }, change) {
        const reservation = await db
          .updateTable("send_budget_reservations")
          .set({ state: change.state })
          .where("project_id", "=", p)
          .where("message_id", "=", messageId)
          .where("attempt_id", "=", attemptId)
          .returning("grant_id")
          .executeTakeFirstOrThrow();
        await db
          .updateTable("send_budget_leases")
          .set((eb) => ({
            reserved: eb("reserved", "+", change.reserved),
            consumed: eb("consumed", "+", change.consumed),
          }))
          .where("project_id", "=", p)
          .where("grant_id", "=", reservation.grant_id)
          .execute();
      },
      async leasesToReport(at, limit) {
        const { rows } = await leasesToReportQuery(p, at, limit).execute(db);
        return rows.map((r) => ({ grantId: r.grant_id, consumed: r.reserved }));
      },
      async recordReported({ grantId, consumed }) {
        await db
          .updateTable("send_budget_leases")
          .set({ reported: sql`MIN(COALESCE(reported, ${consumed}), ${consumed})` })
          .where("project_id", "=", p)
          .where("grant_id", "=", grantId)
          .execute();
      },
    },

    projectSettings: {
      async getTracking() {
        const row = await db
          .selectFrom("project_settings")
          .select(["tracking_opens", "tracking_clicks"])
          .where("project_id", "=", p)
          .executeTakeFirst();
        if (row === undefined) return null;
        return { opens: row.tracking_opens === 1, clicks: row.tracking_clicks === 1 };
      },
      async setTracking(tracking) {
        const values = {
          tracking_opens: tracking.opens ? 1 : 0,
          tracking_clicks: tracking.clicks ? 1 : 0,
        };
        await db
          .insertInto("project_settings")
          .values({ project_id: p, ...values })
          .onConflict((oc) => oc.column("project_id").doUpdateSet(values))
          .execute();
      },
    },

    webhookEndpoints: {
      async get(id) {
        const row = await db
          .selectFrom("webhook_endpoints")
          .selectAll()
          .where("project_id", "=", p)
          .where("id", "=", id)
          .executeTakeFirst();
        return row ? webhookEndpointFromRow(row) : null;
      },
      async getByIdempotencyKey(idempotencyKey) {
        const row = await db
          .selectFrom("webhook_endpoints")
          .selectAll()
          .where("project_id", "=", p)
          .where("idempotency_key", "=", idempotencyKey)
          .executeTakeFirst();
        return row ? webhookEndpointFromRow(row) : null;
      },
      async list() {
        const rows = await db
          .selectFrom("webhook_endpoints")
          .selectAll()
          .where("project_id", "=", p)
          .orderBy("created_at")
          .orderBy("id")
          .execute();
        return rows.map(webhookEndpointFromRow);
      },
      async put(endpoint) {
        const row = webhookEndpointToRow(p, endpoint);
        await db
          .insertInto("webhook_endpoints")
          .values(row)
          .onConflict((oc) => oc.columns(["project_id", "id"]).doUpdateSet(row))
          .execute();
        // A disabled endpoint receives nothing, and keeps no events for later (ADR 0059).
        if (!endpoint.enabled) await dropWebhookRows(endpoint.id);
      },
      async delete(id) {
        await dropWebhookRows(id);
        const deleted = await db
          .deleteFrom("webhook_endpoints")
          .where("project_id", "=", p)
          .where("id", "=", id)
          .returning("id")
          .execute();
        return deleted.length > 0;
      },
      async lastTestAt() {
        const row = await db
          .selectFrom("webhook_tests")
          .select("last_at")
          .where("project_id", "=", p)
          .executeTakeFirst();
        return row?.last_at ?? null;
      },
      async setLastTestAt(at) {
        await db
          .insertInto("webhook_tests")
          .values({ project_id: p, last_at: at })
          .onConflict((oc) => oc.column("project_id").doUpdateSet({ last_at: at }))
          .execute();
      },
    },

    wakeAt,

    async outbox(entry: OutboxEntry) {
      await db
        .insertInto("outbox")
        .values({ project_id: p, kind: entry.kind, job: JSON.stringify(entry), created_at: now() })
        .execute();
      // The wake drains alert occurrences, and retries a delivery drain after commit that failed. A
      // wake already due hands this row over too: it drains after it settles, and its settle
      // registers a retry for the rows it leaves to that drain (`replaceDueWakes`).
      const at = now();
      const next = await earliestWakeAt(db, p);
      if (next === null || next > at) await wakeAt(at);
    },

    async webhookOutbox({ endpointId, event }) {
      const at = now();
      await db
        .insertInto("webhook_outbox")
        .values({
          project_id: p,
          endpoint_id: endpointId,
          event: JSON.stringify(event),
          created_at: at,
          not_before: 0,
        })
        .execute();
      // One wake for a burst: a wake already due by then hands this row over too.
      const next = await earliestWakeAt(db, p);
      if (next === null || next > at + WEBHOOK_BATCH_WAIT_MS) {
        await wakeAt(at + WEBHOOK_BATCH_WAIT_MS);
      }
    },
  };
}
