// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from "node:crypto";
import {
  logError,
  scopeForScheduledWake,
  type Clock,
  type ProjectScope,
} from "@customer-lite/core";
import pg from "pg";
import { createPostgresPool, POOL_CONNECT_TIMEOUT_MS } from "./pool";
import { inRuntimeTransaction } from "./runtime-transaction";
import type { PostgresPool } from "./session";

// The scheduler (ADR 0079, decision 11): it fires each project's wake once
// `runtime.project_wakeups` says it is due, as a Durable Object's alarm fires. Several replicas
// are safe; there is no cron sweeper, since the table is the index.

/** How often the `scheduler` service polls for due wakes. */
export const SCHEDULER_POLL_INTERVAL_MS = 1_000;
/** The sessions of a `scheduler` process's pool, which its claims, releases, and wakes share. */
export const SCHEDULER_POOL_SIZE = 10;
/**
 * The most wakes a scheduler runs at once. A wake borrows one session at a time (ADR 0079's
 * amendment of 2026-12-10), and so does each release in its place, which leaves one session for
 * the claim: no wake, release, or claim waits for a session of a pool this size.
 */
export const SCHEDULER_CONCURRENT_WAKES = SCHEDULER_POOL_SIZE - 1;
/** How long a scheduler waits for a session of its pool before the claim or the wake fails. */
export const SCHEDULER_CONNECT_TIMEOUT_MS = POOL_CONNECT_TIMEOUT_MS;
/**
 * How long a claim holds its project: longer than a wake's bounded rounds of short transactions
 * normally take, though the executor's lock and statement timeouts do not guarantee it. A wake whose scheduler died is claimed again once it expires, within the same
 * minute as the settle's extra wake (ADR 0079's amendment of 2026-12-10), so recovery after any
 * crash takes up to a minute. One that outruns it may overlap the next claim's: safe, since each
 * of the wake's steps re-reads its state under the project's lock.
 */
export const WAKE_LEASE_MS = 60_000;

/**
 * A `scheduler` process's pool on the database `url` (held in the setting `setting`), at READ
 * COMMITTED: `SCHEDULER_POOL_SIZE` sessions, each wait for one bounded by
 * `SCHEDULER_CONNECT_TIMEOUT_MS`, and each statement by `QUERY_TIMEOUT_MS`. Hand it to the scheduler and to the executor that runs its
 * wakes, and to nothing else: the queue producers the executor drains to get their own pool, since
 * a drain sends to the queues alongside its own session, and `SCHEDULER_CONCURRENT_WAKES` counts
 * one session per wake. A session lost while idle in the pool is logged, never left an unhandled
 * error.
 */
export function createPostgresSchedulerPool(setting: string, url: string): pg.Pool {
  return createPostgresPool(setting, url, "read committed", { max: SCHEDULER_POOL_SIZE });
}

export interface PostgresSchedulerOptions {
  /** The pool of `createPostgresSchedulerPool`, which the executor running the wakes shares. */
  pool: PostgresPool;
  clock: Clock;
  /**
   * Fires the project's wake: the Postgres executor's `runDueWakes`. A wake holds its slot until
   * this settles, so every sink it calls (the queues, `OperatorAlerts`) must bound its own time.
   */
  runWake(scope: ProjectScope): Promise<void>;
}

export interface PostgresScheduler {
  /**
   * Claims as many due wakes as it has free slots for, commits the claim, and starts each wake.
   * A poll asked for while another's claim is in flight claims once that one settles, with the
   * slots it left and the clock as it is then. Resolves with how many it claimed, without waiting
   * for the wakes; rejects when the claim fails, its pool's session wait included.
   */
  poll(): Promise<number>;
  /**
   * Resolves once no poll's claim is in flight and every wake started has finished and released
   * its lease: a shutdown stops calling `poll`, then waits for this.
   */
  idle(): Promise<void>;
}

