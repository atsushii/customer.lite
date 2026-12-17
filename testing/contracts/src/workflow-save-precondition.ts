// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkflowDefinition } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";

// workflows.upsert with `expectedLatestVersion` through the registry, on every
// executor: a save that would write is refused with `conflict` and the latest
// version unless that version is the expected one (0: no workflow), checked in
// the transaction that writes, so of two saves on the same version one wins.

const definition = (event: string): WorkflowDefinition => ({
  trigger: { type: "event", event },
  steps: [{ id: "end", type: "exit" }],
});

interface Saved {
  name: string;
  latestVersion: number;
  definition: WorkflowDefinition;
}

export function describeWorkflowSavePrecondition(harness: () => ProjectExecutorHarness): void {
  describe("workflow save precondition", () => {
    const setUp = () => {
      const h = harness();
      const client = approvalClient(h, h.newProject());
      const save = (input: { definition: WorkflowDefinition; name?: string; expected?: number }) =>
        client.call("workflows.upsert", {
          id: "welcome",
          name: input.name ?? "Welcome",
          definition: input.definition,
          ...(input.expected === undefined ? {} : { expectedLatestVersion: input.expected }),
        }) as Promise<Saved>;
      const versions = async () =>
        (
          (await client.call("workflows.listVersions", { id: "welcome" })) as {
            versions: Array<{ version: number }>;
          }
        ).versions.map((v) => v.version);
      return { client, save, versions };
    };

    const conflict = (latestVersion: number) => ({ code: "conflict", latestVersion });

    it("saves a new version when the latest version is the expected one", async () => {
      const t = setUp();
      expect(await t.save({ definition: definition("a"), expected: 0 })).toMatchObject({
        latestVersion: 1,
      });
      expect(await t.save({ definition: definition("b"), expected: 1 })).toMatchObject({
        latestVersion: 2,
        definition: definition("b"),
      });
      expect(await t.versions()).toEqual([2, 1]);
    });

    it("refuses a save on another version with conflict and the latest version, and writes nothing", async () => {
      const t = setUp();
      await t.save({ definition: definition("a") });
      await t.save({ definition: definition("b") });
      for (const expected of [0, 1, 3]) {
        await expect(t.save({ definition: definition("c"), expected })).rejects.toMatchObject(
          conflict(2),
        );
      }
      // A rename writes too, so it is refused as well.
      await expect(
        t.save({ definition: definition("b"), name: "Renamed", expected: 1 }),
      ).rejects.toMatchObject(conflict(2));
      expect(await t.versions()).toEqual([2, 1]);
      expect(await t.client.call("workflows.get", { id: "welcome" })).toMatchObject({
        name: "Welcome",
        latestVersion: 2,
        definition: definition("b"),
      });
    });

    it("refuses a save expecting a version of a workflow that does not exist, with latest version 0", async () => {
      const t = setUp();
      await expect(t.save({ definition: definition("a"), expected: 1 })).rejects.toMatchObject(
        conflict(0),
      );
      await expect(t.client.call("workflows.get", { id: "welcome" })).rejects.toMatchObject({
        code: "not_found",
      });
    });

    it("answers a save that writes nothing with the workflow, whatever version it expects", async () => {
      // So a retried save is answered: its first try already wrote this name and definition.
      const t = setUp();
      await t.save({ definition: definition("a"), expected: 0 });
      for (const expected of [0, 1, 7]) {
        expect(await t.save({ definition: definition("a"), expected })).toMatchObject({
          latestVersion: 1,
        });
      }
      expect(await t.versions()).toEqual([1]);
    });

    it("guards versions, not the name: a rename on the expected version makes no version", async () => {
      const t = setUp();
      await t.save({ definition: definition("a") });
      for (const name of ["First", "Second"]) {
        expect(await t.save({ definition: definition("a"), name, expected: 1 })).toMatchObject({
          name,
          latestVersion: 1,
        });
      }
      expect(await t.versions()).toEqual([1]);
    });

    it("saves as before without an expected version", async () => {
      const t = setUp();
      await t.save({ definition: definition("a") });
      expect(await t.save({ definition: definition("b") })).toMatchObject({ latestVersion: 2 });
    });

    it("lets exactly one of two saves expecting the same version win", async () => {
      const t = setUp();
      await t.save({ definition: definition("a") });
      const results = await Promise.allSettled([
        t.save({ definition: definition("b"), expected: 1 }),
        t.save({ definition: definition("c"), expected: 1 }),
      ]);
      const won = results.filter((r) => r.status === "fulfilled");
      const lost = results.filter((r) => r.status === "rejected");
      expect(won).toEqual([
        { status: "fulfilled", value: expect.objectContaining({ latestVersion: 2 }) },
      ]);
      expect(lost).toEqual([{ status: "rejected", reason: expect.objectContaining(conflict(2)) }]);
      expect(await t.versions()).toEqual([2, 1]);
    });

    it("refuses an expected version that is not a whole number of 0 or more", async () => {
      const t = setUp();
      for (const expected of [-1, 1.5]) {
        await expect(t.save({ definition: definition("a"), expected })).rejects.toMatchObject({
          code: "validation_error",
          issues: [expect.objectContaining({ path: "expectedLatestVersion" })],
        });
      }
    });
  });
}
