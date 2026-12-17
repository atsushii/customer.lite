// SPDX-License-Identifier: AGPL-3.0-only
import { checkRegistrar, type Registration } from "@customer-lite/testing-acceptance";
import { describe, expect, it } from "vitest";

// The expected-failure lists (ADR 0079, decision 27), case by case: the record the last test of a
// listed check compares with the root's list, driven here through a registration that keeps the
// tests and hooks to run them by hand.

const CHECK = "a check";

function registered() {
  const tests: { name: string; run: () => unknown }[] = [];
  const hooks: (() => unknown)[] = [];
  const compared: { text: string; file: string }[] = [];
  const registration: Registration = {
    it: (name, run) => void tests.push({ name, run }),
    beforeAll: (hook) => void hooks.push(hook),
    beforeEach: (hook) => void hooks.push(hook),
    currentTestName: () => undefined,
    matchList: async (text, file) => void compared.push({ text, file }),
  };
  return { tests, hooks, compared, registration };
}

/** Runs the hooks, then each test in order, and returns what the last one compared. */
async function runAll(r: ReturnType<typeof registered>) {
  for (const hook of r.hooks) await hook();
  for (const test of r.tests) await test.run();
  return r.compared;
}

const expected = { checks: new Set([CHECK]), listDirectory: "/lists/" };

describe("a listed check", () => {
  it("records each failing case by name and how it failed, and compares them with its list", async () => {
    const r = registered();
    const { it: test, end } = checkRegistrar(CHECK, expected, r.registration);
    test("passes", () => {});
    test("fails for want of a row", () => {
      throw new Error("delivery does not run on Node until ADR 0079's row N1");
    });
    test("fails an assertion", () => expect(1).toBe(2));
    end();
    expect(await runAll(r)).toEqual([
      {
        file: "/lists/a-check.txt",
        text:
          "fails an assertion  [ran and failed]\n" +
          "fails for want of a row  [ran and failed, needs N1]\n",
      },
    ]);
  });

  it("records the cases after a failed hook as not run", async () => {
    const r = registered();
    const { it: test, beforeAll, end } = checkRegistrar(CHECK, expected, r.registration);
    beforeAll(() => {
      throw new Error("sign-in does not run on Postgres until ADR 0079's row A1");
    });
    test("would pass", () => {});
    end();
    expect((await runAll(r))[0]!.text).toBe("would pass  [not run: a hook failed, needs A1]\n");
  });

  it("fails its last test once no case fails, naming the entry to remove", async () => {
    const r = registered();
    const { it: test, end } = checkRegistrar(CHECK, expected, r.registration);
    test("passes", () => {});
    end();
    await expect(runAll(r)).rejects.toThrow(/passes on this root now/);
  });
});

describe("a check the root does not list", () => {
  it("registers its tests as they are, so a failure fails the run", async () => {
    const r = registered();
    const { it: test, end } = checkRegistrar("another check", expected, r.registration);
    test("fails", () => {
      throw new Error("a failure");
    });
    end();
    expect(r.tests).toHaveLength(1);
    await expect(runAll(r)).rejects.toThrow("a failure");
  });
});
