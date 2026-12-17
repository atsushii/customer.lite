// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from "node:crypto";
import {
  logError,
  parseDeliveryJob,
  parseTrackingJob,
  parseWebhookBatchJob,
  type Clock,
  type DeliveryQueue,
  type QueueMessage,
  type TrackingQueue,
  type WebhookQueue,
} from "@customer-lite/core";
import { inRuntimeTransaction } from "./runtime-transaction";
import type { PostgresPool, PostgresSession } from "./session";

// The queues on `runtime.jobs` (ADR 0079, decision 13): the producers the composition enqueues
// through, and the runner the `delivery` service claims batches with and hands them to the
// composition's consumers as `QueueMessage`s (decision 1).

export type JobQueueName = "deliveries" | "webhooks" | "tracking";

/** A queue's consumer settings, as `apps/workers/wrangler.jsonc` sets them for Cloudflare Queues. */
export interface JobQueueSettings {
  /** The most jobs handed to the consumer at once (`max_batch_size`). */
  readonly batchSize: number;
  /** The retries after the first delivery (`max_retries`); one more retry is the job's end. */
  readonly maxRetries: number;
  /** The delay of a retry that sets none (`retry_delay`). */
  readonly retryDelaySeconds: number;
  /** Whether a job past its retries is kept in `runtime.dead_jobs` (`dead_letter_queue`), or dropped. */
  readonly deadLetter: boolean;
}

/**
 * The settings of `apps/workers/wrangler.jsonc`'s consumers, with Cloudflare's defaults where it
 * sets none (3 retries, no delay). A `deliveries` job past its retries is dropped, as on
 * Cloudflare, where the store's `queued` deadline re-enqueues it.
 */
export const JOB_QUEUE_SETTINGS: Readonly<Record<JobQueueName, JobQueueSettings>> = {
  deliveries: { batchSize: 10, maxRetries: 3, retryDelaySeconds: 0, deadLetter: false },
  tracking: { batchSize: 50, maxRetries: 10, retryDelaySeconds: 0, deadLetter: true },
  webhooks: { batchSize: 5, maxRetries: 20, retryDelaySeconds: 3600, deadLetter: true },
};

/**
 * How long a claimed batch is the runner's: Cloudflare's longest consumer run. A job whose lease
 * expired, its consumer having crashed or hung, is claimable again; consumers are idempotent.
 */
export const JOB_LEASE_MS = 15 * 60_000;

/** The longest retry delay Cloudflare Queues takes: 12 hours. */
const MAX_RETRY_DELAY_SECONDS = 12 * 60 * 60;

/** An ID as the tracking and webhooks parsers read one. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Whether a body is exactly its queue's version-1 job: IDs, references, codes, and times. The
 * tracking and webhooks parsers are exact already; the deliveries one is lenient, so its keys and
 * IDs are checked here.
 */
const READS_AS: Readonly<Record<JobQueueName, (body: unknown) => boolean>> = {
  deliveries: (body) => {
    const job = parseDeliveryJob(body);
    return (
      job !== null &&
      Object.keys(job).length === 5 &&
      [job.workspaceId, job.projectId, job.messageId].every((id) => ID.test(id))
    );
  },
  tracking: (body) => parseTrackingJob(body) !== null,
  webhooks: (body) => parseWebhookBatchJob(body) !== null,
};

/**
 * The producers of the three queues: each send writes its jobs in one statement, due at once. A
 * job that is not exactly its queue's job of IDs and references is refused with the whole send,
 * so no personal data reaches the table. A send rejects when the database does.
 */
export function createPostgresJobQueues(
  pool: PostgresPool,
  clock: Clock,
): { deliveries: DeliveryQueue; webhooks: WebhookQueue; tracking: TrackingQueue } {
  async function enqueue(queue: JobQueueName, bodies: readonly unknown[]): Promise<void> {
    if (bodies.length === 0) return;
    if (!bodies.every(READS_AS[queue])) {
      throw new Error(`refusing a ${queue} job that is not exactly a job of IDs and references`);
    }
    const now = clock.now();
    await inRuntimeTransaction(pool, (session) =>
      session.query(
        `INSERT INTO runtime.jobs (queue, body, visible_at, enqueued_at)
         SELECT $1, body, $2, $2 FROM unnest($3::text[]) WITH ORDINALITY AS b(body, n) ORDER BY n`,
        [queue, now, bodies.map((body) => JSON.stringify(body))],
      ),
    );
  }
  return {
    deliveries: { send: (jobs) => enqueue("deliveries", jobs) },
    webhooks: { send: (batches) => enqueue("webhooks", batches) },
    tracking: { send: (job) => enqueue("tracking", [job]) },
  };
}

