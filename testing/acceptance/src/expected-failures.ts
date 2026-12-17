// SPDX-License-Identifier: AGPL-3.0-only
import {
  beforeAll as vitestBeforeAll,
  beforeEach as vitestBeforeEach,
  expect,
  it as vitestIt,
} from "vitest";

// The expected-failure list of a root (ADR 0079, decision 27), case by case: a check a root cannot
// pass yet still runs every test, and each test that fails is compared with the root's checked
// list for the check, by its name and how it failed: whether it ran, and which row of the plan
// its error names. So a listed case that passes fails the run, as an unlisted case that fails does,
// and a case that starts to fail another way does too, until the list is updated. Each later row
// of the plan shrinks the lists.

type Test = () => unknown;
type Hook = () => unknown;

/** How a check registers its tests and hooks: vitest's own, or the expected-failure forms. */
export interface CheckRegistrar {
  it(name: string, test: Test, timeout?: number): void;
  beforeAll(hook: Hook, timeout?: number): void;
  beforeEach(hook: Hook, timeout?: number): void;
  /** Registers the check's last test, which compares its failing cases with the root's list. */
  end(): void;
}

/** Where a root keeps its lists: the checks it lists, and the directory of their files. */
export interface ExpectedFailures {
  checks: ReadonlySet<string>;
  /** An absolute directory, ending in `/`, holding one list per check, as `<check>.txt`. */
  listDirectory: string;
}

/** What a registrar registers with: vitest's own functions, and its file comparison. */
export interface Registration {
  it(name: string, test: Test, timeout?: number): void;
  beforeAll(hook: Hook, timeout?: number): void;
  beforeEach(hook: Hook, timeout?: number): void;
  /** The running test's full name, where vitest knows it. */
  currentTestName(): string | undefined;
  /** Fails the running test unless `text` is the file's. */
  matchList(text: string, file: string): Promise<void>;
}

const vitestRegistration: Registration = {
  it: (name, test, timeout) => vitestIt(name, test, timeout),
  beforeAll: (hook, timeout) => vitestBeforeAll(hook, timeout),
  beforeEach: (hook, timeout) => vitestBeforeEach(hook, timeout),
  currentTestName: () => expect.getState().currentTestName,
  matchList: (text, file) => expect(text).toMatchFileSnapshot(file),
};

/** A check's list file: its title, with every run of other characters than letters and digits a `-`. */
export const listFileOf = (title: string) =>
  `${title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}.txt`;

/** How a case failed, as its list records it: whether it ran, and the plan row its error names. */
function failureOf(error: unknown, ran: boolean): string {
  const message = error instanceof Error ? error.message : String(error);
  const row = /ADR 0079's row ([A-Z][0-9]+[a-z]?)/.exec(message)?.[1];
  return `${ran ? "ran and failed" : "not run: a hook failed"}${row === undefined ? "" : `, needs ${row}`}`;
}

/**
 * The registrar of the check `title`. Where the root lists it, each of its tests and hooks runs,
 * and each test that fails is recorded, by name and how it failed, instead of failing the run; a
 * failed hook fails the tests after it without running them. Its last test then compares the
 * record with the root's list for the check.
 */
export function checkRegistrar(
  title: string,
  expected: ExpectedFailures | null,
  registration: Registration = vitestRegistration,
): CheckRegistrar {
  const { it, beforeAll, beforeEach, currentTestName, matchList } = registration;
  if (expected === null || !expected.checks.has(title)) {
    return { it, beforeAll, beforeEach, end: () => {} };
  }
  const failing: string[] = [];
  let hookFailure: { error: unknown } | null = null;
  const hook = (run: Hook) => async () => {
    try {
      await run();
    } catch (error) {
      hookFailure ??= { error };
    }
  };
  return {
    it: (name, test, timeout) =>
      it(
        name,
        async () => {
          const record = (error: unknown, ran: boolean) =>
            failing.push(`${currentTestName() ?? name}  [${failureOf(error, ran)}]`);
          if (hookFailure !== null) {
            record(hookFailure.error, false);
            return;
          }
          try {
            await test();
          } catch (error) {
            record(error, true);
          }
        },
        timeout,
      ),
    beforeAll: (run, timeout) => beforeAll(hook(run), timeout),
    beforeEach: (run, timeout) => beforeEach(hook(run), timeout),
    end: () =>
      it(`fails on this root only in the cases its list names: ${title}`, async () => {
        if (failing.length === 0) {
          throw new Error(
            `"${title}" passes on this root now: take it off the root's expected-failure list`,
          );
        }
        await matchList(
          `${[...failing].sort().join("\n")}\n`,
          `${expected.listDirectory}${listFileOf(title)}`,
        );
      }),
  };
}
