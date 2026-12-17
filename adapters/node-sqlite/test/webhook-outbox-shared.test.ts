// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  noOperatorAlerts,
  WEBHOOK_BATCH_WAIT_MS,
  type MessageEvent,
  type WebhookBatchJob,
} from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { contractCommands } from "@customer-lite/testing-contracts";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { createNodeSqliteExecutor } from "../src/index";

// The webhook outbox's statements touch many rows at once (a hold, a drain, a range delete), so
// their project filter is what keeps projects apart when projects share one database, as the
// Postgres target will have. Each contract target gives every project its own store, so this
// runs them over a shared one.

const event = (n: number): MessageEvent => ({
  id: `mev_shared_${n}`,
  type: "message.delivered",
  at: 1,
  messageId: "msg_shared",
  engagement: null,
  linkIndex: null,
  reason: null,
});

afterEach(() => vi.restoreAllMocks());

it("keeps each project's webhook rows apart when projects share one database", async () => {
  const shared = new DatabaseSync(":memory:");
  const clock = new ManualClock(Date.UTC(2026, 0, 1));
  const a = scopeForTest("wsp_1", "prj_shared_a");
  const b = scopeForTest("wsp_1", "prj_shared_b");
  const sent: WebhookBatchJob[] = [];
  const executor = createNodeSqliteExecutor({
    commands: contractCommands,
    clock,
    ids: randomIdGenerator,
    deliveryQueue: { send: async () => {} },
    operatorAlerts: noOperatorAlerts,
    // Project A's queue is down; B's is not.
    webhookQueue: {
      send: async (batches) => {
        if (batches.some((batch) => batch.projectId === a.projectId)) throw new Error("down");
        sent.push(...batches);
      },
    },
    onWake: async () => ({ more: false }),
    openDatabase: () => shared,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await executor.execute(a, "contractWebhookRows", {
    endpointId: "whk_a",
    count: 3,
    event: event(1),
  });
  await executor.execute(b, "contractWebhookRows", {
    endpointId: "whk_b",
    count: 3,
    event: event(2),
  });
  clock.advance(WEBHOOK_BATCH_WAIT_MS);
  // A's failed drain holds back A's rows only, so B's wake still sends B's, and only B's.
  await executor.runDueWakes(a).catch(() => {});
  await executor.runDueWakes(b);
  expect(sent.map((batch) => [batch.projectId, batch.endpointId, batch.events.length])).toEqual([
    [b.projectId, "whk_b", 3],
  ]);
  // B's sent rows were deleted, and A's are still there for their retry.
  const left = shared
    .prepare("SELECT project_id, count(*) AS n FROM webhook_outbox GROUP BY project_id")
    .all();
  expect(left).toEqual([{ project_id: a.projectId, n: 3 }]);
});
