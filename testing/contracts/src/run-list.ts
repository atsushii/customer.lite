// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ListRunsSelection,
  Page,
  PagePosition,
  RunListStatus,
  RunRecord,
  WorkflowStep,
} from "@customer-lite/core";
import { encodeCursor } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";

// runs.list on every target (ADR 0061): one workflow's or one customer's runs,
// newest started first, a page at a time by cursor, each with where it is now.
// A filter outside the order's index is checked on the runs read, at most the
// scan limit a page. It reads only the project of its scope.

interface RunRow {
  id: string;
  workflowId: string;
  version: number;
  customerId: string;
  eventId: string;
  status: string;
  reason: string | null;
  currentStepId: string | null;
  waitingUntil: number | null;
  quarantinedAt: number | null;
  startedAt: number;
  updatedAt: number;
}

interface ListPage {
  items: RunRow[];
  nextCursor: string | null;
}

/** More pages than any list here has: a walk past it would not end. */
const MAX_PAGES = 20;
const MINUTE = 60_000;

/** Newest started first, ties by ID descending: the order every page of the list keeps. */
const newestFirst = (a: RunRow, b: RunRow) =>
  b.startedAt - a.startedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

const WORKFLOWS: Record<string, WorkflowStep[]> = {
  // Waits a minute, then mails and completes at the mail step.
  drip: [
    { id: "pause", type: "delay", seconds: 60 },
    { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hello" },
  ],
  // Exits at its first step unless the customer has a plan.
  gate: [
    { id: "check", type: "condition", attribute: "plan", operator: "exists" },
    { id: "hold", type: "delay", seconds: 60 },
  ],
  // Exits at its first step.
  bye: [{ id: "leave", type: "exit" }],
};

export function describeRunList(harness: () => ProjectExecutorHarness): void {
  describe("runs.list", () => {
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
      for (const [id, steps] of Object.entries(WORKFLOWS)) {
        await h.executor.execute(scope, "upsertWorkflow", {
          by: { kind: "project_key", id: "key_test" },
          id,
          name: id,
          definition: { trigger: { type: "event", event: "signup" }, steps },
        });
        // Send approval is off (ADR 0060), so every version goes live on its confirmed activation.
        await client.activate(id);
      }
      /** One signup of the customer: a run of each workflow, all started at the same time. */
      const signup = async (customerId: string, attributes: Record<string, string> = {}) => {
        await h.executor.execute(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
          attributes,
        });
        const result = await h.executor.execute(scope, "ingestEvent", {
          customerId,
          name: "signup",
        });
        if (result.status !== "accepted") throw new Error("The signup event was not accepted");
        h.clock.advance(1_000);
        return result.eventId;
      };
      const list = async (input: Record<string, unknown>, c = client): Promise<ListPage> => {
        const page = (await c.call("runs.list", input)) as {
          runs: RunRow[];
          nextCursor: string | null;
        };
        return { items: page.runs, nextCursor: page.nextCursor };
      };
      /** Every page of the list with `input`, walked by cursor. */
      const walk = async (input: Record<string, unknown>): Promise<RunRow[][]> => {
        const pages: RunRow[][] = [];
        let cursor: string | null = null;
        do {
          const page: ListPage = await list({ ...input, ...(cursor ? { cursor } : {}) });
          pages.push(page.items);
          cursor = page.nextCursor;
          if (pages.length > MAX_PAGES) throw new Error("the list does not end");
        } while (cursor !== null);
        return pages;
      };

      // ann and bob have a plan, so they wait in gate; cat has none, so gate exits at its check.
      const annEventId = await signup("ann", { plan: "pro" });
      await signup("bob", { plan: "pro" });
      await signup("cat");
      return { h, scope, client, list, walk, annEventId };
    };

    const who = (rows: RunRow[]) => rows.map((r) => `${r.customerId} ${r.workflowId}`);

    it("lists one workflow's runs newest started first, a page at a time, each with where it is now", async () => {
      const t = await setUp();
      const pages = await t.walk({ workflowId: "drip", limit: 2 });
      expect(pages.map((p) => p.length)).toEqual([2, 1]);
      const rows = pages.flat();
      expect(who(rows)).toEqual(["cat drip", "bob drip", "ann drip"]);
      const ann = rows.at(-1)!;
      expect(ann).toEqual({
        id: expect.any(String),
        workflowId: "drip",
        version: 1,
        customerId: "ann",
        eventId: t.annEventId,
        status: "waiting",
        reason: null,
        currentStepId: "pause",
        waitingUntil: ann.startedAt + MINUTE,
        quarantinedAt: null,
        startedAt: expect.any(Number),
        updatedAt: ann.startedAt,
      });
    });

    it("lists one customer's runs of every workflow, ties by run ID descending, or of one workflow", async () => {
      const t = await setUp();
      const rows = (await t.list({ customerId: "cat" })).items;
      // A signup starts the three runs at the same time, so the run ID orders them.
      expect(rows.map((r) => r.workflowId).sort()).toEqual(["bye", "drip", "gate"]);
      expect(rows).toEqual([...rows].sort(newestFirst));
      expect(new Set(rows.map((r) => r.startedAt)).size).toBe(1);
      expect(who((await t.list({ customerId: "cat", workflowId: "gate" })).items)).toEqual([
        "cat gate",
      ]);
    });

    it("lists nothing for an unknown workflow or customer", async () => {
      const t = await setUp();
      for (const input of [
        { workflowId: "nothing" },
        { customerId: "nobody" },
        { customerId: "ann", workflowId: "nothing" },
        { workflowId: "nothing", status: "waiting" },
      ]) {
        expect(await t.list(input), JSON.stringify(input)).toEqual({ items: [], nextCursor: null });
      }
    });

    it("filters by status, and lists the waiting runs of a workflow apart from its finished ones", async () => {
      const t = await setUp();
      const listed = async (input: Record<string, unknown>) => who((await t.list(input)).items);
      expect(await listed({ workflowId: "gate", status: "waiting" })).toEqual([
        "bob gate",
        "ann gate",
      ]);
      expect(await listed({ workflowId: "gate", status: "exited" })).toEqual(["cat gate"]);
      expect(await listed({ workflowId: "gate", status: "completed" })).toEqual([]);
      expect(await listed({ customerId: "cat", status: "exited" })).toEqual(
        expect.arrayContaining(["cat gate", "cat bye"]),
      );
      expect(await listed({ customerId: "cat", status: "waiting" })).toEqual(["cat drip"]);
    });

    it("lists the step a finished run ended at, also one that ended at its first step", async () => {
      const t = await setUp();
      t.h.clock.advance(2 * MINUTE);
      await t.h.fireWake(t.scope);
      const ended = (await t.list({ customerId: "cat" })).items;
      const byWorkflow = Object.fromEntries(ended.map((r) => [r.workflowId, r]));
      expect(byWorkflow.drip).toMatchObject({
        status: "completed",
        reason: null,
        currentStepId: "mail",
        waitingUntil: null,
      });
      expect(byWorkflow.gate).toMatchObject({
        status: "exited",
        reason: "condition_not_met",
        currentStepId: "check",
      });
      expect(byWorkflow.bye).toMatchObject({
        status: "exited",
        reason: "exit_step",
        currentStepId: "leave",
      });
      // The finished run's updatedAt is when it ended.
      expect(byWorkflow.drip!.updatedAt).toBeGreaterThan(byWorkflow.drip!.startedAt);
    });

    it("lists the step a run ended at when its workflow stopped or its step was gone at its wake", async () => {
      const t = await setUp();
      // ann waits at gate's hold and at drip's pause.
      const [gate] = (await t.list({ customerId: "ann", workflowId: "gate" })).items;
      const [drip] = (await t.list({ customerId: "ann", workflowId: "drip" })).items;
      await t.h.executor.execute(t.scope, "contractStopWorkflow", { workflowId: "gate" });
      await t.h.executor.execute(t.scope, "contractMoveRunToStep", {
        runId: drip!.id,
        stepId: "gone",
      });
      t.h.clock.advance(2 * MINUTE);
      await t.h.fireWake(t.scope);
      const ended = Object.fromEntries(
        (await t.list({ customerId: "ann" })).items.map((r) => [r.id, r]),
      );
      expect(ended[gate!.id]).toMatchObject({
        status: "exited",
        reason: "workflow_stopped",
        currentStepId: "hold",
        waitingUntil: null,
      });
      expect(ended[drip!.id]).toMatchObject({
        status: "failed",
        reason: "step_missing",
        currentStepId: "gone",
        waitingUntil: null,
      });
    });

    it("pages a filter outside the order a run at a time when the page fills before the scan limit", async () => {
      const t = await setUp();
      // cat's three runs started together; gate's and bye's exited, drip's waits.
      const pages = await t.walk({ customerId: "cat", status: "exited", limit: 1 });
      expect(pages.map((p) => p.length)).toEqual([1, 1]);
      expect(
        pages
          .flat()
          .map((r) => r.workflowId)
          .sort(),
      ).toEqual(["bye", "gate"]);
    });

    it("keeps a cursor's place while runs start, also among runs started at the same time", async () => {
      const t = await setUp();
      const first = await t.list({ customerId: "cat", limit: 1 });
      await t.client.call("events.track", { customerId: "cat", name: "signup" });
      // The premise: the event started newer runs than the page read (gate's and bye's runs had
      // ended, so cat entered them again; drip's still waits, so cat did not).
      const all = (await t.list({ customerId: "cat" })).items;
      expect(all.length).toBeGreaterThan(3);
      expect(all[0]!.startedAt).toBeGreaterThan(first.items[0]!.startedAt);
      const rest = await t.walk({ customerId: "cat", limit: 1, cursor: first.nextCursor });
      const rows = [...first.items, ...rest.flat()];
      expect(rows).toHaveLength(3);
      expect(rows).toEqual([...rows].sort(newestFirst));
      expect(new Set(rows.map((r) => r.id)).size).toBe(3);
    });

    /** Every page of the command's list with `input`, from the newest, walked by position. */
    const walkRuns = async (
      t: Awaited<ReturnType<typeof setUp>>,
      input: ListRunsSelection & { status?: RunListStatus; limit: number; scanLimit: number },
    ) => {
      const pages: Page<RunRecord>[] = [];
      let after: PagePosition | null = null;
      do {
        const page: Page<RunRecord> = await t.h.executor.execute(t.scope, "listRuns", {
          ...input,
          after,
        });
        pages.push(page);
        after = page.next;
        if (pages.length > MAX_PAGES) throw new Error("the list does not end");
      } while (after !== null);
      return pages;
    };

    it("reads at most the scan limit of runs a page for a filter outside the order, and still finds every match", async () => {
      const t = await setUp();
      // Gate's runs, newest first: cat's exited, then bob's and ann's waiting.
      const exited = await walkRuns(t, {
        workflowId: "gate",
        status: "exited",
        limit: 10,
        scanLimit: 1,
      });
      expect(exited.map((p) => p.items.length)).toEqual([1, 0, 0]);
      // A page filtered outside its order can be short, or empty, and still have a next page.
      expect(exited[1]!.next).not.toBeNull();
      const drip = await walkRuns(t, {
        customerId: "bob",
        workflowId: "drip",
        limit: 10,
        scanLimit: 1,
      });
      expect(drip.flatMap((p) => p.items).map((r) => r.workflowId)).toEqual(["drip"]);
      expect(drip.some((p) => p.items.length === 0 && p.next !== null)).toBe(true);
      // The waiting runs of a workflow are its order's own rows: no page reads past them.
      const waiting = await walkRuns(t, {
        workflowId: "gate",
        status: "waiting",
        limit: 10,
        scanLimit: 1,
      });
      expect(waiting.map((p) => [p.items.length, p.next])).toEqual([[2, null]]);
    });

    it("lists a run whose wake failed as waiting until its retry", async () => {
      const t = await setUp();
      const [run] = (await t.list({ customerId: "ann", workflowId: "drip" })).items;
      await t.h.executor.execute(t.scope, "deferDueItem", { item: { kind: "run", id: run!.id } });
      const [retrying] = (await t.list({ customerId: "ann", workflowId: "drip" })).items;
      expect(retrying).toMatchObject({
        status: "waiting",
        waitingUntil: t.h.clock.now() + MINUTE,
        quarantinedAt: null,
      });
      expect(retrying!.waitingUntil).not.toBe(run!.waitingUntil);
    });

    it("lists a quarantined run as waiting, with quarantinedAt set and no waitingUntil", async () => {
      const t = await setUp();
      const [run] = (await t.list({ customerId: "ann", workflowId: "drip" })).items;
      for (let failure = 0; failure < 5; failure += 1) {
        await t.h.executor.execute(t.scope, "deferDueItem", { item: { kind: "run", id: run!.id } });
      }
      const [quarantined] = (await t.list({ workflowId: "drip", customerId: "ann" })).items;
      expect(quarantined).toMatchObject({
        id: run!.id,
        status: "waiting",
        currentStepId: "pause",
        waitingUntil: null,
        quarantinedAt: t.h.clock.now(),
      });
      expect(who((await t.list({ workflowId: "drip", status: "waiting" })).items)).toContain(
        "ann drip",
      );
    });

    it("lists nothing of another project, also with a cursor of that project or its customer's ID", async () => {
      const t = await setUp();
      const foreign = (await t.list({ workflowId: "drip", limit: 1 })).nextCursor;
      const other = approvalClient(t.h, t.h.newProject());
      for (const input of [
        { workflowId: "drip" },
        { workflowId: "gate", status: "waiting" },
        { workflowId: "gate", status: "exited" },
        { customerId: "ann" },
        { customerId: "ann", workflowId: "drip", status: "waiting" },
        { workflowId: "drip", cursor: foreign },
        {
          customerId: "ann",
          cursor: encodeCursor("runs", { at: Number.MAX_SAFE_INTEGER, id: "~" }),
        },
      ]) {
        expect(await t.list(input, other), JSON.stringify(input)).toEqual({
          items: [],
          nextCursor: null,
        });
      }
    });
  });
}
