// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { BoundExecute } from "../src/wake";
import { runWake } from "../src/wake";

// The wake handler's answer decides whether the executor keeps a due wake (ADR 0011).

describe("runWake", () => {
  it("reports no more work once the due work is done", async () => {
    const execute = (async () => ({ items: [], closed: false })) as unknown as BoundExecute;
    expect(await runWake(execute)).toEqual({ more: false });
  });

  // A wake already running when its workspace closes (ADR 0064): the store lists no work, but
  // that work is still due, so the executor must keep a wake for the reopen instead of clearing
  // them. The closed store arms no alarm, so the kept wake waits until the reopen.
  it("reports more when the store is closed, so the executor keeps a wake for the reopen", async () => {
    const calls: string[] = [];
    const execute = (async (command: string) => {
      calls.push(command);
      return { items: [], closed: true };
    }) as unknown as BoundExecute;
    expect(await runWake(execute)).toEqual({ more: true });
    expect(calls).toEqual(["listDueWork"]);
  });
});
