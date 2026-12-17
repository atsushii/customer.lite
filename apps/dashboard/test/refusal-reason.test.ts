// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { WorkspacesError } from "../src/workspaces/fake-workspaces-client";
import { refusalReason } from "../src/workspaces/workspaces-client";

describe("a refusal's reason, as the page shows it", () => {
  it.each([
    ["a reason, as a sentence", new WorkspacesError("conflict", "it was used"), "It was used."],
    ["one already ending a sentence", new WorkspacesError("conflict", "Done!"), "Done!"],
    ["none when the server gave none", new WorkspacesError("conflict"), null],
    ["none for blank text", new WorkspacesError("conflict", "  "), null],
    ["none for an unanswered call", new TypeError("network"), null],
  ])("gives %s", (_case, error, reason) => {
    expect(refusalReason(error)).toBe(reason);
  });
});
