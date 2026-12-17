// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { pinnedSendStep } from "../src/commands/send";
import type { ProjectTx, WorkflowStep } from "../src/index";

// ADR 0054: a message is sent with the HTML of its run's pinned version; when that version or
// its step is gone, nothing is sent rather than something other than what was approved.
describe("pinnedSendStep", () => {
  const run = { workflowId: "welcome", version: 1 };
  const txWith = (steps: WorkflowStep[] | null) =>
    ({
      workflows: {
        getVersion: async (workflowId: string, version: number) =>
          steps === null || workflowId !== "welcome" || version !== 1
            ? null
            : {
                workflowId,
                version,
                definition: { trigger: { type: "event", event: "e" }, steps },
              },
      },
    }) as unknown as ProjectTx;
  const mail = {
    id: "mail",
    type: "send_email",
    from: "team@example.test",
    subject: "Hi",
    body: "Hello",
    html: "<p>Hello</p>",
  } as const;

  it("is the send step of the run's pinned version", async () => {
    expect(await pinnedSendStep(txWith([mail]), run, "mail")).toEqual(mail);
  });

  it.each([
    ["the version is missing", null],
    ["the version has no step with that ID", [{ id: "other", type: "exit" } as const]],
    ["the step is not a send step", [{ id: "mail", type: "exit" } as const]],
  ])("throws when %s", async (_case, steps) => {
    await expect(pinnedSendStep(txWith(steps), run, "mail")).rejects.toThrow(/pinned version/);
  });
});
