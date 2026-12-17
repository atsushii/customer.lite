// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { noOperatorAlerts } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { contractCommands } from "@customer-lite/testing-contracts";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createNodeSqliteExecutor } from "../src/index";

// A send reads its run's event by ID (ADR 0072), so the statement's project filter is what keeps
// another project's event out of the email when projects share one database, as the Postgres
// target will have. Each contract target gives every project its own store, so this reads over a
// shared one.
it("reads no other project's event by its ID when projects share one database", async () => {
  const shared = new DatabaseSync(":memory:");
  const a = scopeForTest("wsp_1", "prj_shared_a");
  const b = scopeForTest("wsp_1", "prj_shared_b");
  const executor = createNodeSqliteExecutor({
    commands: contractCommands,
    clock: new ManualClock(Date.UTC(2026, 0, 1)),
    ids: randomIdGenerator,
    deliveryQueue: { send: async () => {} },
    operatorAlerts: noOperatorAlerts,
    webhookQueue: { send: async () => {} },
    onWake: async () => ({ more: false }),
    openDatabase: () => shared,
  });
  await executor.execute(b, "upsertCustomer", {
    id: "ada",
    email: "ada@example.test",
    attributes: {},
  });
  const event = await executor.execute(b, "ingestEvent", {
    customerId: "ada",
    name: "signup",
    properties: { plan: "b-plan" },
  });
  if (event.status !== "accepted") throw new Error("expected the event to be accepted");

  expect(await executor.execute(b, "contractEvent", { id: event.eventId })).toMatchObject({
    properties: { plan: "b-plan" },
  });
  expect(await executor.execute(a, "contractEvent", { id: event.eventId })).toBeNull();
});
