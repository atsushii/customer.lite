// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectScope } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// The project store's side of the send budget (ADR 0013, ADR 0062 step 7), on every executor:
// a claim reserves a unit from an installed lease or asks for one without claiming; a lease is
// installed once, only for the store's own pending request; an exhausted budget holds the message
// at the plan limit; and the budget's wake releases only that store's plan-limited messages.

const HOUR_MS = 60 * 60 * 1000;

export function describeSendBudget(harness: () => ProjectExecutorHarness): void {
  describe("send budget reservation", () => {
    const setUp = async () => {
      const h = harness();
      // Ahead of the platform's clock, so a wake for now never fires by itself mid-test.
      h.clock.advance(HOUR_MS);
      const project = async () => {
        const scope = h.newProject();
        await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
        await h.executor.execute(scope, "upsertWorkflow", {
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
        });
        await h.executor.execute(scope, "contractMakeLatestLive", { workflowId: "welcome" });
        return scope;
      };
      const queue = async (scope: ProjectScope, customerId: string) => {
        await h.executor.execute(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
        });
        await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
        const [message] = (
          await h.executor.execute(scope, "listMessages", { customerId, limit: 1 })
        ).items;
        return message!.id;
      };
      const claim = (scope: ProjectScope, messageId: string, exhaustedLeaseKey?: string) =>
        h.executor.execute(scope, "claimSend", {
          messageId,
          provider: "fake",
          reserveBudget: true,
          ...(exhaustedLeaseKey === undefined ? {} : { exhaustedLeaseKey }),
        });
      const leaseKeyOf = async (scope: ProjectScope, messageId: string) => {
        const needed = await claim(scope, messageId);
        if (needed.status !== "budget_needed") throw new Error(`got ${needed.status}`);
        return needed.leaseKey;
      };
      const lease = (grantId: string, amount: number) => ({
        grantId,
        amount,
        expiresAt: h.clock.now() + HOUR_MS,
        source: { kind: "allowance" as const },
      });
      return { h, project, queue, claim, leaseKeyOf, lease };
    };

    it("installs a lease once, only in the store whose request it answers", async () => {
      const t = await setUp();
      const a = await t.project();
      const b = await t.project();
      const key = await t.leaseKeyOf(a, await t.queue(a, "ada"));
      const install = { leaseKey: key, lease: t.lease("lea_a", 1) };
      expect(await t.h.executor.execute(b, "installSendBudgetLease", install)).toEqual({
        installed: false,
      });
      expect(await t.h.executor.execute(a, "installSendBudgetLease", install)).toEqual({
        installed: true,
      });
      expect(await t.h.executor.execute(a, "installSendBudgetLease", install)).toEqual({
        installed: false,
      });
      // The other store still has no lease: its claim asks for one.
      expect((await t.claim(b, await t.queue(b, "bob"))).status).toBe("budget_needed");
    });

    it("reserves no more than a lease lends, and a released unit is reserved again", async () => {
      const t = await setUp();
      const a = await t.project();
      const first = await t.queue(a, "ada");
      const second = await t.queue(a, "bob");
      const key = await t.leaseKeyOf(a, first);
      await t.h.executor.execute(a, "installSendBudgetLease", {
        leaseKey: key,
        lease: t.lease("lea_one", 1),
      });
      const claimed = await t.claim(a, first);
      if (claimed.status !== "claimed") throw new Error(`got ${claimed.status}`);
      expect((await t.claim(a, second)).status).toBe("budget_needed");
      await t.h.executor.execute(a, "recordOutcome", {
        messageId: first,
        attemptId: claimed.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "rejected", retryable: false, providerReason: "test" },
      });
      expect((await t.claim(a, second)).status).toBe("claimed");
    });

    it("holds the message at the plan limit, and the budget's wake releases only that store's", async () => {
      const t = await setUp();
      const a = await t.project();
      const b = await t.project();
      const mine = await t.queue(a, "ada");
      const theirs = await t.queue(b, "bob");
      expect(await t.claim(a, mine, await t.leaseKeyOf(a, mine))).toEqual({
        status: "waiting_for_budget",
        registerWaiting: true,
      });
      expect(await t.claim(b, theirs, await t.leaseKeyOf(b, theirs))).toEqual({
        status: "waiting_for_budget",
        registerWaiting: true,
      });
      expect(await t.h.executor.execute(a, "getMessage", { id: mine })).toMatchObject({
        state: "waiting",
        reason: "plan_limit",
        attemptCount: 0,
      });
      await t.h.executor.execute(a, "wakeForBudget", {});
      await t.h.fireWake(a);
      await t.h.fireWake(b);
      expect(await t.h.executor.execute(a, "getMessage", { id: mine })).toMatchObject({
        state: "queued",
      });
      expect(await t.h.executor.execute(b, "getMessage", { id: theirs })).toMatchObject({
        state: "waiting",
        reason: "plan_limit",
      });
    });
  });
}
