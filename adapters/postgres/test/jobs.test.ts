// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import type { DeliveryJob, QueueMessage, TrackingJob, WebhookBatchJob } from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import { describeWebhookQueue } from "@customer-lite/testing-contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createPostgresJobQueues,
  createPostgresJobRunner,
  JOB_LEASE_MS,
  JOB_QUEUE_SETTINGS,
  migratePostgres,
  postgresRuntimeMigrations,
  type JobQueueName,
  type PostgresPool,
} from "../src/index";
import { APP_ROLE, openPgliteDatabase, singleSessionPool, type PgliteDatabase } from "./pglite";

// The queues on `runtime.jobs` (ADR 0079, decision 13): the producers the composition enqueues
// through, and the runner that claims a batch per queue under a lease and hands it to the
// consumers as `QueueMessage`s, keeping the Queues rules of decision 1.

let database: PgliteDatabase;
let pool: PostgresPool;
const clock = new ManualClock(Date.UTC(2026, 0, 1));

beforeAll(async () => {
  database = await openPgliteDatabase();
  await database.asOwner(() =>
    migratePostgres(
      database.db,
      [{ schema: "runtime", migrations: postgresRuntimeMigrations }],
      1,
      APP_ROLE,
    ),
  );
  pool = singleSessionPool(database);
});
beforeEach(async () => {
  await database.db.exec("DELETE FROM runtime.jobs; DELETE FROM runtime.dead_jobs;");
  clock.set(Date.UTC(2026, 0, 1));
});
afterAll(() => database.close());

interface JobRow {
  id: number;
  queue: JobQueueName;
  body: string;
  attempts: number;
  visible_at: number;
}
const jobs = async (queue?: JobQueueName) =>
  (
    await database.db.query<JobRow>(
      `SELECT id::int AS id, queue, body, attempts::int AS attempts, visible_at::float8 AS visible_at
         FROM runtime.jobs ${queue === undefined ? "" : "WHERE queue = $1"} ORDER BY id`,
      queue === undefined ? [] : [queue],
    )
  ).rows;
const deadJobs = async () =>
  (
    await database.db.query<{ queue: string; body: string; attempts: number }>(
      "SELECT queue, body, attempts::int AS attempts FROM runtime.dead_jobs ORDER BY id",
    )
  ).rows;

const deliveryJob = (messageId: string): DeliveryJob => ({
  v: 1,
  kind: "deliver",
  workspaceId: "wsp_1",
  projectId: "prj_1",
  messageId,
});
const clickJob = (eventId: string): TrackingJob => ({
  v: 1,
  kind: "click",
  eventId,
  projectId: "prj_1",
  messageId: "msg_1",
  linkIndex: 0,
  at: 1,
  class: "direct",
  reason: null,
  classifierVersion: "2026-11-01",
});
const webhookBatch = (endpointId: string): WebhookBatchJob => ({
  v: 1,
  kind: "webhook_batch",
  workspaceId: "wsp_1",
  projectId: "prj_1",
  endpointId,
  events: [
    {
      id: `mev_${endpointId}`,
      type: "message.delivered",
      at: 1,
      messageId: "msg_1",
      engagement: null,
      linkIndex: null,
      reason: null,
    },
  ],
});

/** Enqueues one job of `queue` per name, by its producer. */
async function enqueue(queue: JobQueueName, names: string[]): Promise<void> {
  const producers = createPostgresJobQueues(pool, clock);
  if (queue === "deliveries") await producers.deliveries.send(names.map(deliveryJob));
  else if (queue === "webhooks") await producers.webhooks.send(names.map(webhookBatch));
  else for (const name of names) await producers.tracking.send(clickJob(name));
}

/** A runner whose consumer does `consume` with each batch, and the batches it was handed. */
function runnerWith(consume: (messages: readonly QueueMessage[]) => Promise<void> | void) {
  const handed: QueueMessage[][] = [];
  const runner = createPostgresJobRunner({
    pool,
    clock,
    consume: async (messages) => {
      handed.push([...messages]);
      await consume(messages);
    },
  });
  return { runner, handed };
}

describeWebhookQueue(
  "Postgres jobs table",
  () => ({
    queue: createPostgresJobQueues(pool, clock).webhooks,
    received: async () =>
      (await jobs("webhooks")).map((row) => JSON.parse(row.body) as WebhookBatchJob),
  }),
  () =>
    createPostgresJobQueues(
      { connect: () => Promise.reject(new Error("the database is unreachable")) },
      clock,
    ).webhooks,
);

