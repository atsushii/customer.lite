// SPDX-License-Identifier: AGPL-3.0-only
import {
  SCHEDULER_POLL_INTERVAL_MS,
  type PostgresScheduler,
} from "@customer-lite/adapter-postgres";
import { logError, type Clock } from "@customer-lite/core";
import { pollEvery } from "./polling";

// The `scheduler` service (ADR 0079, decisions 11 and 17): P10's scheduler polled every second,
// and the daily cleanup once a UTC day.

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SchedulerService {
  /**
   * Polls now (after the loop's claim in flight, if any), and resolves once every wake started so
   * far has finished.
   */
  fireDueWakes(): Promise<void>;
  /** Stops claiming: resolves once every wake in flight, and the cleanup, has finished. */
  stop(): Promise<void>;
}

export interface SchedulerOptions {
  /** P10's scheduler, on the pool its executor shares. */
  scheduler: Pick<PostgresScheduler, "poll" | "idle">;
  clock: Clock;
  /**
   * The daily cleanup (`composition`'s `runScheduledTask` with the sign-in cleanup's cron). It is
   * idempotent, so every replica runs it once a UTC day: a second run changes nothing.
   */
  cleanUp(): Promise<void>;
  /** `SCHEDULER_POLL_INTERVAL_MS` unless a test says otherwise. */
  intervalMs?: number;
}

/** Starts the loop; the first poll runs the day's cleanup, as the first of each later UTC day does. */
export function startScheduler({
  scheduler,
  clock,
  cleanUp,
  intervalMs = SCHEDULER_POLL_INTERVAL_MS,
}: SchedulerOptions): SchedulerService {
  let cleanedDay: number | null = null;
  let cleaning: Promise<void> | null = null;
  /** Starts the day's cleanup beside the wakes, once a UTC day and one at a time. */
  const cleanUpOncePerDay = () => {
    const day = Math.floor(clock.now() / DAY_MS);
    if (day === cleanedDay || cleaning !== null) return;
    cleanedDay = day;
    cleaning = cleanUp()
      .catch((error: unknown) => logError("the daily cleanup failed", error))
      .finally(() => (cleaning = null));
  };
  const loop = pollEvery(intervalMs, "polling for due wakes", async () => {
    cleanUpOncePerDay();
    return (await scheduler.poll()) > 0;
  });
  return {
    async fireDueWakes() {
      await scheduler.poll();
      await scheduler.idle();
    },
    async stop() {
      await loop.stop();
      await scheduler.idle();
      await cleaning;
    },
  };
}
