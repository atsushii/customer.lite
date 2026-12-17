// SPDX-License-Identifier: AGPL-3.0-only
import {
  logError,
  utf8ByteLength,
  WEBHOOK_BATCH_KIND,
  WEBHOOK_BATCH_MAX_EVENTS,
  WEBHOOK_BATCH_WAIT_MS,
  type DeliveryQueue,
  type MessageEvent,
  type OperatorAlerts,
  type OutboxEntry,
  type WebhookBatchJob,
  type WebhookQueue,
  type WorkspaceState,
} from "@customer-lite/core";
import type { Kysely } from "kysely";
import type { DB } from "./schema";

// Executor-side access to the wake and outbox tables. Executors use these
// outside commands: to arm the platform timer, to settle a wake after its
// handler ran, and to drain the outbox. Every executor follows the same rules:
// a failed wake handler leaves one retry wake WAKE_RETRY_MS later; delivery jobs
// are drained right after the command that wrote them, alert occurrences only
// from the wake their write registers, so a slow OperatorAlerts never delays a
// command; and outbox rows left after a drain leave a retry wake. A closed
// workspace's store (ADR 0064) has no next wake and hands nothing over, so its
// timer stays off and its wakes and outbox rows wait for a reopen.
//
// A wake reads the wakes due at its start (`readDueWakes`) and settles only
// those (`replaceDueWakes`) before it drains, so a wake registered while it
// runs survives (ADR 0079, decision 11); an outbox row written while it runs
// is handed over by its drain, and the settle registers that drain's retry.

export const WAKE_RETRY_MS = 5_000;
/** The retry wake when delivery jobs are left after a drain. */
export const OUTBOX_RETRY_MS = 5_000;
/**
 * The retry wake when only alert occurrences are left: longer, so an
 * OperatorAlerts that keeps failing (a mail outage, a misconfigured deploy)
 * does not wake every store that alerted every few seconds.
 */
export const ALERT_OUTBOX_RETRY_MS = 60_000;

/**
 * The workspace state a store's replica row holds (ADR 0064), the one reading of it: open with no
 * row yet, and closed for any value but `open`, since only core writes it and a value it does not
 * know must do no work.
 */
export function workspaceStateOf(stored: string | undefined): WorkspaceState {
  return stored === undefined || stored === "open" ? "open" : "closed";
}

/** Whether the store's workspace is closed (ADR 0064). */
export async function isStoreClosed(db: Kysely<DB>, projectId: string): Promise<boolean> {
  const row = await db
    .selectFrom("sender_replica")
    .select("workspace_state")
    .where("project_id", "=", projectId)
    .executeTakeFirst();
  return workspaceStateOf(row?.workspace_state) === "closed";
}

/** When the store next wakes: its earliest registered wake; never while its workspace is closed. */
export async function nextWakeAt(db: Kysely<DB>, projectId: string): Promise<number | null> {
  if (await isStoreClosed(db, projectId)) return null;
  return earliestWakeAt(db, projectId);
}

/**
 * The store's earliest registered wake, closed or not: what a new wake is compared with, so a
 * closed store does not register one more wake for each row it is handed while it waits.
 */
export async function earliestWakeAt(db: Kysely<DB>, projectId: string): Promise<number | null> {
  const row = await db
    .selectFrom("wakeups")
    .select((eb) => eb.fn.min("at").as("at"))
    .where("project_id", "=", projectId)
    .executeTakeFirst();
  return row?.at == null ? null : Number(row.at);
}

/**
 * Takes the project's next wake write sequence. The sequence is the project's, not a row's, and
 * only rises, so a time registered again after a wake deleted it never reuses a sequence that wake
 * read (ADR 0079, decision 11).
 */
export async function takeWakeSequence(db: Kysely<DB>, projectId: string): Promise<number> {
  const { seq } = await db
    .insertInto("wakeup_sequence")
    .values({ project_id: projectId, seq: 1 })
    .onConflict((oc) =>
      oc.column("project_id").doUpdateSet((eb) => ({ seq: eb("wakeup_sequence.seq", "+", 1) })),
    )
    .returning("seq")
    .executeTakeFirstOrThrow();
  return seq;
}

/**
 * Writes a wake at `at` at write sequence `seq`, coalesced with one already there, whose sequence
 * it raises: so a wake running meanwhile does not settle it. `seq` comes from `takeWakeSequence`
 * in the same transaction.
 */