export interface PostgresJobRunnerOptions {
  pool: PostgresPool;
  clock: Clock;
  /** The composition's consumer of a batch (`consumeQueueMessages` with the root's ports). */
  consume(messages: readonly QueueMessage[]): Promise<void>;
  /** How long a claimed batch is held; `JOB_LEASE_MS` unless a test says otherwise. */
  leaseMs?: number;
}

export interface PostgresJobRunner {
  /**
   * Claims a batch of `queue`'s due jobs, hands it to the consumer, and settles each job by what
   * the consumer did with its message. Resolves with how many jobs it claimed, and rejects with
   * what the consumer threw, once the batch is settled.
   */
  runBatch(queue: JobQueueName): Promise<number>;
}

type Settlement = { ack: true } | { ack: false; delaySeconds: number | undefined };

/**
 * The runner of decision 13. A claim takes the queue's due jobs, oldest first, with
 * `FOR UPDATE SKIP LOCKED` at READ COMMITTED, so two runners never take one job, and leases them
 * in the same statement: it counts the delivery in `attempts` and hides the job until the lease
 * ends under a token of this claim. The consumer runs outside any transaction. The Queues rules
 * then settle the batch, each statement only on jobs this claim's lease still holds: a message
 * acknowledged, or neither acknowledged nor retried when the consumer resolves, is deleted; one
 * retried, or not yet acknowledged when the consumer rejects, is due again after its delay, or
 * past its retries goes to `runtime.dead_jobs` or, for `deliveries`, is dropped. A run that never
 * settles counts against the retries too: the claim ends a due job already delivered past them.
 * The lease does not stop a consumer that outruns it; the process that runs the runner bounds its
 * consumers' runs below `JOB_LEASE_MS`, or a second runner may deliver the job again meanwhile.
 */
