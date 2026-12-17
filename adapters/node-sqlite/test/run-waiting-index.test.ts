// SPDX-License-Identifier: AGPL-3.0-only
import { RUN_WAITING, sqliteMigrations } from "@customer-lite/adapter-sql";
import { describe, expect, it } from "vitest";

describe("migration 25's partial index of waiting runs", () => {
  it("is built on the very condition runs.list's waiting order carries", () => {
    // Stores that ran migration 25 keep the index it built, so its condition is frozen in the
    // migration's text; runs.list's query must name the same text, or INDEXED BY refuses it.
    const waiting = sqliteMigrations[24]!.find(
      (step) => typeof step === "string" && step.includes("runs_workflow_waiting"),
    );
    expect(waiting).toBe(
      "CREATE INDEX runs_workflow_waiting ON runs (project_id, workflow_id, created_at, id) WHERE status = 'waiting'",
    );
    expect(waiting).toMatch(new RegExp(` WHERE ${RUN_WAITING}$`));
  });
});