export async function writeWake(
  db: Kysely<DB>,
  projectId: string,
  at: number,
  seq: number,
): Promise<void> {
  await db
    .insertInto("wakeups")
    .values({ project_id: projectId, at, seq })
    .onConflict((oc) => oc.columns(["project_id", "at"]).doUpdateSet({ seq }))
    .execute();
}

/** Registers a wake at `at` at a new write sequence. */
async function registerWake(db: Kysely<DB>, projectId: string, at: number): Promise<void> {
  await writeWake(db, projectId, at, await takeWakeSequence(db, projectId));
}

/** The wakes a wake found due when it started: what it settles at its end. */
export interface DueWakes {
  /** The time they were due by: the wake's start. */
  upTo: number;
  /** Their highest write sequence; every wake written since has a higher one. */
  lastSeq: number;
}

/**
 * The wakes due at `now`, read when a wake starts; null when none is due or the workspace is
 * closed (`nextWakeAt`).
 */
export async function readDueWakes(
  db: Kysely<DB>,
  projectId: string,
  now: number,
): Promise<DueWakes | null> {
  if (await isStoreClosed(db, projectId)) return null;
  const row = await db
    .selectFrom("wakeups")
    .select((eb) => eb.fn.max("seq").as("seq"))
    .where("project_id", "=", projectId)
    .where("at", "<=", now)
    .executeTakeFirst();
  return row?.seq == null ? null : { upTo: now, lastSeq: Number(row.seq) };
}

/**
 * Settles the wakes a wake found due once its handler has returned or thrown: removes those, and
 * only those, so a wake registered or re-registered while it ran survives and fires at the next
 * wake (ADR 0079, decision 11); registers one wake at `then` if given; and, while outbox rows wait
 * for the drain that follows, registers one wake `ALERT_OUTBOX_RETRY_MS` after `now` unless one
 * comes sooner, so a crash between this settle and that drain still leaves them a wake. The longest
 * of the drain's retry delays, so it never fires before the retry a failed drain registers. Call
 * it inside the executor's transaction, before the drain.
 */
export async function replaceDueWakes(
  db: Kysely<DB>,
  projectId: string,
  due: DueWakes,
  then: number | null,
  now: number,
): Promise<void> {
  await db
    .deleteFrom("wakeups")
    .where("project_id", "=", projectId)
    .where("at", "<=", due.upTo)
    .where("seq", "<=", due.lastSeq)
    .execute();
  if (then !== null) await registerWake(db, projectId, then);
  const waiting =
    (await db
      .selectFrom("outbox")
      .select("seq")
      .where("project_id", "=", projectId)
      .limit(1)
      .executeTakeFirst()) ??
    (await db
      .selectFrom("webhook_outbox")
      .select("seq")
      .where("project_id", "=", projectId)
      .limit(1)
      .executeTakeFirst());
  if (waiting === undefined) return;
  const at = now + ALERT_OUTBOX_RETRY_MS;
  const next = await earliestWakeAt(db, projectId);
  if (next === null || next > at) await registerWake(db, projectId, at);
}

/**
 * When the webhook outbox's rows are next to be handed over: a new row (`not_before` 0) once
 * its burst has waited `WEBHOOK_BATCH_WAIT_MS`, a held row once its `not_before` has passed;
 * null when there are none. A held row's `not_before` is always later than its own wait, so
 * the two indexed minimums give the same answer as each row's later time would.
 */
async function webhookRowsDueAt(db: Kysely<DB>, projectId: string): Promise<number | null> {
  const fresh = await db
    .selectFrom("webhook_outbox")
    .select((eb) => eb.fn.min("created_at").as("at"))
    .where("project_id", "=", projectId)
    .where("not_before", "=", 0)
    .executeTakeFirst();
  const held = await db
    .selectFrom("webhook_outbox")
    .select((eb) => eb.fn.min("not_before").as("at"))
    .where("project_id", "=", projectId)
    .where("not_before", ">", 0)
    .executeTakeFirst();
  const times = [
    fresh?.at == null ? null : Number(fresh.at) + WEBHOOK_BATCH_WAIT_MS,
    held?.at == null ? null : Number(held.at),
  ].filter((t): t is number => t !== null);
  return times.length === 0 ? null : Math.min(...times);
}

