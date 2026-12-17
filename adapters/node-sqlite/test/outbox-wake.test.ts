// SPDX-License-Identifier: AGPL-3.0-only
import { ALERT_OUTBOX_RETRY_MS } from "@customer-lite/adapter-sql";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { noOperatorAlerts } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { contractCommands } from "@customer-lite/testing-contracts";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createNodeSqliteExecutor } from "../src/index";

// An outbox row written while a wake runs registers no wake of its own, as a due wake hands it
// over; that wake drains after it settles its due wakes. So the settle itself must leave the row
// a wake, or a crash between the settle and the drain would leave it none (ADR 0079, decisions 10
// and 11).

it("leaves an outbox row written during a wake a wake when that wake settles, before it drains", async () => {
  const database = new DatabaseSync(":memory:");
  const clock = new ManualClock(Date.UTC(2026, 0, 1));
  const scope = scopeForTest("wsp_1", "prj_outbox_wake");
  const wakes = () =>
    database
      .prepare("SELECT at - ? AS after FROM wakeups WHERE project_id = ? ORDER BY at")
      .all(clock.now(), scope.projectId)
      .map((row) => Number(row.after));
  // The wakes at each hand-over: the command's own drain after commit, then the wake's drain,
  // where a crash would leave the store as it is then.
  const atSend: number[][] = [];
  const executor = createNodeSqliteExecutor({
    commands: contractCommands,
    clock,
    ids: randomIdGenerator,
    // Down, so the row stays for every drain.
    deliveryQueue: {
      send: async () => {
        atSend.push(wakes());
        throw new Error("down");
      },
    },
    operatorAlerts: noOperatorAlerts,
    webhookQueue: { send: async () => {} },
    onWake: async (execute) => {
      await execute("contractOutbox", { messageId: "msg_during_wake" });
      return { more: false };
    },
    openDatabase: () => database,
  });
  await executor.execute(scope, "contractScheduleWake", { at: clock.now() });

  await executor.runDueWakes(scope).catch(() => {});

  expect(atSend).toEqual([[0], [ALERT_OUTBOX_RETRY_MS]]);
});