describe("the producers", () => {
  it("write each job of each queue as one row, due now and not yet delivered", async () => {
    const producers = createPostgresJobQueues(pool, clock);
    await producers.deliveries.send([deliveryJob("msg_a"), deliveryJob("msg_b")]);
    await producers.tracking.send(clickJob("evt_a"));
    await producers.webhooks.send([webhookBatch("whk_a")]);
    expect(
      (await jobs()).map(({ queue, body, attempts, visible_at }) => ({
        queue,
        body: JSON.parse(body) as unknown,
        attempts,
        visible_at,
      })),
    ).toEqual([
      { queue: "deliveries", body: deliveryJob("msg_a"), attempts: 0, visible_at: clock.now() },
      { queue: "deliveries", body: deliveryJob("msg_b"), attempts: 0, visible_at: clock.now() },
      { queue: "tracking", body: clickJob("evt_a"), attempts: 0, visible_at: clock.now() },
      { queue: "webhooks", body: webhookBatch("whk_a"), attempts: 0, visible_at: clock.now() },
    ]);
  });

  it("send nothing for an empty send of deliveries", async () => {
    await createPostgresJobQueues(pool, clock).deliveries.send([]);
    expect(await jobs()).toEqual([]);
  });

  // Decision 13: bodies are the Queues payloads, IDs and references only. A producer writes only a
  // job that is exactly its queue's version-1 job, so a field such as an address never reaches
  // the table, and a refused send writes none of its jobs.
  it("refuse a job that is not exactly its queue's job of IDs and references", async () => {
    const producers = createPostgresJobQueues(pool, clock);
    const withAddress = { email: "person@example.com" };
    await expect(
      producers.deliveries.send([
        deliveryJob("msg_ok"),
        { ...deliveryJob("msg_a"), ...withAddress } as DeliveryJob,
      ]),
    ).rejects.toThrow(/refusing a deliveries job/);
    await expect(
      producers.deliveries.send([{ ...deliveryJob("msg_a"), messageId: "person@example.com" }]),
    ).rejects.toThrow(/refusing a deliveries job/);
    await expect(
      producers.tracking.send({ ...clickJob("evt_a"), ...withAddress } as TrackingJob),
    ).rejects.toThrow(/refusing a tracking job/);
    await expect(
      producers.webhooks.send([
        webhookBatch("whk_ok"),
        { ...webhookBatch("whk_a"), ...withAddress } as WebhookBatchJob,
      ]),
    ).rejects.toThrow(/refusing a webhooks job/);
    expect(await jobs()).toEqual([]);
  });
});

describe("the per-queue settings", () => {
  // Decision 13: those of apps/workers/wrangler.jsonc, with Cloudflare Queues' defaults where it
  // sets none (3 retries, no retry delay).
  it("are apps/workers/wrangler.jsonc's consumers'", () => {
    const text = readFileSync(
      new URL("../../../apps/workers/wrangler.jsonc", import.meta.url),
      "utf8",
    );
    const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1")) as {
      queues: {
        consumers: {
          queue: string;
          max_batch_size: number;
          max_retries?: number;
          retry_delay?: number;
          dead_letter_queue?: string;
        }[];
      };
    };
    const fromWrangler = Object.fromEntries(
      config.queues.consumers.map((consumer) => [
        consumer.queue,
        {
          batchSize: consumer.max_batch_size,
          maxRetries: consumer.max_retries ?? 3,
          retryDelaySeconds: consumer.retry_delay ?? 0,
          deadLetter: consumer.dead_letter_queue !== undefined,
        },
      ]),
    );
    expect(JOB_QUEUE_SETTINGS).toEqual(fromWrangler);
  });
});

describe("runtime.dead_jobs", () => {
  it("takes the jobs of exactly the queues with a dead-letter queue", async () => {
    for (const [queue, { deadLetter }] of Object.entries(JOB_QUEUE_SETTINGS)) {
      const insert = database.db.query(
        `INSERT INTO runtime.dead_jobs (id, queue, body, attempts, enqueued_at, died_at)
         VALUES (1, $1, '{}', 1, 1, 1)`,
        [queue],
      );
      if (deadLetter) await expect(insert).resolves.toBeDefined();
      else await expect(insert).rejects.toThrow(/check constraint/);
      await database.db.exec("DELETE FROM runtime.dead_jobs");
    }
  });
});