/**
 * Registers a retry wake if outbox rows are left, so a failed drain is retried:
 * OUTBOX_RETRY_MS after `now` if delivery jobs are left, else
 * ALERT_OUTBOX_RETRY_MS after it if alert occurrences are; and, for webhook rows, when the first
 * is next due (`webhookRowsDueAt`), which is now for due rows the drain's limit left. A wake already
 * registered by then serves as the retry, so calls before it is due add none
 * and cannot shorten the backoff.
 */
export async function wakeForPendingOutbox(
  db: Kysely<DB>,
  projectId: string,
  now: number,
): Promise<void> {
  const rows = await db
    .selectFrom("outbox")
    .select("kind")
    .distinct()
    .where("project_id", "=", projectId)
    .execute();
  const targets: number[] = [];
  if (rows.length > 0) {
    targets.push(
      now + (rows.some((r) => r.kind === "deliver") ? OUTBOX_RETRY_MS : ALERT_OUTBOX_RETRY_MS),
    );
  }
  const webhooksAt = await webhookRowsDueAt(db, projectId);
  if (webhooksAt !== null) targets.push(Math.max(now, webhooksAt));
  if (targets.length === 0) return;
  const at = Math.min(...targets);
  const next = await earliestWakeAt(db, projectId);
  if (next !== null && next <= at) return;
  await registerWake(db, projectId, at);
}

/** Where the drain hands each kind of outbox entry. */
export interface OutboxSinks {
  deliveryQueue: DeliveryQueue;
  operatorAlerts: OperatorAlerts;
  webhookQueue: WebhookQueue;
}

/**
 * Runs one piece of store access. An executor that serializes work on a store
 * passes its serializer; the others run the work directly.
 */
export type StoreAccess = <T>(work: (db: Kysely<DB>) => Promise<T>) => Promise<T>;

const OUTBOX_BATCH = 100;

type EntryOf<K extends OutboxEntry["kind"]> = Extract<OutboxEntry, { kind: K }>;

async function drainKind<K extends OutboxEntry["kind"]>(
  access: StoreAccess,
  projectId: string,
  kind: K,
  hand: (entries: EntryOf<K>[]) => Promise<void>,
): Promise<void> {
  if (await access((db) => isStoreClosed(db, projectId))) return;
  const rows = await access((db) =>
    db
      .selectFrom("outbox")
      .select(["seq", "job"])
      .where("project_id", "=", projectId)
      .where("kind", "=", kind)
      .orderBy("seq")
      .limit(OUTBOX_BATCH)
      .execute(),
  );
  if (rows.length === 0) return;
  await hand(rows.map((r) => JSON.parse(r.job) as EntryOf<K>));
  const seqs = rows.map((r) => Number(r.seq));
  await access((db) =>
    db.deleteFrom("outbox").where("project_id", "=", projectId).where("seq", "in", seqs).execute(),
  );
}

/**
 * Hands committed delivery jobs to the queue, at most one batch, and deletes
 * those handed over. Executors call it right after a command; alert
 * occurrences are left to `drainOutbox` from the wake. External I/O, so call it
 * outside any transaction.
 */
export function drainDeliveries(
  access: StoreAccess,
  projectId: string,
  sinks: Pick<OutboxSinks, "deliveryQueue">,
): Promise<void> {
  return drainKind(access, projectId, "deliver", (jobs) => sinks.deliveryQueue.send(jobs));
}

/**
 * Hands committed outbox entries to their sinks, at most one batch of each
 * kind, and deletes those handed over. Executors call it from the wake.
 * External I/O, so call it outside any transaction. Each kind is drained apart,
 * so a failing `OperatorAlerts` never holds back delivery jobs; if a sink
 * fails, it rejects after both were tried (with an AggregateError if both
 * failed), and the rows left are handed over again by a later drain.
 */
export async function drainOutbox(
  access: StoreAccess,
  scope: { workspaceId: string; projectId: string },
  sinks: OutboxSinks,
  now: number,
): Promise<void> {
  const { projectId } = scope;
  const results = await Promise.allSettled([
    drainDeliveries(access, projectId, sinks),
    drainKind(access, projectId, "alert", (occurrences) => sinks.operatorAlerts.raise(occurrences)),
    drainWebhooks(access, scope, sinks.webhookQueue, now),
  ]);
  const reasons = results.flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
  if (reasons.length === 1) throw reasons[0];
  if (reasons.length > 1)
    throw new AggregateError(reasons, "outbox drain failed for several kinds");
}

