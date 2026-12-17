// SPDX-License-Identifier: AGPL-3.0-only
import { changeFromRow, changeToRow } from "@customer-lite/adapter-sql";
import { describe, expect, it } from "vitest";

// A change row this build cannot read is left out of the list, never thrown (ADR 0057).

const row = {
  project_id: "prj_1",
  id: "chg_1",
  created_at: 1,
  kind: "version_saved",
  workflow_id: "welcome",
  detail: JSON.stringify({ version: 1 }),
  by_kind: "project_key",
  by_id: "key_1",
  by_user_id: null,
};

describe("changeFromRow", () => {
  it("reads a row written by this build", () => {
    expect(changeFromRow(row)).toEqual({
      kind: "version_saved",
      workflowId: "welcome",
      version: 1,
      id: "chg_1",
      createdAt: 1,
      by: { kind: "project_key", id: "key_1" },
    });
  });

  it("keeps a webhook endpoint's change by its ID alone, with no workflow (ADR 0059)", () => {
    const change = {
      kind: "webhook_endpoint_created" as const,
      webhookEndpointId: "whk_1",
      id: "chg_2",
      createdAt: 2,
      by: { kind: "user" as const, id: "usr_1" },
    };
    const stored = changeToRow("prj_1", change);
    expect(stored).toMatchObject({
      workflow_id: null,
      detail: JSON.stringify({ webhookEndpointId: "whk_1" }),
    });
    expect(changeFromRow({ ...row, ...stored })).toEqual(change);
  });

  it.each(["{", "null", "[]", '"text"', "1"])("leaves out a row whose detail is %s", (detail) => {
    expect(changeFromRow({ ...row, detail })).toBeNull();
  });
});
