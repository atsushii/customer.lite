// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkflowDefinition } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// Variables filled in at send time (ADR 0072), on every executor: claimSend renders the step's
// subject, text, and html for the customer it has just rechecked and the run's trigger event, read
// by ID in the project's own store. The message row keeps the content as written, and nothing
// filled in is stored.

const HOUR_MS = 60 * 60 * 1000;

const templated = (content: { body?: string; html?: string }): WorkflowDefinition => ({
  trigger: { type: "event", event: "signup" },
  steps: [
    {
      id: "mail",
      type: "send_email",
      from: "team@example.test",
      subject: 'Hi {{ customer.first_name | default: "there" }}, your {{ event.plan }} plan',
      body: "{{ customer.first_name }} <{{ customer.email }}> {{ customer.id }} {{ event.plan }}",
      html: '<p title="{{ customer.first_name }}">{{ customer.first_name }} {{ event.plan | default: "free" }}</p>',
      ...content,
    },
  ],
});

export function describeSendRendering(harness: () => ProjectExecutorHarness): void {
  describe("send-time rendering", () => {
    const setUp = async () => {
      const h = harness();
      // Ahead of the platform's own time, so a wake registered for now never fires by itself.
      h.clock.advance(HOUR_MS);
      const project = async (content: { body?: string; html?: string } = {}) => {
        const scope = h.newProject();
        await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
        const client = approvalClient(h, scope);
        await client.save("welcome", templated(content));
        await client.activate("welcome");
        const exec = h.executor.execute.bind(h.executor);
        const upsert = (id: string, attributes: Record<string, unknown>) =>
          exec(scope, "upsertCustomer", { id, email: `${id}@example.test`, attributes } as never);
        /** Starts a run for the customer; its message queues at once. */
        const queue = async (customerId: string, properties: Record<string, unknown> = {}) => {
          const event = await exec(scope, "ingestEvent", {
            customerId,
            name: "signup",
            properties,
          } as never);
          if (event.status !== "accepted") throw new Error("expected the event to be accepted");
          const [message] = (await exec(scope, "listMessages", { customerId, limit: 10 })).items;
          expect(message).toMatchObject({ state: "queued" });
          return { ...message!, eventId: event.eventId };
        };
        const claimedEmail = async (messageId: string) => {
          const claim = await exec(scope, "claimSend", { messageId, provider: "fake" });
          if (claim.status !== "claimed") throw new Error(`expected a claim, got ${claim.status}`);
          return claim.email;
        };
        return { scope, exec, upsert, queue, claimedEmail };
      };
      return { h, project };
    };

    it("fills in the customer's attributes as they are at the claim, and the trigger event's properties", async () => {
      const t = await setUp();
      const p = await t.project();
      await p.upsert("ada", { first_name: "Ada" });
      const message = await p.queue("ada", { plan: "pro" });
      await p.upsert("ada", { first_name: "Augusta" });

      expect(await p.claimedEmail(message.id)).toEqual({
        to: "ada@example.test",
        from: "team@example.test",
        subject: "Hi Augusta, your pro plan",
        text: "Augusta <ada@example.test> ada pro",
        html: '<p title="Augusta">Augusta pro</p>',
      });
      // The row keeps the template; no filled-in copy is stored anywhere in the project's store.
      expect(await p.exec(p.scope, "getMessage", { id: message.id })).toMatchObject({
        subject: 'Hi {{ customer.first_name | default: "there" }}, your {{ event.plan }} plan',
        body: "{{ customer.first_name }} <{{ customer.email }}> {{ customer.id }} {{ event.plan }}",
      });
      const stored = await t.h.storedText(p.scope);
      expect(stored).not.toContain("Hi Augusta");
      expect(stored).not.toContain("Augusta <ada@example.test>");
    });

    it("fills in a retry from the customer as they are at that claim, and keeps the row's template", async () => {
      const t = await setUp();
      const p = await t.project();
      await p.upsert("ada", { first_name: "Ada" });
      const message = await p.queue("ada", { plan: "pro" });
      const first = await p.exec(p.scope, "claimSend", { messageId: message.id, provider: "fake" });
      if (first.status !== "claimed") throw new Error("expected a claim");
      expect(first.email.subject).toBe("Hi Ada, your pro plan");
      await p.exec(p.scope, "recordOutcome", {
        messageId: message.id,
        attemptId: first.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "rejected", retryable: true, providerReason: "throttled" },
      });
      await p.upsert("ada", { first_name: "Augusta" });
      t.h.clock.advance(HOUR_MS);
      expect((await p.claimedEmail(message.id)).subject).toBe("Hi Augusta, your pro plan");
      expect(await p.exec(p.scope, "getMessage", { id: message.id })).toMatchObject({
        subject: 'Hi {{ customer.first_name | default: "there" }}, your {{ event.plan }} plan',
      });
    });

    it("leaves the message queued when the event cannot be read, and claims it later", async () => {
      const t = await setUp();
      const p = await t.project();
      await p.upsert("ada", { first_name: "Ada" });
      const message = await p.queue("ada", { plan: "pro" });
      const before = await p.exec(p.scope, "getMessage", { id: message.id });
      await expect(
        p.exec(p.scope, "contractClaimSendEventReadThrows", {
          messageId: message.id,
          provider: "fake",
        }),
      ).rejects.toThrow("contract: event read");
      expect(await p.exec(p.scope, "getMessage", { id: message.id })).toEqual(before);
      expect((await p.claimedEmail(message.id)).subject).toBe("Hi Ada, your pro plan");
      expect(await p.exec(p.scope, "getMessage", { id: message.id })).toMatchObject({
        attemptCount: 1,
      });
    });

    it("uses each default for a missing value, and outputs nothing for one without", async () => {
      const t = await setUp();
      const p = await t.project();
      await p.upsert("bob", {});
      const email = await p.claimedEmail((await p.queue("bob")).id);
      expect(email.subject).toBe("Hi there, your  plan");
      expect(email.text).toBe(" <bob@example.test> bob ");
      expect(email.html).toBe('<p title=""> free</p>');
    });

    it("escapes values in the html only, and keeps a value's line breaks out of the subject", async () => {
      const t = await setUp();
      const p = await t.project();
      const name = '<img src=x onerror="alert(1)">\r\nBcc: victim@example.test';
      await p.upsert("eve", { first_name: name });
      const email = await p.claimedEmail((await p.queue("eve", { plan: "x".repeat(10_000) })).id);
      expect(email.subject).not.toMatch(/[\r\n]/);
      expect(email.subject).toMatch(
        /^Hi <img src=x onerror="alert\(1\)"> {2}Bcc: victim@example\.test, your x+$/,
      );
      expect(email.subject).toHaveLength(998);
      expect(email.text.startsWith(name)).toBe(true);
      const escaped = "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;\r\nBcc: victim@example.test";
      expect(email.html).toBe(`<p title="${escaped}">${escaped} ${"x".repeat(10_000)}</p>`);
    });

    // The reviewer's inputs: one template and one 10,000-character value that exhausted a Workers
    // isolate's 128 MB, in the claim or, in an https href and a link's text, right after it.
    it.each([
      ["a body", { body: "{{ customer.x }}".repeat(200) }],
      ["an href", { html: `<a href="/${"{{ customer.x }}".repeat(200)}">A</a>` }],
      [
        "an https href",
        { html: `<a href="https://e.test/?${"{{ customer.x }}".repeat(200)}">A</a>` },
      ],
      [
        "a link's text",
        { html: `<a href="https://e.test/">${"{{ customer.x }}".repeat(200)}</a>` },
      ],
    ])(
      "skips a message with %s too large as filled in, once, with its reason, before any attempt",
      async (_, part) => {
        const t = await setUp();
        const p = await t.project(part);
        await p.upsert("ada", { x: '"'.repeat(10_000) });
        const message = await p.queue("ada");
        const claim = { messageId: message.id, provider: "fake", reserveBudget: true };
        // No lease is asked for: a message that cannot be sent takes no unit of the budget.
        expect(await p.exec(p.scope, "claimSend", claim)).toEqual({
          status: "not_claimable",
          state: "skipped",
        });
        expect(await p.exec(p.scope, "getMessage", { id: message.id })).toMatchObject({
          state: "skipped",
          reason: "content_too_large",
          attemptCount: 0,
        });
        // Final: no deadline brings it back, and a redelivered job claims nothing.
        const jobs = async () => JSON.stringify(await t.h.deliveredJobs()).split(message.id).length;
        const before = await jobs();
        for (let k = 0; k < 3; k += 1) {
          t.h.clock.advance(30 * HOUR_MS);
          await t.h.fireWake(p.scope);
        }
        expect(await jobs()).toBe(before);
        expect(await p.exec(p.scope, "claimSend", claim)).toEqual({
          status: "not_claimable",
          state: "skipped",
        });
        // The same template is sent to a customer whose values are shorter.
        await p.upsert("bob", { x: "v".repeat(1_000) });
        expect((await p.claimedEmail((await p.queue("bob")).id)).to).toBe("bob@example.test");
      },
    );

    it("skips it for the reason an earlier check gives, when one does", async () => {
      const t = await setUp();
      type Project = Awaited<ReturnType<typeof t.project>>;
      const skippedAfter = async (change: (p: Project) => Promise<unknown>) => {
        const p = await t.project({ body: "{{ customer.x }}".repeat(200) });
        await p.upsert("ada", { x: "v".repeat(10_000) });
        const message = await p.queue("ada");
        await change(p);
        await p.exec(p.scope, "claimSend", { messageId: message.id, provider: "fake" });
        return p.exec(p.scope, "getMessage", { id: message.id });
      };
      const noDomains = { ...verifiedExampleTest, version: 2, verifiedDomains: [] };
      expect(
        await skippedAfter((p) => p.exec(p.scope, "replaceSenderReplica", noDomains)),
      ).toMatchObject({ state: "skipped", reason: "sender_not_verified" });
      expect(
        await skippedAfter((p) => p.exec(p.scope, "unsubscribeCustomer", { id: "ada" })),
      ).toMatchObject({ state: "skipped", reason: "unsubscribed" });
    });

    it("skips a message too large as filled in even while sending is paused, as any final skip", async () => {
      const t = await setUp();
      const p = await t.project({ body: "{{ customer.x }}".repeat(200) });
      await p.upsert("ada", { x: "v".repeat(10_000) });
      const message = await p.queue("ada");
      await p.exec(p.scope, "pauseSending", { by: { kind: "user", id: "usr_1" } } as never);
      await p.exec(p.scope, "claimSend", { messageId: message.id, provider: "fake" });
      expect(await p.exec(p.scope, "getMessage", { id: message.id })).toMatchObject({
        state: "skipped",
        reason: "content_too_large",
      });
    });

    it("has no html part when it is blank as filled in", async () => {
      const t = await setUp();
      const p = await t.project({ html: " {{ customer.x }}\n" });
      await p.upsert("ada", {});
      const email = await p.claimedEmail((await p.queue("ada")).id);
      expect(email).not.toHaveProperty("html");
      await p.upsert("bob", { x: "B" });
      expect((await p.claimedEmail((await p.queue("bob")).id)).html).toBe(" B\n");
    });

    it("gives event variables no value when the run's event is no longer in the store", async () => {
      const t = await setUp();
      const p = await t.project();
      await p.upsert("ann", { first_name: "Ann" });
      const message = await p.queue("ann", { plan: "pro" });
      await p.exec(p.scope, "contractSetRunEvent", { runId: message.runId, eventId: "evt_gone" });
      const email = await p.claimedEmail(message.id);
      expect(email.subject).toBe("Hi Ann, your  plan");
      expect(email.html).toBe('<p title="Ann">Ann free</p>');
    });

    it("never fills in another customer's event, or another project's customer or event", async () => {
      const t = await setUp();
      const a = await t.project();
      const b = await t.project();
      // The same customer ID in both projects, each with its own attributes and event.
      await a.upsert("sam", { first_name: "Sam A" });
      await b.upsert("sam", { first_name: "Sam B" });
      const inA = await a.queue("sam", { plan: "a-plan" });
      const inB = await b.queue("sam", { plan: "b-plan" });
      expect((await a.claimedEmail(inA.id)).subject).toBe("Hi Sam A, your a-plan plan");
      expect((await b.claimedEmail(inB.id)).subject).toBe("Hi Sam B, your b-plan plan");

      // A run pointed at another customer's event of the same project is filled in without it.
      await a.upsert("kim", { first_name: "Kim" });
      await a.upsert("lee", { first_name: "Lee" });
      const kims = await a.queue("kim", { plan: "kims-plan" });
      const lees = await a.queue("lee", { plan: "lees-plan" });
      await a.exec(a.scope, "contractSetRunEvent", { runId: lees.runId, eventId: kims.eventId });
      expect((await a.claimedEmail(lees.id)).subject).toBe("Hi Lee, your  plan");

      // And a run pointed at another project's event of a customer with the same ID finds
      // nothing there: only the project scope tells the two apart.
      const c = await t.project();
      await c.upsert("sam", { first_name: "Sam C" });
      const inC = await c.queue("sam");
      await c.exec(c.scope, "contractSetRunEvent", { runId: inC.runId, eventId: inB.eventId });
      expect((await c.claimedEmail(inC.id)).subject).toBe("Hi Sam C, your  plan");
    });
  });
}