/** One wake reads at most this many webhook rows; rows left wake the store again at once. */
export const WEBHOOK_DRAIN_ROWS = 1_000;
/** One send to the `webhooks` queue holds at most this many messages, as `sendBatch` allows. */
export const WEBHOOK_SEND_MAX_MESSAGES = 100;
/** ...and this many bytes of message bodies, below `sendBatch`'s 256 KB with its metadata. */
export const WEBHOOK_SEND_MAX_BYTES = 240_000;
/** Rows a failed send left are not handed over again for this long. */
export const WEBHOOK_SEND_RETRY_MS = 60_000;
/** A row this old, counted from when it was written, is dropped rather than handed over. */
export const WEBHOOK_ROW_MAX_AGE_MS = 28 * 60 * 60 * 1000;

/** The rows of one queue message: an endpoint's, from `first` to `last` in sequence. */
interface WebhookMessage {
  job: WebhookBatchJob;
  endpointId: string;
  first: number;
  last: number;
  bytes: number;
}

/**
 * Hands the webhook outbox's due rows to the `webhooks` queue (ADR 0059). Only the wake calls
 * it, never a command's drain. It first drops at most `WEBHOOK_DRAIN_ROWS` rows older than
 * `WEBHOOK_ROW_MAX_AGE_MS`, setting their endpoints' `lastGivenUpAt` and logging how many. Then
 * it reads at most `WEBHOOK_DRAIN_ROWS` due rows, oldest first, groups them by endpoint into
 * messages of at most `WEBHOOK_BATCH_MAX_EVENTS` events, and sends those in sends of at most
 * `WEBHOOK_SEND_MAX_MESSAGES` messages and `WEBHOOK_SEND_MAX_BYTES` bytes, deleting each send's
 * rows once it is sent. If anything fails (a send, a read, a delete), it holds back every row
 * not yet sent for `WEBHOOK_SEND_RETRY_MS`, those past the 1,000 it read included, and rejects,
 * so a missing binding or a queue outage wakes the store once a minute, not once per thousand
 * rows. Statements bind few parameters, as Durable Objects require: a message's rows are
 * deleted by their endpoint and sequence range.
 */
export async function drainWebhooks(
  access: StoreAccess,
  scope: { workspaceId: string; projectId: string },
  queue: WebhookQueue,
  now: number,
): Promise<void> {
  // Only a due wake drains webhook rows, and a closed store has none due (`nextWakeAt`); this
  // covers a wake that was already running when the workspace closed (ADR 0064).
  if (await access((db) => isStoreClosed(db, scope.projectId))) return;
  try {
    await expireWebhookRows(access, scope.projectId, now);
    await sendDueWebhookRows(access, scope, queue, now);
  } catch (error) {
    await access((db) =>
      db
        .updateTable("webhook_outbox")
        .set({ not_before: now + WEBHOOK_SEND_RETRY_MS })
        .where("project_id", "=", scope.projectId)
        .where("not_before", "<=", now)
        .execute(),
    );
    throw error;
  }
}

async function expireWebhookRows(access: StoreAccess, projectId: string, now: number) {
  const tooOld = now - WEBHOOK_ROW_MAX_AGE_MS;
  const expired = await access((db) =>
    db
      .selectFrom("webhook_outbox")
      .select(["seq", "endpoint_id", "created_at"])
      .where("project_id", "=", projectId)
      .where("created_at", "<=", tooOld)
      .orderBy("created_at")
      .orderBy("seq")
      .limit(WEBHOOK_DRAIN_ROWS)
      .execute(),
  );
  if (expired.length === 0) return;
  // The oldest; the rest go in later wakes. The delete stops at the last row read, in the
  // order they were read, so it drops exactly these.
  const last = expired[expired.length - 1]!;
  const lastCreated = Number(last.created_at);
  const lastSeq = Number(last.seq);
  const endpoints = [...new Set(expired.map((r) => r.endpoint_id))];
  await access(async (db) => {
    for (const endpointId of endpoints) {
      await db
        .updateTable("webhook_endpoints")
        .set({ last_given_up_at: now })
        .where("project_id", "=", projectId)
        .where("id", "=", endpointId)
        .execute();
    }
    await db
      .deleteFrom("webhook_outbox")
      .where("project_id", "=", projectId)
      // The bound on created_at alone lets the age index narrow the range; the pair stops it
      // at the last row read.
      .where("created_at", "<=", lastCreated)
      .where((eb) =>
        eb.or([
          eb("created_at", "<", lastCreated),
          eb.and([eb("created_at", "=", lastCreated), eb("seq", "<=", lastSeq)]),
        ]),
      )
      .execute();
  });
  logError(`dropped ${expired.length} webhook events of project ${projectId} older than 28 hours`);
}

