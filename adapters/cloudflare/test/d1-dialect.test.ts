// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { createD1Kysely } from "../src/index";

// The Kysely dialect over D1 (ADR 0040): what D1 can bind passes; a Date or
// undefined, which D1 would refuse or store as something else, is refused by name.
// One instance serves every request of an isolate, so no query waits for another.

describe("the D1 Kysely dialect", () => {
  const db = () => createD1Kysely(env.CONTROL_DB);

  it("binds strings, numbers, null, and booleans", async () => {
    const { rows } = await sql<{
      s: string;
      n: number;
      z: null;
      b: number;
    }>`SELECT ${"a"} AS s, ${1} AS n, ${null} AS z, ${true} AS b`.execute(db());
    expect(rows).toEqual([{ s: "a", n: 1, z: null, b: 1 }]);
  });

  it.each([
    ["a Date", new Date(0)],
    ["undefined", undefined],
  ])("refuses to bind %s", async (label, value) => {
    await expect(sql`SELECT ${value} AS v`.execute(db())).rejects.toThrow(
      `D1 cannot bind ${label} (parameter 1)`,
    );
  });

  it("answers a query while an earlier one on the same instance never completes", async () => {
    // The first query stands for one whose request was canceled: its answer never arrives.
    let stalled = false;
    const stalling = new Proxy(env.CONTROL_DB, {
      get(target, key) {
        if (key !== "prepare") return Reflect.get(target, key);
        return (query: string) => {
          if (stalled) return target.prepare(query);
          stalled = true;
          return { bind: () => ({ all: () => new Promise(() => {}) }) };
        };
      },
    });
    const shared = createD1Kysely(stalling);
    void sql`SELECT 1 AS v`.execute(shared);
    const next = sql<{ v: number }>`SELECT 2 AS v`.execute(shared);
    const waited = new Promise((resolve) => setTimeout(() => resolve("still waiting"), 3000));
    expect(await Promise.race([next.then(({ rows }) => rows), waited])).toEqual([{ v: 2 }]);
  });

  it("refuses an interactive transaction", async () => {
    await expect(
      db()
        .transaction()
        .execute(async () => {}),
    ).rejects.toThrow("D1 has no interactive transactions");
  });
});
