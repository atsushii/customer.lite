// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkflowDefinition } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// What in a project still sends from a sending domain (ADR 0039's amendment of 2026-11-29 on the actions), on
// every executor: the active, unpaused workflows whose live version sends from it while the
// project's sending is not paused, and its messages still to be sent, matched on the whole domain.

const HOUR_MS = 60 * 60 * 1000;

const mailFrom = (from: string, event = "signup"): WorkflowDefinition => ({
  trigger: { type: "event", event },
  steps: [{ id: "mail", type: "send_email", from, subject: "Hi", body: "Hello" }],
});

export function describeSendingDomainUse(harness: () => ProjectExecutorHarness): void {
  describe("sending domain use", () => {
    const setUp = async () => {
      const h = harness();
      h.clock.advance(HOUR_MS);
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", {
        ...verifiedExampleTest,
        verifiedDomains: ["example.test", "news.example.test"],
      });
      const client = approvalClient(h, scope);
      const exec = h.executor.execute.bind(h.executor);
      const use = (domain: string) => exec(scope, "sendingDomainUse", { domain });
      return { h, scope, client, exec, use };
    };

    it("names the active workflows whose live version sends from the domain, matched on the whole domain", async () => {
      const t = await setUp();
      expect(await t.use("example.test")).toEqual({ workflowIds: [], unsentMessages: 0 });
      await t.client.save("welcome", mailFrom("Team@Example.Test"));
      // Saved, not active: nothing sends from it yet.
      expect((await t.use("example.test")).workflowIds).toEqual([]);
      await t.client.activate("welcome");
      await t.client.save("news", mailFrom("news@news.example.test", "news"));
      await t.client.activate("news");
      expect((await t.use("example.test")).workflowIds).toEqual(["welcome"]);
      expect((await t.use("news.example.test")).workflowIds).toEqual(["news"]);
      expect((await t.use("other.test")).workflowIds).toEqual([]);
      // A new live version from another domain frees it.
      await t.client.save("welcome", mailFrom("team@news.example.test"));
      await t.client.activate("welcome");
      expect((await t.use("example.test")).workflowIds).toEqual([]);
    });

    it("counts the domain's messages still to be sent, not those a pause holds or those settled", async () => {
      const t = await setUp();
      await t.client.save("welcome", mailFrom("team@example.test"));
      await t.client.activate("welcome");
      for (const id of ["ada", "bob"]) {
        await t.exec(t.scope, "upsertCustomer", { id, email: `${id}@example.test` });
      }
      await t.exec(t.scope, "ingestEvent", { customerId: "ada", name: "signup" });
      expect(await t.use("example.test")).toEqual({ workflowIds: ["welcome"], unsentMessages: 1 });
      expect((await t.use("news.example.test")).unsentMessages).toBe(0);
      // Paused: the workflow and the mail it holds do not keep the domain.
      await t.client.call("workflows.pause", { id: "welcome" });
      await t.exec(t.scope, "ingestEvent", { customerId: "bob", name: "signup" });
      const [held] = (await t.exec(t.scope, "listMessages", { customerId: "bob", limit: 10 }))
        .items;
      expect(await t.exec(t.scope, "claimSend", { messageId: held!.id, provider: "fake" })).toEqual(
        { status: "not_claimable", state: "waiting" },
      );
      expect(await t.use("example.test")).toEqual({ workflowIds: [], unsentMessages: 1 });
    });

    it("names no workflow while the project's sending is paused", async () => {
      const t = await setUp();
      await t.client.save("welcome", mailFrom("team@example.test"));
      await t.client.activate("welcome");
      await t.client.call("sending.pause", {});
      expect((await t.use("example.test")).workflowIds).toEqual([]);
    });
  });
}