/** Groups due rows by endpoint into queue messages, in the order of each endpoint's oldest row. */
function webhookMessages(
  scope: { workspaceId: string; projectId: string },
  rows: readonly { seq: number | bigint | string; endpoint_id: string; event: string }[],
): WebhookMessage[] {
  const byEndpoint = new Map<string, { seq: number; event: MessageEvent }[]>();
  for (const row of rows) {
    const list = byEndpoint.get(row.endpoint_id) ?? [];
    list.push({ seq: Number(row.seq), event: JSON.parse(row.event) as MessageEvent });
    byEndpoint.set(row.endpoint_id, list);
  }
  const messages: WebhookMessage[] = [];
  for (const [endpointId, list] of byEndpoint) {
    for (let i = 0; i < list.length; i += WEBHOOK_BATCH_MAX_EVENTS) {
      const chunk = list.slice(i, i + WEBHOOK_BATCH_MAX_EVENTS);
      const job: WebhookBatchJob = {
        v: 1,
        kind: WEBHOOK_BATCH_KIND,
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        endpointId,
        events: chunk.map((r) => r.event),
      };
      messages.push({
        job,
        endpointId,
        first: chunk[0]!.seq,
        last: chunk[chunk.length - 1]!.seq,
        bytes: utf8ByteLength(JSON.stringify(job)),
      });
    }
  }
  return messages;
}

/** Packs messages, in order, into sends within `sendBatch`'s count and byte limits. */
function webhookSends(messages: readonly WebhookMessage[]): WebhookMessage[][] {
  const sends: WebhookMessage[][] = [];
  let send: WebhookMessage[] = [];
  let bytes = 0;
  for (const message of messages) {
    const full =
      send.length === WEBHOOK_SEND_MAX_MESSAGES || bytes + message.bytes > WEBHOOK_SEND_MAX_BYTES;
    if (send.length > 0 && full) {
      sends.push(send);
      send = [];
      bytes = 0;
    }
    send.push(message);
    bytes += message.bytes;
  }
  if (send.length > 0) sends.push(send);
  return sends;
}

async function sendDueWebhookRows(
  access: StoreAccess,
  scope: { workspaceId: string; projectId: string },
  queue: WebhookQueue,
  now: number,
) {
  const { projectId } = scope;
  const rows = await access((db) =>
    db
      .selectFrom("webhook_outbox")
      .select(["seq", "endpoint_id", "event"])
      .where("project_id", "=", projectId)
      .where("not_before", "<=", now)
      .where("created_at", "<=", now - WEBHOOK_BATCH_WAIT_MS)
      // Rows past 28 hours that this wake's expiry did not reach are dropped by the next one.
      .where("created_at", ">", now - WEBHOOK_ROW_MAX_AGE_MS)
      .orderBy("seq")
      .limit(WEBHOOK_DRAIN_ROWS)
      .execute(),
  );
  // A message's rows are its endpoint's in its sequence range that were due: every row this
  // drain read for it, since rows are read in sequence, and no row written since, which is later.
  for (const send of webhookSends(webhookMessages(scope, rows))) {
    await queue.send(send.map((m) => m.job));
    await access(async (db) => {
      for (const message of send) {
        await db
          .deleteFrom("webhook_outbox")
          .where("project_id", "=", projectId)
          .where("endpoint_id", "=", message.endpointId)
          .where("seq", ">=", message.first)
          .where("seq", "<=", message.last)
          .where("not_before", "<=", now)
          .where("created_at", "<=", now - WEBHOOK_BATCH_WAIT_MS)
          .where("created_at", ">", now - WEBHOOK_ROW_MAX_AGE_MS)
          .execute();
      }
    });
  }
}
