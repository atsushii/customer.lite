// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from "vitest";
import { attempt, queuedMessages } from "./operator-alerts";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";

export function describeAudienceSelection(harness: () => ProjectExecutorHarness) {
  describe("saved audience selection", () => {
    it("keeps matches visible when email is blocked, paginates and scopes each read", async () => {
      const h = harness(),
        scope = h.newProject(),
        other = h.newProject();
      const run = h.executor.execute.bind(h.executor);
      for (const id of ["a", "b", "c"])
        await run(scope, "upsertCustomer", {
          id,
          attributes: { location: "japan" },
          email: id === "c" ? null : id + "@example.test",
        });
      await run(scope, "unsubscribeCustomer", { id: "a" });
      const input = {
        name: "Japan",
        idempotencyKey: "save-japan",
        condition: { attribute: "location", operator: "equals", value: "japan" } as const,
      };
      const audience = await run(scope, "createAudience", input);
      if ("error" in audience) throw new Error(audience.error);
      expect(await run(scope, "createAudience", input)).toEqual(audience);
      expect(await run(other, "getAudience", { id: audience.id })).toBeNull();
      const first = await run(scope, "previewAudience", {
        recipients: { inAudience: audience.id },
        after: null,
        limit: 2,
      });
      if ("error" in first) throw new Error(first.error);
      expect(first.matches).toEqual([
        { id: "c", exclusions: ["no_address"] },
        { id: "b", exclusions: [] },
      ]);
      const tail = await run(scope, "previewAudience", {
        recipients: { inAudience: audience.id },
        after: first.next,
        limit: 2,
      });
      if ("error" in tail) throw new Error(tail.error);
      expect(tail.matches).toEqual([{ id: "a", exclusions: ["unsubscribed"] }]);
      expect(tail.next).toBeNull();
    });
    it("includes an event received at the exact start of the observed window", async () => {
      const h = harness();
      const scope = h.newProject();
      const run = h.executor.execute.bind(h.executor);
      await run(scope, "upsertCustomer", { id: "visitor", email: "visitor@example.test" });
      await run(scope, "ingestEvent", { customerId: "visitor", name: "login" });
      const audience = await run(scope, "createAudience", {
        name: "Inactive",
        idempotencyKey: "inactive",
        condition: { event: "login", operator: "not_performed", within: "P90D" },
      });
      if ("error" in audience) throw new Error(audience.error);
      const input = { recipients: { inAudience: audience.id }, after: null, limit: 10 };
      h.clock.advance(90 * 86_400_000);
      expect(await run(scope, "previewAudience", input)).toMatchObject({ unknown: 0, matches: [] });
      h.clock.advance(1);
      expect(await run(scope, "previewAudience", input)).toMatchObject({
        unknown: 0,
        eligible: ["visitor"],
      });
    });

    it("rejects an unknown explicit customer at its input path without disclosing the ID", async () => {
      const h = harness();
      const scope = h.newProject();
      const api = approvalClient(h, scope);
      const hidden = "private-ref";
      await h.executor.execute(h.newProject(), "upsertCustomer", { id: hidden });
      await h.executor.execute(scope, "upsertCustomer", { id: "own" });
      const explicit = { customers: ["own", hidden] };
      for (const [action, input, path] of [
        [
          "audiences.create",
          { name: "Fixed", idempotencyKey: "request", condition: explicit },
          "condition.customers.1",
        ],
        ["audiences.preview", { recipients: explicit }, "recipients.customers.1"],
      ] as const) {
        await expect(api.call(action, input)).rejects.toMatchObject({
          code: "validation_error",
          issues: [{ path, message: expect.not.stringContaining(hidden) }],
        });
      }
    });

    it("shows an explicit customer once with both unsubscribe and provider suppression reasons", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      const { tags } = await attempt(h, scope, messageId!, {
        status: "accepted",
        providerMessageId: "provider-message",
      });
      await h.executor.execute(scope, "applyProviderEvents", {
        events: [
          {
            providerEventId: "bounce",
            providerMessageId: "provider-message",
            type: "hard_bounce",
            tags,
            occurredAt: h.clock.now(),
          },
        ],
      });
      await h.executor.execute(scope, "unsubscribeCustomer", { id: "c1" });
      const api = approvalClient(h, scope);
      expect(
        await api.call("audiences.preview", { recipients: { customers: ["c1", "c1"] } }),
      ).toMatchObject({
        matching: 1,
        eligible: 0,
        matches: [{ id: "c1", exclusions: ["unsubscribed", "suppressed"] }],
      });
    });
    it("persists opaque project-scoped keys for explicit membership and rejects conflicting retries", async () => {
      const h = harness();
      const scope = h.newProject();
      const run = h.executor.execute.bind(h.executor);
      await run(scope, "upsertCustomer", { id: "external-member" });
      const input = {
        name: "Fixed",
        condition: { customers: ["external-member", "external-member"] },
        idempotencyKey: "fixed",
      };
      const audience = await run(scope, "createAudience", input);
      if ("error" in audience) throw new Error(audience.error);
      expect(audience.condition).toEqual({
        customerKeys: [expect.stringMatching(/^cus_[a-f0-9]{32}$/)],
      });
      expect(await run(scope, "createAudience", { ...input, name: "Other" })).toEqual({
        error: "replay_conflict",
      });
      await run(scope, "upsertCustomer", { id: "external-member", email: "member@example.test" });
      expect(
        await run(scope, "previewAudience", {
          recipients: { inAudience: audience.id },
          limit: 1,
          after: null,
        }),
      ).toMatchObject({ eligible: ["external-member"] });
    });

    it("keeps inactivity unknown until a full observation window has passed", async () => {
      const h = harness(),
        scope = h.newProject(),
        run = h.executor.execute.bind(h.executor);
      await run(scope, "upsertCustomer", { id: "quiet" });
      const a = await run(scope, "createAudience", {
        name: "Quiet",
        idempotencyKey: "quiet",
        condition: { event: "logged_in", operator: "not_performed", within: "P90D" },
      });
      if ("error" in a) throw new Error(a.error);
      const input = { recipients: { inAudience: a.id }, after: null, limit: 50 };
      expect(await run(scope, "previewAudience", input)).toMatchObject({ unknown: 1 });
      h.clock.advance(90 * 86400000);
      expect(await run(scope, "previewAudience", input)).toMatchObject({
        matches: [{ id: "quiet" }],
      });
      await run(scope, "ingestEvent", { customerId: "quiet", name: "logged_in" });
      expect(await run(scope, "previewAudience", input)).toMatchObject({ matches: [] });
    });
  });
}
