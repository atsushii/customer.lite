// SPDX-License-Identifier: AGPL-3.0-only
import type {
  MessageListItem,
  NormalizedProviderEvent,
  Page,
  PagePosition,
} from "@customer-lite/core";
import { NO_MESSAGE_FACTS as NO_FACTS } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";
import { attempt } from "./operator-alerts";

// messages.list on every target (ADR 0047, ADR 0056): a project's messages, or
// one customer's, workflow's, or step's, newest created first, a page at a time
// by cursor; the other filters are checked on the messages read in order, at most
// the scan limit a page. It reads only the project of its scope.

interface MessageRow {
  id: string;
  customerId: string;
  workflowId: string | null;
  version: number | null;
  stepId: string;
  state: string;
  reason: string | null;
  facts: Record<string, number | null>;
  createdAt: number;
}

interface ListPage {
  items: MessageRow[];
  nextCursor: string | null;
}

/** More pages than any list here has: a walk past it would not end. */
const MAX_PAGES = 20;

/** Newest created first, ties by ID descending: the order every page of the list keeps. */
const newestFirst = (a: { createdAt: number; id: string }, b: { createdAt: number; id: string }) =>
  b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

const key = (m: MessageRow) => `${m.customerId} ${m.workflowId}/${m.version}/${m.stepId}`;