export function createPostgresJobRunner(options: PostgresJobRunnerOptions): PostgresJobRunner {
  const { pool, clock, consume, leaseMs = JOB_LEASE_MS } = options;

  /**
   * Ends jobs past their retries, in `session`'s transaction: into `runtime.dead_jobs` for a queue
   * with a dead-letter queue, else dropped. With `token`, only the jobs this claim's lease holds.
   */
  async function end(
    session: PostgresSession,
    queue: JobQueueName,
    ids: readonly string[],
    token: string | null,
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const held = "id = ANY($1::bigint[]) AND ($2::text IS NULL OR lease_token = $2)";
    const result = JOB_QUEUE_SETTINGS[queue].deadLetter
      ? await session.query(
          `WITH ended AS (
             DELETE FROM runtime.jobs WHERE ${held}
             RETURNING id, queue, body, attempts, enqueued_at)
           INSERT INTO runtime.dead_jobs (id, queue, body, attempts, enqueued_at, died_at)
           SELECT id, queue, body, attempts, enqueued_at, $3 FROM ended`,
          [ids, token, clock.now()],
        )
      : await session.query(`DELETE FROM runtime.jobs WHERE ${held}`, [ids, token]);
    return result.rowCount ?? 0;
  }

  function logEnded(queue: JobQueueName, count: number): void {
    if (count === 0) return;
    logError(
      JOB_QUEUE_SETTINGS[queue].deadLetter
        ? `kept ${count} ${queue} job(s) past their retries as dead jobs`
        : `dropped ${count} ${queue} job(s) past their retries`,
    );
  }

  async function claim(queue: JobQueueName, token: string) {
    const now = clock.now();
    const { maxRetries, batchSize } = JOB_QUEUE_SETTINGS[queue];
    const { rows, ended } = await inRuntimeTransaction(pool, async (session) => {
      // A due job delivered past its retries had runs that never settled (a crash, a hang past the
      // lease): those count against the retries, as on Cloudflare, so it ends here.
      const stale = await session.query(
        `SELECT id::text AS id FROM runtime.jobs
          WHERE queue = $1 AND visible_at <= $2 AND attempts > $3 FOR UPDATE SKIP LOCKED`,
        [queue, now, maxRetries],
      );
      const ended = await end(
        session,
        queue,
        (stale.rows as { id: string }[]).map((row) => row.id),
        null,
      );
      const claimed = await session.query(
        `WITH due AS (
           SELECT id FROM runtime.jobs WHERE queue = $1 AND visible_at <= $2
            ORDER BY visible_at, id LIMIT $3 FOR UPDATE SKIP LOCKED)
         UPDATE runtime.jobs AS j SET attempts = j.attempts + 1, visible_at = $4, lease_token = $5
           FROM due WHERE j.id = due.id
         RETURNING j.id::text AS id, j.body, j.attempts::int AS attempts`,
        [queue, now, batchSize, now + leaseMs, token],
      );
      return { rows: claimed.rows, ended };
    });
    logEnded(queue, ended);
    return (rows as { id: string; body: string; attempts: number }[]).sort((a, b) =>
      BigInt(a.id) < BigInt(b.id) ? -1 : 1,
    );
  }

  async function settle(
    queue: JobQueueName,
    token: string,
    jobs: readonly { id: string; attempts: number; settlement: Settlement }[],
  ): Promise<void> {
    const settings = JOB_QUEUE_SETTINGS[queue];
    const now = clock.now();
    const done: string[] = [];
    const ended: string[] = [];
    const retried: { id: string; at: number }[] = [];
    for (const { id, attempts, settlement } of jobs) {
      if (settlement.ack) done.push(id);
      else if (attempts > settings.maxRetries) ended.push(id);
      else {
        const given = settlement.delaySeconds;
        const delay = Math.min(
          Math.max(Number.isFinite(given) ? given! : settings.retryDelaySeconds, 0),
          MAX_RETRY_DELAY_SECONDS,
        );
        retried.push({ id, at: now + Math.round(delay * 1000) });
      }
    }
    const endedCount = await inRuntimeTransaction(pool, async (session) => {
      if (done.length > 0) {
        await session.query(
          "DELETE FROM runtime.jobs WHERE id = ANY($1::bigint[]) AND lease_token = $2",
          [done, token],
        );
      }
      if (retried.length > 0) {
        await session.query(
          `UPDATE runtime.jobs AS j SET visible_at = r.at, lease_token = NULL
             FROM unnest($1::bigint[], $2::bigint[]) AS r(id, at)
            WHERE j.id = r.id AND j.lease_token = $3`,
          [retried.map((job) => job.id), retried.map((job) => job.at), token],
        );
      }
      return end(session, queue, ended, token);
    });
    logEnded(queue, endedCount);
  }

  return {
    async runBatch(queue) {
      const token = randomUUID();
      const claimed = await claim(queue, token);
      if (claimed.length === 0) return 0;
      const settlements = new Map<string, Settlement>();
      const messages = claimed.map(({ id, body, attempts }): QueueMessage => ({
        body: JSON.parse(body) as unknown,
        attempts,
        ack: () => {
          if (!settlements.has(id)) settlements.set(id, { ack: true });
        },
        retry: (retryOptions) => {
          if (!settlements.has(id)) {
            settlements.set(id, { ack: false, delaySeconds: retryOptions?.delaySeconds });
          }
        },
      }));
      let failure: { error: unknown } | null = null;
      try {
        await consume(messages);
      } catch (error) {
        failure = { error };
      }
      // The Queues rules (decision 1): what the consumer left unsettled is acknowledged when it
      // resolved, and retried after the queue's delay when it rejected.
      await settle(
        queue,
        token,
        claimed.map(({ id, attempts }) => ({
          id,
          attempts,
          settlement:
            settlements.get(id) ??
            (failure === null ? { ack: true } : { ack: false, delaySeconds: undefined }),
        })),
      );
      if (failure !== null) throw failure.error;
      return claimed.length;
    },
  };
}
