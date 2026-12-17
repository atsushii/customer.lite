// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPostgres, migratePostgres, type SchemaMigrations } from "../src/index";
import { TestServer, waitUntil } from "./real-postgres";

describe("migratePostgres on a real Postgres", () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await TestServer.open();
  });
  afterAll(() => server.close());

  // Two runners start together, as two `api` replicas do. The barrier: the first
  // migration reads a table the test holds locked, so neither runner can finish
  // until both are blocked on a lock. Without the session advisory lock, both
  // read version 0 and both apply migration 1.
  it("applies each migration once when two runners start together", async () => {
    const owner = await server.createRole();
    const app = await server.createRole();
    const database = await server.createDatabase(owner.name);
    const setup = await connectPostgres(
      "MIGRATION_DATABASE_URL",
      owner.urlFor(database),
      "read committed",
    );
    await setup.query(`
      CREATE TABLE public.gate (id INTEGER);
      CREATE TABLE public.applied (version INTEGER NOT NULL, runner INTEGER NOT NULL);
    `);
    await setup.end();
    const schemas: SchemaMigrations[] = [
      {
        schema: "control",
        migrations: [
          [
            "SELECT count(*) FROM public.gate",
            "CREATE SCHEMA control",
            "INSERT INTO public.applied SELECT 1, pg_backend_pid()",
          ],
          ["INSERT INTO public.applied SELECT 2, pg_backend_pid()"],
        ],
      },
    ];

    const gate = await server.adminOn(database);
    await gate.query("BEGIN");
    await gate.query("LOCK TABLE public.gate IN ACCESS EXCLUSIVE MODE");

    const runners = await Promise.all(
      [1, 2].map(() =>
        connectPostgres("MIGRATION_DATABASE_URL", owner.urlFor(database), "read committed"),
      ),
    );
    try {
      const pids = await Promise.all(
        runners.map(async (runner) => {
          const { rows } = await runner.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
          return rows[0]!.pid;
        }),
      );
      let settled = 0;
      const outcomes = runners.map((runner, index) =>
        migratePostgres(runner, schemas, index + 1, app.name)
          .then(
            () => "applied",
            (error: unknown) => (error as Error).message,
          )
          .finally(() => (settled += 1)),
      );
      // Both runners blocked on a lock, or one already done (as when one fails early).
      await waitUntil(async () => {
        const { rows } = await gate.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ANY($1) AND wait_event_type = 'Lock'",
          [pids],
        );
        return rows[0]!.n + settled === 2;
      });
      await gate.query("COMMIT");

      expect(await Promise.all(outcomes)).toEqual(["applied", "applied"]);
      const admin = await server.adminOn(database);
      const applied = await admin.query("SELECT version FROM public.applied ORDER BY version");
      expect(applied.rows).toEqual([{ version: 1 }, { version: 2 }]);
      const versions = await admin.query(
        "SELECT schema_name, version FROM runtime.schema_versions ORDER BY version",
      );
      expect(versions.rows).toEqual([
        { schema_name: "control", version: 1 },
        { schema_name: "control", version: 2 },
      ]);
      // Applied as the owner role of MIGRATION_DATABASE_URL.
      const owners = await admin.query(
        "SELECT nspname, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname IN ('control', 'runtime') ORDER BY nspname",
      );
      expect(owners.rows).toEqual([
        { nspname: "control", owner: owner.name },
        { nspname: "runtime", owner: owner.name },
      ]);
    } finally {
      await Promise.all(runners.map((runner) => runner.end()));
    }
  });
});