/**
 * The scheduler of decision 11:
 * 1. **Claim.** One READ COMMITTED transaction takes the due wakes of bound projects, earliest
 *    first, with `FOR UPDATE SKIP LOCKED`, so two schedulers never claim one, and leases them
 *    under this claim's token in the same statement. It commits before any wake runs, so no row
 *    lock is held while a wake waits for its project's lock. "Due" is by the injected clock,
 *    never the database's `now()`.
 * 2. **Run.** Each wake runs in the scope its project's binding (`runtime.project_bindings`)
 *    names, at most `SCHEDULER_CONCURRENT_WAKES` at once. A failed wake is logged; the executor
 *    has registered its retry.
 * 3. **Release.** The lease is cleared only if this claim's token still holds it, so a wake whose
 *    lease expired never clears a newer claim. Releasing never writes `next_at`: only the
 *    executor's transaction does. A wake still due (more work, or the settle's extra wake a
 *    minute on, ADR 0079's amendment of 2026-12-10) is claimed again at a later poll.
 */
export function createPostgresScheduler(options: PostgresSchedulerOptions): PostgresScheduler {
  const { pool, clock, runWake } = options;
  /** Polls whose claim is in flight or waits its turn, and wakes running or releasing. */
  const polling = new Set<Promise<unknown>>();
  const running = new Set<Promise<void>>();
  /** The last poll asked for: the next one claims once it settles. */
  let lastPoll: Promise<unknown> = Promise.resolve();

  async function claim(limit: number, token: string): Promise<ProjectScope[]> {
    const { rows } = await inRuntimeTransaction(pool, (session) => {
      // Due by the clock as the claim runs, not as the poll was asked for.
      const now = clock.now();
      return session.query(
        `WITH due AS (
           SELECT w.project_id FROM runtime.project_wakeups w
            WHERE w.next_at <= $1 AND (w.lease_expires_at IS NULL OR w.lease_expires_at <= $1)
              AND EXISTS (SELECT 1 FROM runtime.project_bindings b WHERE b.project_id = w.project_id)
            ORDER BY w.next_at, w.project_id LIMIT $2 FOR UPDATE OF w SKIP LOCKED)
         UPDATE runtime.project_wakeups AS w SET lease_token = $3, lease_expires_at = $4
           FROM due, runtime.project_bindings b
          WHERE w.project_id = due.project_id AND b.project_id = w.project_id
         RETURNING w.project_id, b.workspace_id, w.next_at`,
        [now, limit, token, now + WAKE_LEASE_MS],
      );
    });
    return (
      (rows as { project_id: string; workspace_id: string; next_at: number }[])
        // Earliest first, as the claim took them: an UPDATE returns its rows in no set order.
        .sort((a, b) =>
          a.next_at < b.next_at || (a.next_at === b.next_at && a.project_id < b.project_id)
            ? -1
            : 1,
        )
        .map((row) =>
          // The binding the executor wrote from a command's scope; it checks the scope again.
          scopeForScheduledWake({ workspaceId: row.workspace_id, projectId: row.project_id }),
        )
    );
  }

  async function release(projectId: string, token: string): Promise<void> {
    await inRuntimeTransaction(pool, (session) =>
      session.query(
        `UPDATE runtime.project_wakeups SET lease_token = NULL, lease_expires_at = NULL
          WHERE project_id = $1 AND lease_token = $2`,
        [projectId, token],
      ),
    );
  }

  function start(scope: ProjectScope, token: string): void {
    const wake = (async () => {
      try {
        await runWake(scope);
      } catch (error) {
        logError("a scheduled wake failed", error);
      }
      try {
        await release(scope.projectId, token);
      } catch (error) {
        // The lease expires instead.
        logError("releasing a wake's lease failed", error);
      }
    })().finally(() => running.delete(wake));
    running.add(wake);
  }

  /** One claim at a time, so it may fill every slot free as it starts without taking another's. */
  async function pollOnce(): Promise<number> {
    const free = SCHEDULER_CONCURRENT_WAKES - running.size;
    if (free <= 0) return 0;
    const token = randomUUID();
    const claimed = await claim(free, token);
    for (const scope of claimed) start(scope, token);
    return claimed.length;
  }

  return {
    poll() {
      const polled = lastPoll.then(() => pollOnce());
      lastPoll = polled.catch(() => undefined);
      polling.add(polled);
      void polled.finally(() => polling.delete(polled)).catch(() => undefined);
      return polled;
    },
    async idle() {
      while (polling.size > 0 || running.size > 0) {
        await Promise.allSettled([...polling, ...running]);
      }
    },
  };
}
