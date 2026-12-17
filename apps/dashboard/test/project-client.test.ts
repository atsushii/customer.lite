// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type {
  Message,
  MessagesQuery,
  Page,
  Run,
  RunsQuery,
  SavedWorkflow,
} from "../src/project/project-client";
import { ADA, BEN, COMPLETED_RUN, DELIVERED } from "./customer-fixtures";
import {
  baseOf,
  saveButtonLabel,
  saveOutcome,
  type Base,
} from "../src/pages/workflows/workflow-save";
import { definition, PROJECT, T0, TRIAL, WELCOME } from "./workflow-fixtures";

// The fake answers as the API does, and the page tests rely on it: these pin the rules they
// rely on (the save precondition of workflows.upsert, and the tokens of workflows.activate).

function fake() {
  return createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME, TRIAL], prj_other: [WELCOME] },
    now: () => T0,
  });
}

async function refusal(promise: Promise<unknown>): Promise<ProjectError> {
  return promise.then(
    () => {
      throw new Error("not refused");
    },
    (error: ProjectError) => error,
  );
}

describe("The fake's saves", () => {
  const save = (expectedLatestVersion: number, name = "Welcome series", subject = "Welcome v3") =>
    ({
      id: "wf_welcome",
      name,
      definition: definition("signup.completed", subject),
      expectedLatestVersion,
    }) as const;

  it("refuses a save based on an older version, with the latest version", async () => {
    const error = await refusal(fake().saveWorkflow(PROJECT.id, save(2, "x", "new")));
    expect(error.body.error).toMatchObject({ code: "conflict", latestVersion: 3 });
  });

  it("refuses a stale rename too", async () => {
    const error = await refusal(fake().saveWorkflow(PROJECT.id, save(2, "Renamed")));
    expect(error.body.error).toMatchObject({ code: "conflict", latestVersion: 3 });
  });

  it("never refuses a save that writes nothing", async () => {
    const saved = await fake().saveWorkflow(PROJECT.id, save(1));
    expect(saved.latestVersion).toBe(3);
  });

  it("refuses to create a workflow whose ID is taken", async () => {
    const error = await refusal(fake().saveWorkflow(PROJECT.id, save(0, "New", "new")));
    expect(error.body.error).toMatchObject({ code: "conflict", latestVersion: 3 });
  });
});

describe("The fake's confirmation tokens", () => {
  async function token(client = fake(), projectId = PROJECT.id) {
    const answer = await client.activateWorkflow(projectId, "wf_welcome");
    return answer.confirmation!.token;
  }

  it("answers a used token with its first result, and does nothing again", async () => {
    const client = fake();
    const used = await token(client);
    const first = await client.activateWorkflow(PROJECT.id, "wf_welcome", used);
    expect(await client.activateWorkflow(PROJECT.id, "wf_welcome", used)).toEqual(first);
  });

  it("refuses a token of another version, with a fresh preview", async () => {
    const client = fake();
    const old = await token(client);
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: "Welcome series",
      definition: definition("signup.completed", "v4"),
      expectedLatestVersion: 3,
    });
    const error = await refusal(client.activateWorkflow(PROJECT.id, "wf_welcome", old));
    expect(error.body.error.code).toBe("confirmation_invalid");
    expect(error.body.error.preview?.workflow?.version).toBe(4);
    expect(error.body.error.confirmation?.token).not.toBe(old);
  });

  it("refuses a token of another project", async () => {
    const client = fake();
    const other = await token(client, "prj_other");
    const error = await refusal(client.activateWorkflow(PROJECT.id, "wf_welcome", other));
    expect(error.body.error.code).toBe("confirmation_invalid");
  });
});

