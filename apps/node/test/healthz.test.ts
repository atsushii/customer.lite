// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { databaseResponds, HEALTH_TIMEOUT_MS } from "../src/database";
import { apiWithoutDatabase } from "./without-database";

// `GET /healthz` (ADR 0079, decision 17): answered before any routing, with a fixed body, from a
// short read of the database.

const env = Object.freeze({
  APP_ORIGIN: "https://app.example.test",
  // A split installation, where an unknown host serves no path at all.
  API_ORIGIN: "https://api.example.test",
});

const get = (healthy: () => Promise<boolean>, method = "GET") =>
  apiWithoutDatabase(() => env, { healthy })(
    new Request("http://10.0.0.5:3000/healthz", { method }),
    "10.0.0.1",
  );

describe("/healthz", () => {
  it("answers 200 with a fixed body while the database answers, on any host", async () => {
    const response = await get(async () => true);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok\n");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 503 with a fixed body, no error or detail, while it does not", async () => {
    const response = await get(async () => false);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("unavailable\n");
  });

  it("answers HEAD without a body", async () => {
    const response = await get(async () => true, "HEAD");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  it("gives up on a database that does not answer within its short timeout", async () => {
    const started = Date.now();
    const hanging = { connect: () => new Promise<never>(() => {}) };
    expect(await databaseResponds(hanging)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(HEALTH_TIMEOUT_MS - 50);
    expect(Date.now() - started).toBeLessThan(HEALTH_TIMEOUT_MS + 1_000);
  });

  it("reads the database with one statement and gives the session back", async () => {
    const statements: string[] = [];
    let released = 0;
    const pool = {
      connect: async () => ({
        query: async (text: string) => {
          statements.push(text);
          return { rows: [] };
        },
        release: () => void (released += 1),
      }),
    };
    expect(await databaseResponds(pool)).toBe(true);
    expect(statements).toEqual(["SELECT 1"]);
    expect(released).toBe(1);
  });

  it.each([
    ["discards", "it lost its connection", new Error("Connection terminated unexpectedly")],
    [
      "discards",
      "the server ended it",
      Object.assign(new Error("terminating connection"), { code: "57P01", severity: "FATAL" }),
    ],
    [
      "gives back",
      "the server only refused the statement",
      Object.assign(new Error("out of memory"), { code: "53200", severity: "ERROR" }),
    ],
  ])("%s the session when the read fails because %s", async (outcome, _, error) => {
    const released: Array<Error | undefined> = [];
    const pool = {
      connect: async () => ({
        query: async () => {
          throw error;
        },
        release: (failure?: Error) => void released.push(failure),
      }),
    };
    expect(await databaseResponds(pool)).toBe(false);
    expect(released).toEqual([outcome === "discards" ? error : undefined]);
  });
});