export function describeMessageList(harness: () => ProjectExecutorHarness): void {
  describe("messages.list", () => {
    const setUp = async () => {
      const h = harness();
      const scope = h.newProject();
      const client = approvalClient(h, scope);
      await h.executor.execute(scope, "replaceSenderReplica", {
        version: 1,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: ["example.test"],
        workspaceState: "open",
      });
      const live = async (id: string, subject: string, steps: string[]) => {
        await h.executor.execute(scope, "upsertWorkflow", {
          by: { kind: "project_key", id: "key_test" },
          id,
          name: id,
          definition: {
            trigger: { type: "event", event: "signup" },
            steps: steps.map((step) => ({
              id: step,
              type: "send_email" as const,
              from: "team@example.test",
              subject,
              body: "Hello",
            })),
          },
        });
        await client.activate(id);
      };
      const signup = async (customerId: string, email: string | null) => {
        await h.executor.execute(scope, "upsertCustomer", { id: customerId, email });
        await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
        h.clock.advance(1_000);
      };
      const list = async (input: Record<string, unknown> = {}, c = client): Promise<ListPage> => {
        const page = (await c.call("messages.list", input)) as {
          messages: MessageRow[];
          nextCursor: string | null;
        };
        return { items: page.messages, nextCursor: page.nextCursor };
      };
      /** Every page of the list with `input`, walked by cursor. */
      const walk = async (input: Record<string, unknown>): Promise<MessageRow[][]> => {
        const pages: MessageRow[][] = [];
        let cursor: string | null = null;
        do {
          const page: ListPage = await list({ ...input, ...(cursor ? { cursor } : {}) });
          pages.push(page.items);
          cursor = page.nextCursor;
          if (pages.length > MAX_PAGES) throw new Error("the list does not end");
        } while (cursor !== null);
        return pages;
      };

      // ann gets welcome v1; bob gets welcome v1 and both drip steps, created at the same time;
      // cat, without an address, is skipped by welcome v2 and both drip steps.
      await live("welcome", "Welcome", ["mail"]);
      await signup("ann", "ann@example.test");
      await live("drip", "Drip", ["first", "second"]);
      await signup("bob", "bob@example.test");
      await live("welcome", "Welcome again", ["mail"]);
      await signup("cat", null);
      return { h, scope, client, list, walk };
    };

    const keys = (rows: MessageRow[]) => rows.map(key).sort();

    it("lists the project's messages newest created first, a page at a time, ties by ID descending", async () => {
      const t = await setUp();
      const pages = await t.walk({ limit: 3 });
      expect(pages.map((p) => p.length)).toEqual([3, 3, 1]);
      const rows = pages.flat();
      expect(rows).toEqual([...rows].sort(newestFirst));
      expect(rows.map((m) => m.customerId)).toEqual([
        "cat",
        "cat",
        "cat",
        "bob",
        "bob",
        "bob",
        "ann",
      ]);
      expect(rows.at(-1)).toEqual(
        expect.objectContaining({
          customerId: "ann",
          workflowId: "welcome",
          version: 1,
          stepId: "mail",
          state: "queued",
          reason: null,
          facts: NO_FACTS,
        }),
      );
      expect(keys(rows.slice(0, 3))).toEqual([
        "cat drip/1/first",
        "cat drip/1/second",
        "cat welcome/2/mail",
      ]);
      expect(rows.slice(0, 3).map((m) => [m.state, m.reason])).toEqual(
        Array(3).fill(["skipped", "no_address"]),
      );
      expect((await t.list()).nextCursor).toBeNull();
    });

    it("filters by customer, workflow, version, step, state, and reason", async () => {
      const t = await setUp();
      const listed = async (input: Record<string, unknown>) => keys((await t.list(input)).items);
      expect(await listed({ customerId: "bob" })).toEqual([
        "bob drip/1/first",
        "bob drip/1/second",
        "bob welcome/1/mail",
      ]);
      expect(await listed({ workflowId: "drip" })).toEqual([
        "bob drip/1/first",
        "bob drip/1/second",
        "cat drip/1/first",
        "cat drip/1/second",
      ]);
      expect(await listed({ workflowId: "drip", stepId: "second" })).toEqual([
        "bob drip/1/second",
        "cat drip/1/second",
      ]);
      expect(await listed({ workflowId: "welcome", version: 1 })).toEqual([
        "ann welcome/1/mail",
        "bob welcome/1/mail",
      ]);
      expect(await listed({ customerId: "bob", workflowId: "welcome" })).toEqual([
        "bob welcome/1/mail",
      ]);
      expect(await listed({ customerId: "cat", workflowId: "drip", stepId: "first" })).toEqual([
        "cat drip/1/first",
      ]);
      expect(await listed({ state: "queued", workflowId: "welcome" })).toEqual([
        "ann welcome/1/mail",
        "bob welcome/1/mail",
      ]);
      expect(await listed({ state: "skipped", reason: "no_address" })).toHaveLength(3);
      expect(await listed({ reason: "unsubscribed" })).toEqual([]);
      expect(await listed({ customerId: "nobody" })).toEqual([]);
      expect(await listed({ workflowId: "nothing" })).toEqual([]);
    });

    it("filters by a bounce, a complaint, or an unsubscribe of the message itself, and shows its facts", async () => {
      const t = await setUp();
      const [ann] = (await t.list({ customerId: "ann" })).items;
      const claimed = await attempt(t.h, t.scope, ann!.id, {
        status: "accepted",
        providerMessageId: "pm_list_ann",
      });
      const acceptedAt = t.h.clock.now();
      t.h.clock.advance(1_000);
      const bounce: NormalizedProviderEvent = {
        providerEventId: "list_ev_bounce",
        type: "hard_bounce",
        providerMessageId: "pm_list_ann",
        occurredAt: 0,
        tags: claimed.tags,
      };
      await t.h.executor.execute(t.scope, "applyProviderEvents", { events: [bounce] });
      const bouncedAt = t.h.clock.now();

      const bounced = (await t.list({ engagement: "bounced" })).items;
      expect(bounced).toEqual([
        expect.objectContaining({
          id: ann!.id,
          facts: { ...NO_FACTS, acceptedAt, bouncedAt },
        }),
      ]);
      expect((await t.list({ engagement: "complained" })).items).toEqual([]);
      expect((await t.list({ engagement: "unsubscribed" })).items).toEqual([]);
      expect(await t.client.call("messages.get", { id: ann!.id })).toEqual(
        expect.objectContaining({
          workflowId: "welcome",
          version: 1,
          facts: { ...NO_FACTS, acceptedAt, bouncedAt },
        }),
      );
    });

    // ADR 0077: the provider's message ID and code, and a stored reason that names the
    // installation's sending, stay with the operator; users read a provider-neutral message.
    it("shows a message the installation's sending refused without the provider's ID or code", async () => {
      const t = await setUp();
      const [ann] = (await t.list({ customerId: "ann" })).items;
      await attempt(t.h, t.scope, ann!.id, {
        status: "unavailable",
        providerReason: "provider_auth",
      });

      // A retryable rejection is stored apart, and is shown, and filtered, as the same reason.
      const [bob] = (await t.list({ customerId: "bob" })).items;
      await attempt(t.h, t.scope, bob!.id, {
        status: "rejected",
        retryable: true,
        providerReason: "throttled",
      });

      const listed = (await t.list({ reason: "unavailable" })).items;
      expect(listed.map((m) => m.id).sort()).toEqual([ann!.id, bob!.id].sort());
      expect(listed).toContainEqual(
        expect.objectContaining({ id: ann!.id, state: "queued", reason: "unavailable" }),
      );
      const got = (await t.client.call("messages.get", { id: ann!.id })) as {
        runLog: { outcome: string }[];
      };
      expect(got).toMatchObject({ state: "queued", reason: "unavailable" });
      expect(got.runLog.map((e) => e.outcome)).toContain("queued:unavailable");
      for (const view of [listed[0], got]) {
        expect(view).not.toHaveProperty("providerMessageId");
        expect(view).not.toHaveProperty("providerReason");
        expect(JSON.stringify(view)).not.toMatch(/provider/);
      }
    });

    it("links only confirmed sends to the delivered report numerator after out-of-order notifications", async () => {
      const t = await setUp();
      const [ann] = (await t.list({ customerId: "ann" })).items;
      const claimed = await attempt(t.h, t.scope, ann!.id, {
        status: "accepted",
        providerMessageId: "pm_report",
      });
      for (const type of ["delivered", "send"] as const) {
        await t.h.executor.execute(t.scope, "applyProviderEvents", {
          events: [
            {
              type,
              providerEventId: `report_${type}`,
              providerMessageId: "pm_report",
              occurredAt: 0,
              tags: claimed.tags,
            },
          ],
        });
        for (const engagement of ["sent", "sent_delivered"]) {
          expect((await t.list({ engagement })).items.map((m) => m.id)).toEqual(
            type === "send" ? [ann!.id] : [],
          );
        }
      }
    });

    it("keeps a cursor's place while messages are created, also among messages of the same time", async () => {
      const t = await setUp();
      const first = await t.list({ customerId: "bob", limit: 1 });
      await t.client.call("events.track", { customerId: "bob", name: "signup" });
      // The premise: the event created bob's messages anew, newer than the page read.
      const created = (await t.list({ customerId: "bob" })).items.slice(0, 3);
      expect(created.every((m) => m.createdAt > first.items[0]!.createdAt)).toBe(true);
      const rest = await t.walk({ customerId: "bob", limit: 1, cursor: first.nextCursor });
      const rows = [...first.items, ...rest.flat()];
      expect(rows).toHaveLength(3);
      expect(rows).toEqual([...rows].sort(newestFirst));
      expect(new Set(rows.map((m) => m.id)).size).toBe(3);
    });

    /** Every page of the command's list of queued messages, from `after`, walked by position. */
    const walkQueued = async (
      t: Awaited<ReturnType<typeof setUp>>,
      input: { limit: number; scanLimit: number; after?: PagePosition | null },
    ) => {
      const pages: Page<MessageListItem>[] = [];
      let after = input.after ?? null;
      do {
        const page: Page<MessageListItem> = await t.h.executor.execute(t.scope, "listMessages", {
          state: "queued",
          ...input,
          after,
        });
        pages.push(page);
        after = page.next;
        if (pages.length > MAX_PAGES) throw new Error("the list does not end");
      } while (after !== null);
      return pages;
    };

    it("reads at most the scan limit of messages a page for a filter outside the index, and still finds every match", async () => {
      const t = await setUp();
      const queued = (await t.list({ state: "queued" })).items;
      expect(queued.map((m) => m.customerId)).toEqual(["bob", "bob", "bob", "ann"]);
      // Newest first: cat's three skipped messages, then bob's three, then ann's, all queued.
      const pages = await walkQueued(t, { limit: 10, scanLimit: 2 });
      expect(pages.map((p) => p.items.length)).toEqual([0, 1, 2, 1]);
      expect(pages.flatMap((p) => p.items).map((m) => m.id)).toEqual(queued.map((m) => m.id));
      // A page holds no message's body: the list never needs one.
      expect(pages[1]!.items[0]).not.toHaveProperty("body");
    });

    it("continues after the last message of a full page, also when the page's read stopped at the scan limit", async () => {
      const t = await setUp();
      const queued = (await t.list({ state: "queued" })).items.map((m) => m.id);
      for (const scanLimit of [2, 3, 4, 5]) {
        const pages = await walkQueued(t, { limit: 1, scanLimit });
        expect(
          pages.flatMap((p) => p.items).map((m) => m.id),
          `scanLimit ${scanLimit}`,
        ).toEqual(queued);
      }
    });

    it("ends the list on the page that reads exactly the scan limit's last rows", async () => {
      const t = await setUp();
      // Seven messages in all: a scan limit of seven reads them in one page, with no next page.
      const all = await walkQueued(t, { limit: 10, scanLimit: 7 });
      expect(all.map((p) => [p.items.length, p.next])).toEqual([[4, null]]);
      // After cat's three messages, four are left: a scan limit of four reads them all.
      const third = (await t.list({ limit: 3 })).items[2]!;
      expect(third.customerId).toBe("cat");
      const rest = await walkQueued(t, {
        limit: 10,
        scanLimit: 4,
        after: { at: third.createdAt, id: third.id },
      });
      expect(rest.map((p) => [p.items.length, p.next])).toEqual([[4, null]]);
    });

    it("filters by the cohort time of metrics.get, the first send attempt or the creation, from included and to excluded", async () => {
      const t = await setUp();
      // Every message is created by now; bob's three at the same time.
      const bob = (await t.list({ customerId: "bob" })).items;
      const bobCreated = bob[0]!.createdAt;
      const [ann] = (await t.list({ customerId: "ann" })).items;
      const welcome = bob.find((m) => m.workflowId === "welcome")!;
      t.h.clock.advance(5_000);
      const annClaimed = t.h.clock.now();
      await attempt(t.h, t.scope, ann!.id, {
        status: "accepted",
        providerMessageId: "pm_cohort_ann",
      });
      t.h.clock.advance(1_000);
      await attempt(t.h, t.scope, welcome.id, {
        status: "accepted",
        providerMessageId: "pm_cohort_bob",
      });
      const ids = async (input: Record<string, unknown>) =>
        (await t.list(input)).items.map((m) => m.id).sort();

      // ann's message, created long before, is in the period of its first attempt.
      expect(await ids({ from: annClaimed, to: annClaimed + 1 })).toEqual([ann!.id]);
      expect(ann!.createdAt).toBeLessThan(annClaimed);
      // At bob's creation only his two drip messages, never attempted: his welcome left for its attempt.
      expect(await ids({ from: bobCreated, to: bobCreated + 1 })).toEqual(
        bob
          .filter((m) => m !== welcome)
          .map((m) => m.id)
          .sort(),
      );
      // to is excluded, and the period combines with the other filters.
      expect(await ids({ from: annClaimed - 1, to: annClaimed })).toEqual([]);
      expect(await ids({ from: 0, to: annClaimed + 10_000, customerId: "bob" })).toEqual(
        bob.map((m) => m.id).sort(),
      );
      expect(
        await ids({ from: 0, to: annClaimed + 10_000, workflowId: "welcome", version: 1 }),
      ).toEqual([ann!.id, welcome.id].sort());
    });

    it("lists nothing of another project, also with a cursor of that project or its customer's ID", async () => {
      const t = await setUp();
      const foreign = (await t.list({ limit: 1 })).nextCursor;
      const other = approvalClient(t.h, t.h.newProject());
      for (const input of [
        {},
        { customerId: "ann" },
        { workflowId: "welcome" },
        { customerId: "ann", workflowId: "welcome", state: "queued" },
        { from: 0, to: 10_000_000_000_000 },
        { cursor: foreign },
      ]) {
        expect(await t.list(input, other)).toEqual({ items: [], nextCursor: null });
      }
    });
  });
}
