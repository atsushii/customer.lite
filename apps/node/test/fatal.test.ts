// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exitOnUncaughtErrors } from "../src/fatal";

afterEach(() => vi.restoreAllMocks());

// Uncaught errors on Node (ADR 0079, decision 23; ADR 0032): logged redacted, then the process exits.
describe("an uncaught error", () => {
  function processStub() {
    const events = new EventEmitter();
    const exit = vi.fn();
    exitOnUncaughtErrors({ on: (event, listener) => events.on(event, listener), exit });
    return { events, exit };
  }

  it.each(["uncaughtException", "unhandledRejection"])(
    "%s goes through logError, redacted, and exits with 1",
    (event) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { events, exit } = processStub();
      events.emit(
        event,
        new Error('password authentication failed for "ada@example.test" from 198.51.100.4'),
      );
      expect(exit).toHaveBeenCalledWith(1);
      const output = logged.mock.calls.flat().join(" ");
      expect(output).not.toContain("ada@example.test");
      expect(output).not.toContain("198.51.100.4");
      expect(output).toContain("[email]");
    },
  );
});
