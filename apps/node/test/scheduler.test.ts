// SPDX-License-Identifier: AGPL-3.0-only
import {
  createPostgresScheduler,
  type PostgresPool,
  type PostgresPoolClient,
} from "@customer-lite/adapter-postgres";
import { ManualClock } from "@customer-lite/core/testing";
import { describe, expect, it, vi } from "vitest";
import { startScheduler } from "../src/scheduler";

// The `scheduler` service's loop over P10's scheduler (ADR 0079, decision 11), on a pool that
// answers its claim and release from a table in memory, so a test can hold a claim at a step and
// move the clock under it. P10's own tests run the same statements on PGlite and Postgres.

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

interface Wake {
  nextAt: number;
  leaseToken: string | null;
  leaseExpiresAt: number | null;
}

/**
 * `runtime.project_wakeups` in memory, every project bound to `wsp_sched`, behind a pool whose
 * sessions answer the claim and the release. `hold(step)` makes the next statement starting with
 * `step` wait until the returned gate opens.
 */
function wakeTable() {
  const wakes = new Map<string, Wake>();
  const holds: { step: string; opened: Promise<void>; arrived: () => void }[] = [];
  async function query(text: string, params: unknown[] = []) {
    const held = holds.findIndex((h) => text.startsWith(h.step));
    if (held >= 0) {
      const [h] = holds.splice(held, 1);
      h!.arrived();
      await h!.opened;
    }
    if (text.startsWith("WITH due AS")) {
      const [now, limit, token, expiresAt] = params as [number, number, string, number];
      const due = [...wakes]
        .filter(([, w]) => w.nextAt <= now && (w.leaseExpiresAt ?? 0) <= now)
        .sort(([a, x], [b, y]) => x.nextAt - y.nextAt || a.localeCompare(b))
        .slice(0, limit);
      for (const [, w] of due) Object.assign(w, { leaseToken: token, leaseExpiresAt: expiresAt });
      return {
        rows: due.map(([id, w]) => ({
          project_id: id,
          workspace_id: "wsp_sched",
          next_at: w.nextAt,
        })),
      };
    }
    if (text.startsWith("UPDATE runtime.project_wakeups SET lease_token = NULL")) {
      const [id, token] = params as [string, string];
      const w = wakes.get(id);
      if (w?.leaseToken === token) Object.assign(w, { leaseToken: null, leaseExpiresAt: null });
      return { rows: [] };
    }
    if (/^(BEGIN|SELECT set_config\(|COMMIT$|ROLLBACK$)/.test(text)) return { rows: [] };
    throw new Error(`the wake table does not answer: ${text.slice(0, 40)}`);
  }
  const pool: PostgresPool = {
    connect: async (): Promise<PostgresPoolClient> => ({ query, release: () => undefined }),
  };
  return {
    pool,
    dueAt(projectId: string, at: number) {
      wakes.set(projectId, { nextAt: at, leaseToken: null, leaseExpiresAt: null });
    },
    /** What the executor's wake does at its end when no work is left: no wake is due. */
    settle(projectId: string) {
      wakes.delete(projectId);
    },
    /** Holds the next statement starting with `step`; resolves `arrived` once it is held. */
    hold(step: string) {
      const g = gate();
      let arrived!: () => void;
      const reached = new Promise<void>((resolve) => (arrived = resolve));
      holds.push({ step, opened: g.opened, arrived });
      return { reached, open: g.open };
    },
  };
}

function schedulerOn(
  table: ReturnType<typeof wakeTable>,
  clock: ManualClock,
  blocked = new Map<string, Promise<void>>(),
) {
  const woken: string[] = [];
  const scheduler = createPostgresScheduler({
    pool: table.pool,
    clock,
    runWake: async (scope) => {
      woken.push(scope.projectId);
      await blocked.get(scope.projectId);
      table.settle(scope.projectId);
    },
  });
  // The loop polls once at start, then not for a minute unless a poll claims.
  const service = startScheduler({ scheduler, clock, cleanUp: async () => {}, intervalMs: 60_000 });
  return { scheduler, service, woken };
}

describe("the scheduler service over P10's scheduler", () => {
  it("claims at the clock as the claim runs, not as the loop's poll began", async () => {
    const clock = new ManualClock(0);
    const table = wakeTable();
    table.dueAt("prj_a", 1_000);
    // The loop's first poll waits for its transaction to begin while the wake falls due.
    const begin = table.hold("BEGIN");
    const { service, woken } = schedulerOn(table, clock);
    await begin.reached;
    clock.advance(1_000);
    begin.open();
    await vi.waitFor(() => expect(woken).toEqual(["prj_a"]));
    await service.stop();
  });

  it("leaves the slots the loop's claim cannot use to a poll beside it, which claims after it at the clock then", async () => {
    const clock = new ManualClock(0);
    const table = wakeTable();
    table.dueAt("prj_a", 1_000);
    // The loop's first claim has run at 0, found nothing due, and waits to commit.
    const commit = table.hold("COMMIT");
    const { scheduler, service, woken } = schedulerOn(table, clock);
    await commit.reached;
    clock.advance(1_000);
    const polled = scheduler.poll();
    commit.open();
    expect(await polled).toBe(1);
    await scheduler.idle();
    expect(woken).toEqual(["prj_a"]);
    await service.stop();
  });

  it("fires the wakes due now without first waiting for the wakes running", async () => {
    const clock = new ManualClock(0);
    const table = wakeTable();
    table.dueAt("prj_running", 0);
    table.dueAt("prj_due", 1_000);
    const running = gate();
    const { service, woken } = schedulerOn(
      table,
      clock,
      new Map([["prj_running", running.opened]]),
    );
    await vi.waitFor(() => expect(woken).toEqual(["prj_running"]));
    clock.advance(1_000);
    const fired = service.fireDueWakes();
    await vi.waitFor(() => expect(woken).toEqual(["prj_running", "prj_due"]));
    running.open();
    await fired;
    await service.stop();
  });
});
