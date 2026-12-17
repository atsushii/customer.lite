// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StoreBusyError } from "@customer-lite/core";
import {
  inSerializableTransaction,
  jitteredWait,
  type PostgresSession,
  type WaitBeforeRetry,
} from "../src/index";
import { APP_ROLE, openPgliteDatabase, type PgliteDatabase } from "./pglite";

/** A database error with Postgres's SQLSTATE, as `pg` and PGlite raise them. */
const failure = (code: string) => Object.assign(new Error(`SQLSTATE ${code}`), { code });

/** A wait before a new try that waits for nothing and records how many tries had failed. */
function recordingWait() {
  const waits: number[] = [];
  const wait: WaitBeforeRetry = async (failedTries) => void waits.push(failedTries);
  return { wait, waits };
}

/** A session that records each statement, and fails those that `fail` returns an error for. */
function recordingSession(
  fail: (text: string, sent: string[]) => Error | undefined = () => undefined,
) {
  const sent: string[] = [];
  const session: PostgresSession = {
    async query(text) {
      sent.push(text);
      const error = fail(text, sent);
      if (error) throw error;
      return { rows: [] };
    },
  };
  return { session, sent };
}

describe("inSerializableTransaction", () => {
  it("runs the work in one SERIALIZABLE transaction and returns its result", async () => {
    const { session, sent } = recordingSession();
    const { wait, waits } = recordingWait();
    const result = await inSerializableTransaction(
      session,
      async (tx) => {
        await tx.query("UPDATE control.workspaces SET name = 'n'");
        return 7;
      },
      wait,
    );
    expect(waits).toEqual([]);
    expect(result).toBe(7);
    expect(sent).toEqual([
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "UPDATE control.workspaces SET name = 'n'",
      "COMMIT",
    ]);
  });

  it.each([
    ["a serialization failure", "40001"],
    ["a deadlock", "40P01"],
  ])("rolls back and tries again after %s, in the work or at commit", async (_, code) => {
    let commits = 0;
    const { session, sent } = recordingSession((text) => {
      if (text === "UPDATE" && sent.filter((s) => s === "UPDATE").length === 1)
        return failure(code);
      if (text === "COMMIT" && ++commits === 1) return failure(code);
      return undefined;
    });
    let attempts = 0;
    const { wait, waits } = recordingWait();
    const result = await inSerializableTransaction(
      session,
      async (tx) => {
        attempts += 1;
        await tx.query("UPDATE");
        return attempts;
      },
      wait,
    );
    expect(result).toBe(3);
    expect(waits).toEqual([1, 2]);
    expect(sent).toEqual([
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "UPDATE",
      "ROLLBACK",
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "UPDATE",
      "COMMIT",
      "ROLLBACK",
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "UPDATE",
      "COMMIT",
    ]);
  });

  it("waits after each failed try before the next, never before the first or after the last", async () => {
    const events: string[] = [];
    const session: PostgresSession = {
      async query(text) {
        events.push(text);
        if (text === "UPDATE") throw failure("40001");
        return { rows: [] };
      },
    };
    await expect(
      inSerializableTransaction(
        session,
        (tx) => tx.query("UPDATE"),
        async (failedTries) => void events.push(`wait ${failedTries}`),
      ),
    ).rejects.toBeInstanceOf(StoreBusyError);
    expect(events).toEqual([
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "UPDATE",
      "ROLLBACK",
      "wait 1",
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "UPDATE",
      "ROLLBACK",
      "wait 2",
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "UPDATE",
      "ROLLBACK",
    ]);
  });

  it.each([
    ["a serialization failure", "40001"],
    ["a deadlock", "40P01"],
  ])(
    "fails with StoreBusyError, and nothing of the database's error, after the third %s",
    async (_, code) => {
      // As `pg` raises one: the SQLSTATE, the server's message and detail, and the statement nearby.
      const third = Object.assign(
        new Error("could not serialize access due to read/write dependencies among transactions"),
        {
          code,
          detail: "Reason code: Canceled on identification as a pivot, during commit attempt.",
          hint: "The transaction might succeed if retried.",
          where: "SQL statement \"UPDATE control.workspaces SET name = 'ann@example.com'\"",
        },
      );
      let failures = 0;
      const { session, sent } = recordingSession((text) =>
        text === "UPDATE" ? (++failures === 3 ? third : failure(code)) : undefined,
      );
      let attempts = 0;
      const { wait } = recordingWait();
      const error = await inSerializableTransaction(
        session,
        async (tx) => {
          attempts += 1;
          await tx.query("UPDATE");
        },
        wait,
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StoreBusyError);
      expect(attempts).toBe(3);
      expect(sent.filter((s) => s === "ROLLBACK")).toHaveLength(3);
      expect(sent).not.toContain("COMMIT");
      const busy = error as StoreBusyError;
      expect(busy.cause).toBeUndefined();
      const seen = [String(busy), busy.message, busy.stack ?? "", JSON.stringify(busy)].join("\n");
      for (const leak of [
        code,
        "could not serialize",
        "Reason code",
        "retried",
        "UPDATE",
        "ann@",
      ]) {
        expect(seen).not.toContain(leak);
      }
    },
  );

  it("rolls back and rethrows any other error without trying again", async () => {
    const unique = failure("23505");
    const { session, sent } = recordingSession((text) => (text === "INSERT" ? unique : undefined));
    let attempts = 0;
    await expect(
      inSerializableTransaction(session, async (tx) => {
        attempts += 1;
        await tx.query("INSERT");
      }),
    ).rejects.toBe(unique);
    expect(attempts).toBe(1);
    expect(sent).toEqual(["BEGIN ISOLATION LEVEL SERIALIZABLE", "INSERT", "ROLLBACK"]);
  });

  it("reports the work's error when the rollback fails too, as on a lost connection", async () => {
    const lost = new Error("Connection terminated");
    const { session } = recordingSession((text) =>
      text === "ROLLBACK" ? new Error("not connected") : text === "UPDATE" ? lost : undefined,
    );
    await expect(inSerializableTransaction(session, (tx) => tx.query("UPDATE"))).rejects.toBe(lost);
  });

  describe("on PGlite", () => {
    let database: PgliteDatabase;
    beforeEach(async () => {
      database = await openPgliteDatabase();
      await database.asOwner(() =>
        database.db.exec(`CREATE SCHEMA notes; CREATE TABLE notes.notes (body TEXT NOT NULL);
          GRANT USAGE ON SCHEMA notes TO ${APP_ROLE};
          GRANT SELECT, INSERT ON notes.notes TO ${APP_ROLE};`),
      );
    });
    afterEach(() => database.close());

    it("commits the work, or nothing of it when it throws", async () => {
      await inSerializableTransaction(database.db, (tx) =>
        tx.query("INSERT INTO notes.notes VALUES ('kept')"),
      );
      await expect(
        inSerializableTransaction(database.db, async (tx) => {
          await tx.query("INSERT INTO notes.notes VALUES ('undone')");
          throw new Error("refused");
        }),
      ).rejects.toThrow("refused");
      expect((await database.db.query("SELECT body FROM notes.notes")).rows).toEqual([
        { body: "kept" },
      ]);
      expect(
        (await database.db.query("SELECT current_setting('transaction_isolation') AS level")).rows,
      ).toEqual([{ level: "read committed" }]);
    });
  });
});

describe("jitteredWait", () => {
  it("waits a random part of 50 ms after the first failed try and of 100 ms after the second", async () => {
    const slept: number[] = [];
    const draws = [0.5, 0.25, 0, 0.75];
    const wait = jitteredWait(
      () => draws.shift()!,
      async (ms) => void slept.push(ms),
    );
    await wait(1);
    await wait(2);
    await wait(1);
    await wait(2);
    expect(slept).toEqual([25, 25, 0, 75]);
  });
});