describe("the runner", () => {
  it("claims a batch of at most the queue's batch size, of that queue only, oldest first", async () => {
    await enqueue("tracking", ["evt_t"]);
    await enqueue(
      "deliveries",
      Array.from({ length: 12 }, (_, i) => `msg_${i}`),
    );
    const { runner, handed } = runnerWith(() => undefined);
    expect(await runner.runBatch("deliveries")).toBe(10);
    expect(handed[0]!.map((message) => (message.body as DeliveryJob).messageId)).toEqual(
      Array.from({ length: 10 }, (_, i) => `msg_${i}`),
    );
    expect(await runner.runBatch("deliveries")).toBe(2);
    expect(await runner.runBatch("deliveries")).toBe(0);
    expect((await jobs()).map((row) => row.queue)).toEqual(["tracking"]);
  });

  it("counts attempts from 1", async () => {
    await enqueue("deliveries", ["msg_a"]);
    const attempts: number[] = [];
    const { runner } = runnerWith((messages) => {
      for (const message of messages) {
        attempts.push(message.attempts);
        message.retry();
      }
    });
    await runner.runBatch("deliveries");
    await runner.runBatch("deliveries");
    await runner.runBatch("deliveries");
    expect(attempts).toEqual([1, 2, 3]);
  });

  it("acknowledges each message neither acknowledged nor retried when the consumer returns", async () => {
    await enqueue("deliveries", ["msg_a", "msg_b", "msg_c"]);
    const { runner } = runnerWith((messages) => {
      messages[1]!.retry({ delaySeconds: 0 });
    });
    await runner.runBatch("deliveries");
    expect((await jobs()).map((row) => JSON.parse(row.body) as DeliveryJob)).toEqual([
      deliveryJob("msg_b"),
    ]);
  });

  it("retries every message not yet acknowledged when the consumer throws", async () => {
    await enqueue("webhooks", ["whk_a", "whk_b", "whk_c"]);
    const { runner } = runnerWith((messages) => {
      messages[0]!.ack();
      messages[1]!.retry({ delaySeconds: 5 });
      throw new Error("the consumer failed");
    });
    await expect(runner.runBatch("webhooks")).rejects.toThrow("the consumer failed");
    const rows = await jobs("webhooks");
    expect(
      rows.map((row) => [(JSON.parse(row.body) as WebhookBatchJob).endpointId, row.visible_at]),
    ).toEqual([
      ["whk_b", clock.now() + 5_000],
      // Unsettled: the queue's retry delay.
      ["whk_c", clock.now() + JOB_QUEUE_SETTINGS.webhooks.retryDelaySeconds * 1000],
    ]);
  });

  it("retries after the delay given, or else after the queue's retry delay", async () => {
    await enqueue("webhooks", ["whk_a", "whk_b"]);
    const { runner } = runnerWith((messages) => {
      messages[0]!.retry({ delaySeconds: 30 });
      messages[1]!.retry();
    });
    await runner.runBatch("webhooks");
    expect((await jobs("webhooks")).map((row) => row.visible_at)).toEqual([
      clock.now() + 30_000,
      clock.now() + 3_600_000,
    ]);
    // Not before its delay: the batch waits, then each comes due in turn.
    const second = runnerWith(() => undefined);
    clock.advance(29_999);
    expect(await second.runner.runBatch("webhooks")).toBe(0);
    clock.advance(1);
    expect(await second.runner.runBatch("webhooks")).toBe(1);
    clock.advance(3_600_000);
    expect(await second.runner.runBatch("webhooks")).toBe(1);
    expect(await jobs()).toEqual([]);
  });

  it("retries a deliveries job without a delay at once, the queue having no retry delay", async () => {
    await enqueue("deliveries", ["msg_a"]);
    const { runner } = runnerWith((messages) => messages[0]!.retry());
    await runner.runBatch("deliveries");
    expect((await jobs()).map((row) => row.visible_at)).toEqual([clock.now()]);
  });

  /** Runs batches of `queue` whose consumer retries everything, until the queue is empty. */
  async function retryUntilGone(queue: JobQueueName): Promise<number[]> {
    const attempts: number[] = [];
    const { runner } = runnerWith((messages) => {
      for (const message of messages) {
        attempts.push(message.attempts);
        message.retry({ delaySeconds: 0 });
      }
    });
    while ((await runner.runBatch(queue)) > 0);
    return attempts;
  }

  it("drops a deliveries job past its retries, as Cloudflare does without a dead-letter queue", async () => {
    await enqueue("deliveries", ["msg_a"]);
    const { maxRetries } = JOB_QUEUE_SETTINGS.deliveries;
    expect(await retryUntilGone("deliveries")).toEqual(
      Array.from({ length: maxRetries + 1 }, (_, i) => i + 1),
    );
    expect(await deadJobs()).toEqual([]);
  });

  for (const queue of ["webhooks", "tracking"] as const) {
    it(`moves a ${queue} job past its retries to the dead jobs`, async () => {
      await enqueue(queue, ["job_a"]);
      const body = (await jobs(queue))[0]!.body;
      const { maxRetries } = JOB_QUEUE_SETTINGS[queue];
      expect(await retryUntilGone(queue)).toEqual(
        Array.from({ length: maxRetries + 1 }, (_, i) => i + 1),
      );
      expect(await deadJobs()).toEqual([{ queue, body, attempts: maxRetries + 1 }]);
    });
  }

  // A run that never settles (a crash, a hang past the lease) counts against the retries, as on
  // Cloudflare: past them the job is a dead job or dropped rather than delivered again.
  for (const queue of ["deliveries", "webhooks", "tracking"] as const) {
    it(`ends a ${queue} job whose runs never settled once its deliveries pass its retries`, async () => {
      await enqueue(queue, ["job_a"]);
      const body = (await jobs(queue))[0]!.body;
      const { maxRetries, deadLetter } = JOB_QUEUE_SETTINGS[queue];
      const attempts: number[] = [];
      for (let run = 0; run < maxRetries + 2; run += 1) {
        const crashed = runnerWith((messages) => {
          for (const message of messages) attempts.push(message.attempts);
          return new Promise<void>(() => undefined);
        });
        void crashed.runner.runBatch(queue);
        await waitFor(() => attempts.length === Math.min(run + 1, maxRetries + 1));
        clock.advance(JOB_LEASE_MS);
      }
      expect(attempts).toEqual(Array.from({ length: maxRetries + 1 }, (_, i) => i + 1));
      expect(await runnerWith(() => undefined).runner.runBatch(queue)).toBe(0);
      expect(await jobs()).toEqual([]);
      expect(await deadJobs()).toEqual(
        deadLetter ? [{ queue, body, attempts: maxRetries + 1 }] : [],
      );
    });
  }

  it("bounds a retry's delay to between none and Cloudflare's 12 hours, and reads a delay that is no number as none given", async () => {
    await enqueue("webhooks", ["whk_a", "whk_b", "whk_c"]);
    const { runner } = runnerWith((messages) => {
      messages[0]!.retry({ delaySeconds: -5 });
      messages[1]!.retry({ delaySeconds: 13 * 3600 });
      messages[2]!.retry({ delaySeconds: Number.NaN });
    });
    await runner.runBatch("webhooks");
    expect((await jobs("webhooks")).map((row) => row.visible_at)).toEqual([
      clock.now(),
      clock.now() + 12 * 3_600_000,
      clock.now() + 3_600_000,
    ]);
  });

  it("delivers a job again once the lease of a consumer that never settled has expired", async () => {
    await enqueue("deliveries", ["msg_a"]);
    // The first runner's consumer never returns, as one whose process died.
    const crashed = runnerWith(() => new Promise<void>(() => undefined));
    void crashed.runner.runBatch("deliveries");
    await waitFor(() => crashed.handed.length === 1);
    const second = runnerWith(() => undefined);
    clock.advance(JOB_LEASE_MS - 1);
    expect(await second.runner.runBatch("deliveries")).toBe(0);
    clock.advance(1);
    expect(await second.runner.runBatch("deliveries")).toBe(1);
    expect(second.handed[0]!.map((message) => message.attempts)).toEqual([2]);
    expect(await jobs()).toEqual([]);
  });

  it("changes nothing when a runner settles after its lease expired and another claimed the job", async () => {
    await enqueue("deliveries", ["msg_a"]);
    let release!: () => void;
    const late = runnerWith(async (messages) => {
      await new Promise<void>((resolve) => (release = resolve));
      messages[0]!.retry({ delaySeconds: 0 });
    });
    const lateRun = late.runner.runBatch("deliveries");
    await waitFor(() => late.handed.length === 1);
    clock.advance(JOB_LEASE_MS);
    const holding = runnerWith(() => new Promise<void>(() => undefined));
    void holding.runner.runBatch("deliveries");
    await waitFor(() => holding.handed.length === 1);
    release();
    await lateRun;
    // Still the second runner's, under its lease.
    expect((await jobs()).map((row) => [row.attempts, row.visible_at])).toEqual([
      [2, clock.now() + JOB_LEASE_MS],
    ]);
  });
});

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(condition()).toBe(true);
}