describe("What a save did", () => {
  const base: Base = {
    name: "Welcome series",
    definition: definition("signup.completed", "Welcome v3"),
    latestVersion: 3,
    liveVersion: 2,
    pendingVersion: 3,
  };
  /** WELCOME as a save that wrote nothing answers it, changed by `changes`. */
  async function answer(changes: Partial<SavedWorkflow>): Promise<SavedWorkflow> {
    const saved = await fake().saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: base.name,
      definition: definition("signup.completed", "Welcome v3"),
      expectedLatestVersion: 3,
    });
    return { ...saved, ...changes };
  }

  it("starts from the workflow as loaded", async () => {
    expect(baseOf(await answer({}), 3)).toEqual(base);
  });

  it("is a new version when the latest version moved", async () => {
    expect(saveOutcome(base, await answer({ latestVersion: 4, name: "x" }), "x")).toEqual({
      kind: "saved",
      version: 4,
      live: 2,
      replacedPending: 3,
    });
  });

  it("is a rename when only the name changed, whatever steps were sent", async () => {
    expect(saveOutcome(base, await answer({ name: "Welcome flow" }), "Welcome flow")).toEqual({
      kind: "renamed",
      version: 3,
    });
  });

  it("is nothing when the server found it all the same", async () => {
    expect(saveOutcome(base, await answer({}), base.name)).toEqual({ kind: "same", version: 3 });
  });

  it("does not credit the person with a rename someone else made", async () => {
    expect(saveOutcome(base, await answer({ name: "By the assistant" }), base.name)).toEqual({
      kind: "same",
      version: 3,
    });
  });

  it("labels the save button with what saving does", () => {
    const draft = { id: "wf_welcome", name: base.name, definition: base.definition };
    const label = (changes: object, state = { saving: false, creating: false }) =>
      saveButtonLabel(base, { ...draft, ...changes }, state);
    expect(label({})).toBe("No changes to save");
    expect(label({ name: "x" })).toBe("Save name (no new version)");
    expect(label({ definition: definition("e", "s") })).toBe("Save as v4");
    expect(label({}, { saving: true, creating: false })).toBe("Saving…");
    expect(label({}, { saving: false, creating: true })).toBe("Create workflow as v1");
  });
});

