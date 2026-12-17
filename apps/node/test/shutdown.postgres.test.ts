// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from "node:events";
import {
  createPostgresJobQueues,
  createPostgresJobRunner,
  createPostgresPool,
} from "@customer-lite/adapter-postgres";
import type { DeliveryJob } from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startDelivery } from "../src/delivery";
import { exitOnShutdownSignals, run } from "../src/main";
import { startServices } from "../src/services";
import { openInstallationDatabase, TestServer } from "./node-postgres";

// `SIGTERM` on a real Postgres (ADR 0079, decision 17): the `delivery` service stops claiming, lets
// the job in flight finish and settle under its lease, and the process exits.

let server: TestServer;

beforeAll(async () => {
  server = await TestServer.open();
});

afterAll(() => server.close());

const job = (messageId: string): DeliveryJob => ({
  v: 1,
  kind: "deliver",
  workspaceId: "wsp_1",
  projectId: "prj_1",
  messageId,
});

describe("a SIGTERM to delivery", () => {
  it("finishes the job in flight, settles it, claims no other, and exits", async () => {
    const database = await openInstallationDatabase(server);
    await run("migrate", {
      DATABASE_URL: database.databaseUrl,
      MIGRATION_DATABASE_URL: database.migrationDatabaseUrl,
    });
    const pool = createPostgresPool("DATABASE_URL", database.databaseUrl, "read committed", {
      max: 3,
    });
    const admin = await database.admin();
    try {
      const clock = new ManualClock(Date.parse("2026-12-01T00:00:00Z"));
      const queues = createPostgresJobQueues(pool, clock);
      await queues.deliveries.send([job("msg_in_flight")]);

      let entered!: () => void;
      const inFlight = new Promise<void>((resolve) => (entered = resolve));
      let finish!: () => void;
      const finishing = new Promise<void>((resolve) => (finish = resolve));
      const consumed: string[] = [];
      const delivery = startDelivery({
        runner: createPostgresJobRunner({
          pool,
          clock,
          consume: async (messages) => {
            consumed.push(...messages.map((m) => (m.body as { messageId: string }).messageId));
            entered();
            await finishing;
          },
        }),
        intervalMs: 10,
      });
      await inFlight;

      const signals = new EventEmitter();
      const exits: number[] = [];
      exitOnShutdownSignals(
        {
          once: (signal, listener) => signals.once(signal, listener),
          exit: (code) => void exits.push(code),
        },
        () => delivery.stop(),
      );
      signals.emit("SIGTERM");
      await queues.deliveries.send([job("msg_after_the_signal")]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(exits).toEqual([]);

      finish();
      await vi.waitFor(() => expect(exits).toEqual([0]));
      expect(consumed).toEqual(["msg_in_flight"]);
      // The job in flight was acknowledged under its lease; the later one was never claimed.
      const { rows } = await admin.query(
        "SELECT body::jsonb->>'messageId' AS message_id, attempts::int AS attempts, lease_token FROM runtime.jobs ORDER BY id",
      );
      expect(rows).toEqual([
        { message_id: "msg_after_the_signal", attempts: 0, lease_token: null },
      ]);
    } finally {
      await admin.end();
      await pool.end();
    }
  });

  it("through the services: close lets the batch in flight settle before it ends the pools", async () => {
    const database = await openInstallationDatabase(server);
    const env = {
      APP_ORIGIN: "https://app.example.test",
      // Approvals answered in the response: the delivery wiring needs no system mail.
      SEND_APPROVAL_DELIVERY: "response",
      DATABASE_URL: database.databaseUrl,
      MIGRATION_DATABASE_URL: database.migrationDatabaseUrl,
    };
    await run("migrate", env);
    const clock = new ManualClock(Date.parse("2026-12-01T00:00:00Z"));
    const services = await startServices(env, ["delivery"], {
      clock,
      dashboardDirectory: null,
      pollIntervalMs: 10,
    });
    const pool = createPostgresPool("DATABASE_URL", database.databaseUrl, "read committed", {
      max: 1,
    });
    const admin = await database.admin();
    try {
      // Every project transaction reads the bindings first: holding them holds the job in flight.
      await admin.query("BEGIN");
      await admin.query("LOCK TABLE runtime.project_bindings IN ACCESS EXCLUSIVE MODE");
      await createPostgresJobQueues(pool, clock).deliveries.send([job("msg_held")]);
      const leased = async () =>
        (await admin.query("SELECT 1 FROM runtime.jobs WHERE lease_token IS NOT NULL")).rows.length;
      await vi.waitFor(async () => expect(await leased()).toBe(1));

      let closed = false;
      const closing = services.close().then(() => (closed = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(closed).toBe(false);
      await admin.query("COMMIT");
      await closing;
      // Settled under its lease, acknowledged or retried, before the pools ended.
      expect(await leased()).toBe(0);
    } finally {
      await admin.query("ROLLBACK").catch(() => undefined);
      await admin.end();
      await pool.end();
    }
  });
});
