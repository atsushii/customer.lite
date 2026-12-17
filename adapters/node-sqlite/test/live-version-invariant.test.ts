// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  noOperatorAlerts,
  projectCommands,
  runWake,
  type ProjectCommand,
} from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { savedWorkflow } from "@customer-lite/testing-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNodeSqliteExecutor } from "../src/index";

// An active workflow always has a live version (ADR 0033). A store that breaks
// this (code older than ADR 0033 activating after a rollback) must not start runs
// on a guessed version, and must not hide the broken invariant.

const commands = {
  ...projectCommands,
  /** Writes an active workflow without a live version, as pre-ADR-0033 code would. */
  corruptWorkflow: (async (tx, _input, env) => {
    const saved = await projectCommands.upsertWorkflow(
      tx,
      {
        by: { kind: "project_key", id: "key_test" },
        id: "welcome",
        name: "Welcome",
        definition: {
          trigger: { type: "event", event: "signup" },
          steps: [
            {
              id: "mail",
              type: "send_email",
              from: "team@example.test",
              subject: "Hi",
              body: "Hello",
            },
          ],
        },
      },
      env,
    );
    const { definition: _definition, ...record } = savedWorkflow(saved);
    await tx.workflows.put({ ...record, status: "active", activationEpoch: 1, liveVersion: null });
  }) satisfies ProjectCommand<Record<string, never>, void>,
};

afterEach(() => vi.restoreAllMocks());

describe("an active workflow without a live version", () => {
  it("starts no run and reports the broken invariant with internal IDs only", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const executor = createNodeSqliteExecutor({
      commands,
      clock: new ManualClock(Date.UTC(2026, 0, 1)),
      ids: randomIdGenerator,
      deliveryQueue: { send: async () => {} },
      operatorAlerts: noOperatorAlerts,
      webhookQueue: { send: async () => {} },
      onWake: (execute) => runWake(execute),
    });
    const scope = scopeForTest("wsp_1", "prj_invariant");
    await executor.execute(scope, "corruptWorkflow", {});
    // Distinctive values that the log redaction would not mask, so the assertions
    // below catch them if the log line ever carries the customer or the payload.
    const customerId = "ext-customer-7f3a9";
    const payloadValue = "payload-value-5c1e2";
    await executor.execute(scope, "upsertCustomer", { id: customerId, email: "ada@example.test" });

    const event = await executor.execute(scope, "ingestEvent", {
      customerId,
      name: "signup",
      properties: { plan: payloadValue },
    });

    expect(event).toMatchObject({ status: "accepted", duplicate: false });
    expect(
      (await executor.execute(scope, "listMessages", { customerId, limit: 10 })).items,
    ).toEqual([]);
    expect(errors).toHaveBeenCalledTimes(1);
    const logged = errors.mock.calls.flat().join(" ");
    expect(logged).toContain("welcome");
    expect(logged).toContain("prj_invariant");
    expect(logged).not.toContain(customerId);
    expect(logged).not.toContain(payloadValue);
    expect(logged).not.toContain("ada@example.test");
  });
});
