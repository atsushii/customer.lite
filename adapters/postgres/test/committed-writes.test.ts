// SPDX-License-Identifier: AGPL-3.0-only
import { StoreBusyError } from "@customer-lite/core";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import {
  createPostgresAuthDatabase,
  inSerializableTransaction,
  retryingSerializationFailures,
  servingOneCall,
  StoreBusyAfterWriteError,
  type PostgresPool,
  type PostgresSession,
  type WaitBeforeRetry,
} from "../src/index";

// A busy store's 503 says the call wrote nothing (ADR 0079, decision 15, amended 2026-12-11), so
// once a call has committed a write, a store that stays busy is an unknown outcome instead (#510).

/** Postgres's serialization failure, as `pg` and PGlite raise it. */
const serializationFailure = () => Object.assign(new Error("SQLSTATE 40001"), { code: "40001" });

const noWait: WaitBeforeRetry = async () => {};

/** A session whose statements succeed. */
const session: PostgresSession = { query: async () => ({ rows: [], rowCount: 1 }) };

/** A read that always fails to serialize, so its third try throws the store's busy error. */
const busyRead = () =>
  retryingSerializationFailures(() => Promise.reject(serializationFailure()), noWait);

/** A committed write: one SERIALIZABLE transaction. */
const committedWrite = () =>
  inSerializableTransaction(session, (tx) => tx.query("UPDATE control.workspaces SET name = 'n'"));

/** The error `work` rejects with. */
async function rejection(work: () => Promise<unknown>): Promise<unknown> {
  return work().then(
    () => expect.fail("expected a rejection"),
    (error: unknown) => error,
  );
}

describe("a store that stays busy", () => {
  it("throws StoreBusyError outside a call, as the queues and the scheduler see it", async () => {
    await committedWrite();
    expect(await rejection(busyRead)).toBeInstanceOf(StoreBusyError);
  });

  it("throws StoreBusyError in a call that has committed nothing", async () => {
    const error = await servingOneCall(() => rejection(busyRead));
    expect(error).toBeInstanceOf(StoreBusyError);
  });

  it("throws StoreBusyAfterWriteError, carrying no StoreBusyError, once the call committed a write", async () => {
    const error = await servingOneCall(async () => {
      await committedWrite();
      return rejection(busyRead);
    });
    expect(error).toBeInstanceOf(StoreBusyAfterWriteError);
    expect(error).not.toBeInstanceOf(StoreBusyError);
    expect((error as Error).cause).toBeUndefined();
  });

  it("counts no transaction that rolled back", async () => {
    const error = await servingOneCall(async () => {
      await rejection(() =>
        inSerializableTransaction(session, async () => {
          throw new Error("refused");
        }),
      );
      return rejection(busyRead);
    });
    expect(error).toBeInstanceOf(StoreBusyError);
  });

  it("counts a COMMIT whose outcome is unknown, such as on a lost connection, but not one that failed to serialize", async () => {
    const committing = (error: () => Error): PostgresSession => ({
      async query(text) {
        if (text === "COMMIT") throw error();
        return { rows: [], rowCount: 1 };
      },
    });
    const lost = () => new Error("Connection terminated unexpectedly");
    const afterLost = await servingOneCall(async () => {
      await rejection(() =>
        retryingSerializationFailures(
          () => inSerializableTransaction(committing(lost), (tx) => tx.query("UPDATE"), noWait),
          noWait,
        ),
      );
      return rejection(busyRead);
    });
    expect(afterLost).toBeInstanceOf(StoreBusyAfterWriteError);
    const afterConflict = await servingOneCall(async () => {
      await rejection(() =>
        inSerializableTransaction(
          committing(serializationFailure),
          (tx) => tx.query("UPDATE"),
          noWait,
        ),
      );
      return rejection(busyRead);
    });
    expect(afterConflict).toBeInstanceOf(StoreBusyError);
  });

  it("counts only the writes of its own call", async () => {
    let wrote!: () => void;
    const written = new Promise<void>((resolve) => (wrote = resolve));
    const writer = servingOneCall(async () => {
      await committedWrite();
      wrote();
    });
    const reader = servingOneCall(async () => {
      await written;
      return rejection(busyRead);
    });
    await writer;
    expect(await reader).toBeInstanceOf(StoreBusyError);
  });
});

describe("the auth database's statements", () => {
  /** A pool whose statements succeed, except those `busy` matches, which fail to serialize. */
  const poolFailing = (busy: RegExp): PostgresPool => ({
    async connect() {
      return {
        async query(text: string) {
          if (busy.test(text)) throw serializationFailure();
          return { rows: [], rowCount: 1 };
        },
        release: () => {},
      };
    },
  });

  it("count a write that committed, not a read", async () => {
    const db = createPostgresAuthDatabase(poolFailing(/^select 2/), noWait);
    const afterRead = await servingOneCall(async () => {
      await sql`select 1`.execute(db);
      return rejection(() => sql`select 2`.execute(db));
    });
    expect(afterRead).toBeInstanceOf(StoreBusyError);
    const afterWrite = await servingOneCall(async () => {
      await sql`delete from verifications where id = ${"v"}`.execute(db);
      return rejection(() => sql`select 2`.execute(db));
    });
    expect(afterWrite).toBeInstanceOf(StoreBusyAfterWriteError);
  });
});