describe("The fake's workflows.setTracking", () => {
  it("changes the workflow's tracking and its updatedAt, and makes no version", async () => {
    const client = createFakeProjectClient({
      workflows: { [PROJECT.id]: [WELCOME] },
      now: () => WELCOME.versions.at(-1)!.createdAt + 1000,
    });
    const before = await client.getWorkflow(PROJECT.id, WELCOME.id);
    expect(
      await client.setWorkflowTracking(PROJECT.id, WELCOME.id, { opens: false, clicks: false }),
    ).toEqual({ opens: false, clicks: false });
    const after = await client.getWorkflow(PROJECT.id, WELCOME.id);
    expect(after.tracking).toEqual({ opens: false, clicks: false });
    expect(after.updatedAt).toBe(before.updatedAt + 1000);
    expect(after.latestVersion).toBe(before.latestVersion);
    // Setting what it has changes nothing, as the API.
    await client.setWorkflowTracking(PROJECT.id, WELCOME.id, { opens: false, clicks: false });
    expect((await client.getWorkflow(PROJECT.id, WELCOME.id)).updatedAt).toBe(after.updatedAt);
    await expect(
      client.setWorkflowTracking(PROJECT.id, "wf_none", { opens: false, clicks: false }),
    ).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("The fake's list of messages", () => {
  const at = (n: number) => T0 + n * 60_000;
  /** Five messages, msg_5 the newest: two of them bounced, one of no workflow. */
  const rows: Message[] = [1, 2, 3, 4, 5].map((n) => ({
    ...DELIVERED,
    id: `msg_${n}`,
    customerId: n % 2 === 0 ? BEN.id : ADA.id,
    workflowId: n === 3 ? null : "wf_welcome",
    version: n === 3 ? null : 3,
    facts: { ...DELIVERED.facts, acceptedAt: null, bouncedAt: n === 1 || n === 4 ? at(n) : null },
    createdAt: at(n),
    updatedAt: at(n),
  }));
  const listed = (scanLimit?: number) =>
    createFakeProjectClient({
      messages: { [PROJECT.id]: rows },
      ...(scanLimit === undefined ? {} : { messageScanLimit: scanLimit }),
    });
  const ids = (page: Page<Message>) => page.items.map((message) => message.id);

  it("places a message in the period of its first attempt when acceptance arrives later", async () => {
    const client = createFakeProjectClient({
      messages: {
        [PROJECT.id]: [
          {
            ...DELIVERED,
            createdAt: at(1),
            firstAttemptedAt: at(3),
            facts: { ...DELIVERED.facts, acceptedAt: at(5) },
          },
        ],
      },
    });
    expect(
      ids(
        await client.listMessages(PROJECT.id, {
          engagement: "sent_delivered",
          from: at(3),
          to: at(4),
        }),
      ),
    ).toEqual([DELIVERED.id]);
    expect(
      ids(
        await client.listMessages(PROJECT.id, {
          engagement: "sent_delivered",
          from: at(5),
          to: at(6),
        }),
      ),
    ).toEqual([]);
  });
  it("lists the newest first, a page of `limit` at a time", async () => {
    const client = listed();
    const first = await client.listMessages(PROJECT.id, { limit: 2 });
    expect(ids(first)).toEqual(["msg_5", "msg_4"]);
    const next = await client.listMessages(PROJECT.id, { limit: 2, cursor: first.nextCursor! });
    expect(ids(next)).toEqual(["msg_3", "msg_2"]);
  });

  it("filters by customer, workflow, version, engagement and cohort period", async () => {
    const client = listed();
    expect(ids(await client.listMessages(PROJECT.id, { customerId: BEN.id }))).toEqual([
      "msg_4",
      "msg_2",
    ]);
    expect(
      ids(await client.listMessages(PROJECT.id, { workflowId: "wf_welcome", version: 3 })),
    ).toEqual(["msg_5", "msg_4", "msg_2", "msg_1"]);
    expect(ids(await client.listMessages(PROJECT.id, { engagement: "bounced" }))).toEqual([
      "msg_4",
      "msg_1",
    ]);
    expect(ids(await client.listMessages(PROJECT.id, { from: at(2), to: at(4) }))).toEqual([
      "msg_3",
      "msg_2",
    ]);
  });

  it("reads at most its scan limit a page, so a page can be empty and still have a cursor", async () => {
    const client = listed(2);
    const first = await client.listMessages(PROJECT.id, { engagement: "bounced" });
    expect(first).toEqual({
      items: [expect.objectContaining({ id: "msg_4" })],
      nextCursor: expect.any(String),
    });
    const second = await client.listMessages(PROJECT.id, {
      engagement: "bounced",
      cursor: first.nextCursor!,
    });
    expect(second.items).toEqual([]);
    expect(second.nextCursor).not.toBeNull();
    const last = await client.listMessages(PROJECT.id, {
      engagement: "bounced",
      cursor: second.nextCursor!,
    });
    expect(last).toEqual({ items: [expect.objectContaining({ id: "msg_1" })], nextCursor: null });
  });

  it("refuses the filters the API refuses, with their issues", async () => {
    const client = listed();
    for (const query of [
      { from: at(1) },
      { from: at(2), to: at(1) },
      { version: 3 },
      { stepId: "send" },
      { state: "lost" },
      { engagement: "converted" },
      { from: Number.NaN, to: at(1) },
      { limit: 101 },
    ]) {
      const error = await refusal(client.listMessages(PROJECT.id, query as MessagesQuery));
      expect(error.code).toBe("validation_error");
      expect(error.body.error.issues).not.toEqual([]);
    }
  });
});

describe("The fake's list of runs", () => {
  const at = (n: number) => T0 + n * 60_000;
  /** Five runs, run_5 the newest started: Ada's are odd, and run_2 and run_5 are waiting. */
  const rows: Run[] = [1, 2, 3, 4, 5].map((n) => ({
    ...COMPLETED_RUN,
    id: `run_${n}`,
    customerId: n % 2 === 0 ? BEN.id : ADA.id,
    workflowId: n === 3 ? "trial" : "welcome",
    status: n === 2 || n === 5 ? "waiting" : "completed",
    startedAt: at(n),
    updatedAt: at(n),
  }));
  const listed = (scanLimit?: number) =>
    createFakeProjectClient({
      runs: { [PROJECT.id]: rows },
      ...(scanLimit === undefined ? {} : { runScanLimit: scanLimit }),
    });
  const ids = (page: Page<Run>) => page.items.map((run) => run.id);

  it("lists a customer's or a workflow's runs, the newest started first, a page of `limit` at a time", async () => {
    const client = listed();
    expect(ids(await client.listRuns(PROJECT.id, { customerId: ADA.id }))).toEqual([
      "run_5",
      "run_3",
      "run_1",
    ]);
    const first = await client.listRuns(PROJECT.id, { workflowId: "welcome", limit: 2 });
    expect(ids(first)).toEqual(["run_5", "run_4"]);
    const next = await client.listRuns(PROJECT.id, {
      workflowId: "welcome",
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(next).toEqual({
      items: [expect.objectContaining({ id: "run_2" }), expect.objectContaining({ id: "run_1" })],
      nextCursor: null,
    });
  });

  it("filters by status, and by both a workflow and a customer", async () => {
    const client = listed();
    expect(
      ids(await client.listRuns(PROJECT.id, { workflowId: "welcome", status: "waiting" })),
    ).toEqual(["run_5", "run_2"]);
    expect(
      ids(await client.listRuns(PROJECT.id, { workflowId: "trial", customerId: ADA.id })),
    ).toEqual(["run_3"]);
  });

  it("reads at most its scan limit a page outside its order, so a page can be empty and still have a cursor", async () => {
    const client = listed(2);
    const first = await client.listRuns(PROJECT.id, { workflowId: "welcome", status: "completed" });
    expect(first).toEqual({
      items: [expect.objectContaining({ id: "run_4" })],
      nextCursor: expect.any(String),
    });
    const second = await client.listRuns(PROJECT.id, {
      workflowId: "welcome",
      status: "completed",
      cursor: first.nextCursor!,
    });
    expect(second).toEqual({
      items: [expect.objectContaining({ id: "run_1" })],
      nextCursor: null,
    });
    // The waiting runs of a workflow are their own order (ADR 0061): no page is short.
    expect(
      ids(await client.listRuns(PROJECT.id, { workflowId: "welcome", status: "waiting" })),
    ).toEqual(["run_5", "run_2"]);
  });

  it("refuses a list of neither a workflow nor a customer, as the API does", async () => {
    const error = await refusal(listed().listRuns(PROJECT.id, {} as RunsQuery));
    expect(error.code).toBe("validation_error");
    expect(error.body.error.issues).toEqual([
      { path: "workflowId", message: "workflowId or customerId is required" },
    ]);
  });

  it("refuses a status outside the API's four, as the API does", async () => {
    const error = await refusal(
      listed().listRuns(PROJECT.id, {
        workflowId: "welcome",
        status: "paused",
      } as unknown as RunsQuery),
    );
    expect(error.code).toBe("validation_error");
    expect(error.body.error.issues).toEqual([{ path: "status", message: expect.any(String) }]);
  });

  it("resumes after the last row read, so a run started between pages shifts nothing", async () => {
    const live = [...rows];
    const client = createFakeProjectClient({ runs: { [PROJECT.id]: live } });
    const first = await client.listRuns(PROJECT.id, { workflowId: "welcome", limit: 2 });
    expect(ids(first)).toEqual(["run_5", "run_4"]);
    live.push({ ...rows[0]!, id: "run_6", startedAt: at(6), updatedAt: at(6) });
    const next = await client.listRuns(PROJECT.id, {
      workflowId: "welcome",
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(ids(next)).toEqual(["run_2", "run_1"]);
  });

  it("lists no other project's runs", async () => {
    expect(ids(await listed().listRuns("prj_other", { customerId: ADA.id }))).toEqual([]);
  });
});
