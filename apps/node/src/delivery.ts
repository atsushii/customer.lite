// SPDX-License-Identifier: AGPL-3.0-only
import {
  JOB_LEASE_MS,
  type JobQueueName,
  type PostgresJobRunner,
} from "@customer-lite/adapter-postgres";
import { logError, type QueueMessage } from "@customer-lite/core";
import { pollEvery, type PollingLoop } from "./polling";

// The `delivery` service (ADR 0079, decisions 13 and 17): one polling loop per queue of
// `runtime.jobs`, each claiming a batch through P9's runner and handing it to `composition`'s
// consumers, so a slow queue (a webhook receiver) never holds back another.

/** How long a queue's loop waits after a poll that found no due job. */
export const DELIVERY_POLL_INTERVAL_MS = 1_000;

/**
 * The longest a consumer runs on one batch: a minute inside the claim's lease, so a run that
 * outlasts it is settled while the lease still holds.
 */
export const CONSUMER_RUN_LIMIT_MS = JOB_LEASE_MS - 60_000;

/** Every queue `delivery` consumes. */
export const DELIVERY_QUEUES: readonly JobQueueName[] = ["deliveries", "webhooks", "tracking"];

/**
 * `consume`, rejected once it has run `limitMs`. It cannot stop the run itself, so what the run
 * has not settled is retried once the lease would have ended (the Queues rule otherwise retries
 * it after the queue's delay, at once for `deliveries`), and no other runner claims it while
 * this run may still be at it. Should the run outlast even that, what it still does is
 * idempotent, as a redelivered job's is (ADR 0011).
 */
export function boundedConsumer(
  consume: (messages: readonly QueueMessage[]) => Promise<void>,
  limitMs: number = CONSUMER_RUN_LIMIT_MS,
): (messages: readonly QueueMessage[]) => Promise<void> {
  const leaseLeftSeconds = Math.max(JOB_LEASE_MS - limitMs, 0) / 1_000;
  return async (messages) => {
    const settled = new Set<QueueMessage>();
    const tracked = messages.map((message): QueueMessage => ({
      body: message.body,
      attempts: message.attempts,
      ack: () => {
        settled.add(message);
        message.ack();
      },
      retry: (options) => {
        settled.add(message);
        message.retry(options);
      },
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        for (const message of messages) {
          if (!settled.has(message)) message.retry({ delaySeconds: leaseLeftSeconds });
        }
        reject(new Error(`a consumer run outlasted its limit of ${limitMs} ms`));
      }, limitMs);
    });
    try {
      await Promise.race([consume(tracked), limit]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface DeliveryService {
  /**
   * Claims and consumes every queue's due jobs until none is due, beside the loops: what the
   * acceptance driver drains with. Resolves with how many jobs it claimed.
   */
  drain(): Promise<number>;
  /** Stops claiming: resolves once every batch in flight has been consumed and settled. */
  stop(): Promise<void>;
}

export interface DeliveryOptions {
  /** P9's runner, on its own pool, consuming through `boundedConsumer`. */
  runner: Pick<PostgresJobRunner, "runBatch">;
  /** `DELIVERY_POLL_INTERVAL_MS` unless a test says otherwise. */
  intervalMs?: number;
}

/** Starts a loop per queue; `stop` ends them, letting batches in flight finish. */
export function startDelivery({
  runner,
  intervalMs = DELIVERY_POLL_INTERVAL_MS,
}: DeliveryOptions): DeliveryService {
  let stopped = false;
  const inFlight = new Set<Promise<number>>();
  const runBatch = (queue: JobQueueName): Promise<number> => {
    const batch = runner.runBatch(queue);
    inFlight.add(batch);
    const forget = () => void inFlight.delete(batch);
    batch.then(forget, forget);
    return batch;
  };
  const settled = async () => {
    while (inFlight.size > 0) await Promise.allSettled(inFlight);
  };
  const loops: PollingLoop[] = DELIVERY_QUEUES.map((queue) =>
    pollEvery(intervalMs, `consuming a ${queue} batch`, async () => (await runBatch(queue)) > 0),
  );
  return {
    async drain() {
      let claimed = 0;
      while (!stopped) {
        const counts = await Promise.all(
          // A batch that failed is the loops' to retry: the drain stops short of it.
          DELIVERY_QUEUES.map((queue) =>
            runBatch(queue).catch((error: unknown) => {
              logError(`draining a ${queue} batch failed`, error);
              return 0;
            }),
          ),
        );
        const round = counts.reduce((sum, count) => sum + count, 0);
        claimed += round;
        // The loops' batches too, which hold their jobs out of this drain's claims.
        const loopsBusy = inFlight.size > 0;
        await settled();
        if (round === 0 && !loopsBusy) break;
      }
      return claimed;
    },
    async stop() {
      stopped = true;
      await Promise.all(loops.map((loop) => loop.stop()));
      await settled();
    },
  };
}
