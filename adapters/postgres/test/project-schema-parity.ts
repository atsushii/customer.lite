// SPDX-License-Identifier: AGPL-3.0-only
import { nodeSqliteDialect } from "@customer-lite/adapter-node-sqlite";
import { migrateSqlite, sqliteMigrations, type DB } from "@customer-lite/adapter-sql";
import { Kysely } from "kysely";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectIsolationProblems, type PostgresSession } from "../src/index";
import {
  parityDifferences,
  postgresSchemaFacts,
  sqliteSchemaFacts,
  type ParityRules,
} from "./schema-facts";

/** The project schema's rules (ADR 0079, decisions 5 and 9). */
const PROJECT_RULES: ParityRules = {
  seqTables: ["step_logs", "usage_ledger", "outbox", "webhook_outbox"],
  equivalentDefaults: {
    "audience_customers.customer_key": {
      sqlite: "'cus_' || lower(hex(randomblob(16)))",
      postgres:
        "('cus_'::text || substr(encode(sha256((((gen_random_uuid())::text || (gen_random_uuid())::text))::bytea), 'hex'::text), 1, 32))",
    },
  },
  declaredColumns: {},
};

/** A database whose `project` schema the baseline built, with the owner's and the app's sessions. */
export interface ProjectSchemaDatabase {
  /** The migration owner's session. */
  readonly owner: PostgresSession;
  /** A session of `appRole`, which is neither a superuser, `BYPASSRLS`, nor the owner. */
  readonly app: PostgresSession;
  readonly appRole: string;
  close(): Promise<void>;
}

/**
 * The project schema-parity test (ADR 0079, decision 9) and the isolation rules
 * of decision 7, on the PGlite tier and on a real Postgres alike. Foreign keys
 * and CHECK constraints are copied from SQLite by hand: decision 9's list does
 * not compare them.
 */
export function describeProjectSchemaParity(open: () => Promise<ProjectSchemaDatabase>): void {
  describe("the project schema on Postgres", () => {
    let database: ProjectSchemaDatabase;
    let sqlite: string[];
    beforeAll(async () => {
      database = await open();
      sqlite = await sqliteFacts();
    });
    afterAll(() => database.close());

    // Each change is undone, so the cases share one database.
    const changed = async <T>(statements: string[], read: () => Promise<T>): Promise<T> => {
      await database.owner.query("BEGIN");
      try {
        for (const statement of statements) await database.owner.query(statement);
        return await read();
      } finally {
        await database.owner.query("ROLLBACK");
      }
    };
    // One transaction of the app role, in the project `projectId`.
    const asProject = async <T>(projectId: string, statements: string[]): Promise<T[]> => {
      const { app } = database;
      await app.query("BEGIN");
      try {
        await app.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
        let rows: unknown[] = [];
        for (const statement of statements) rows = (await app.query(statement)).rows;
        await app.query("COMMIT");
        return rows as T[];
      } catch (error) {
        await app.query("ROLLBACK");
        throw error;
      }
    };
    const differences = () =>
      postgresSchemaFacts(database.owner, "project", PROJECT_RULES).then((postgres) =>
        parityDifferences(sqlite, postgres),
      );

    it("matches the SQLite store at its current version", async () => {
      expect(sqlite.length).toBeGreaterThan(100);
      expect(await differences()).toEqual([]);
    });

    it("isolates every project table by row-level security", async () => {
      expect(await projectIsolationProblems(database.owner)).toEqual([]);
    });

    it("fails when a store migration lands on SQLite only", async () => {
      const behind = await sqliteFacts(sqliteMigrations.length - 1);
      const postgres = await postgresSchemaFacts(database.owner, "project", PROJECT_RULES);
      expect(parityDifferences(behind, postgres)).toEqual(
        expect.arrayContaining([
          "only on Postgres: table wakeup_sequence",
          "only on Postgres: column wakeups.seq integer not null default 0",
        ]),
      );

      const ahead = await sqliteFacts(sqliteMigrations.length, [
        "ALTER TABLE customers ADD COLUMN note TEXT",
      ]);
      expect(parityDifferences(ahead, postgres)).toEqual([
        "only on SQLite: column customers.note text null default none",
      ]);
    });

    it("fails when a migration lands on Postgres only", async () => {
      expect(
        await changed(
          ["CREATE INDEX customers_updated ON project.customers (project_id, updated_at)"],
          differences,
        ),
      ).toEqual([
        "only on Postgres: index customers_updated on customers (project_id, updated_at)",
      ]);
    });

    it("fails on a missing trigger", async () => {
      expect(
        await changed(["DROP TRIGGER audience_event_insert ON project.events"], differences),
      ).toEqual(["only on SQLite: trigger audience_event_insert on events"]);
    });

    it("fails on a missing default", async () => {
      expect(
        await changed(["ALTER TABLE project.outbox ALTER COLUMN kind DROP DEFAULT"], differences),
      ).toEqual([
        "only on SQLite: column outbox.kind text not null default 'deliver'",
        "only on Postgres: column outbox.kind text not null default none",
      ]);
    });

    it("fails on a primary key that breaks the seq rule", async () => {
      expect(
        await changed(
          [
            "ALTER TABLE project.step_logs DROP CONSTRAINT step_logs_pkey",
            "ALTER TABLE project.step_logs ADD PRIMARY KEY (seq)",
          ],
          differences,
        ),
      ).toEqual([
        "only on SQLite: primary key step_logs (project_id, seq)",
        "only on Postgres: primary key step_logs (seq)",
      ]);
    });

    it("fails a project table without FORCE", async () => {
      expect(
        await changed(["ALTER TABLE project.customers NO FORCE ROW LEVEL SECURITY"], () =>
          projectIsolationProblems(database.owner),
        ),
      ).toEqual(["customers does not force row-level security"]);
    });

    it("fails a project table whose FOR ALL policy has no WITH CHECK", async () => {
      expect(
        await changed(
          [
            "DROP POLICY project_scope ON project.customers",
            "CREATE POLICY project_scope ON project.customers FOR ALL USING (project_id = current_setting('app.project_id', true))",
          ],
          () => projectIsolationProblems(database.owner),
        ),
      ).toEqual(["customers's policy WITH CHECK is not the project's: null"]);
    });

    it("fails a policy that is not one permissive FOR ALL policy for every role", async () => {
      const problems = (statements: string[]) =>
        changed(statements, () => projectIsolationProblems(database.owner));
      const scope = "project_id = current_setting('app.project_id', true)";
      const replaced = (policy: string) => [
        "DROP POLICY project_scope ON project.customers",
        `CREATE POLICY project_scope ON project.customers ${policy}`,
      ];
      expect(await problems(replaced(`FOR SELECT USING (${scope})`))).toEqual([
        "customers's policy WITH CHECK is not the project's: null",
        "customers's policy is FOR SELECT, not FOR ALL",
      ]);
      expect(
        await problems(replaced(`AS RESTRICTIVE FOR ALL USING (${scope}) WITH CHECK (${scope})`)),
      ).toEqual(["customers's policy is restrictive"]);
      expect(
        await problems(
          replaced(`FOR ALL TO ${database.appRole} USING (${scope}) WITH CHECK (${scope})`),
        ),
      ).toEqual(["customers's policy names roles"]);
      expect(await problems(replaced("FOR ALL USING (true) WITH CHECK (true)"))).toEqual([
        "customers's policy USING is not the project's: true",
        "customers's policy WITH CHECK is not the project's: true",
      ]);
      expect(
        await problems(["CREATE POLICY everyone ON project.customers FOR SELECT USING (true)"]),
      ).toEqual(["customers has 2 policies, not one"]);
      expect(await problems(["ALTER TABLE project.customers DISABLE ROW LEVEL SECURITY"])).toEqual([
        "customers does not enable row-level security",
      ]);
      expect(
        await problems([
          "ALTER TABLE project.wakeups DROP CONSTRAINT wakeups_pkey, ALTER COLUMN project_id DROP NOT NULL",
        ]),
      ).toEqual(["wakeups.project_id is nullable"]);
    });

    it("runs both triggers within the project, and refuses another project's rows", async () => {
      await asProject("p1", [
        "INSERT INTO project.customers VALUES ('p1', 'c1', NULL, '{}', NULL, 1, 1)",
        "INSERT INTO project.audience_event_names VALUES ('p1', 'signed_up', 0)",
        "INSERT INTO project.events VALUES ('p1', 'e1', 'c1', 'signed_up', '{}', NULL, 20)",
        "INSERT INTO project.events VALUES ('p1', 'e2', 'c1', 'signed_up', '{}', NULL, 10)",
        "INSERT INTO project.events VALUES ('p1', 'e3', 'c1', 'unobserved', '{}', NULL, 30)",
      ]);

      expect(
        await asProject("p1", [
          "SELECT customer_key FROM project.audience_customers WHERE customer_id = 'c1'",
        ]),
      ).toEqual([{ customer_key: expect.stringMatching(/^cus_[0-9a-f]{32}$/) }]);
      expect(
        await asProject("p1", [
          "SELECT customer_id, name, last_at FROM project.customer_event_stats",
        ]),
      ).toEqual([{ customer_id: "c1", name: "signed_up", last_at: 20 }]);
      expect(await asProject("p2", ["SELECT id FROM project.customers"])).toEqual([]);
      expect((await database.app.query("SELECT id FROM project.customers")).rows).toEqual([]);
      await expect(
        asProject("p1", [
          "INSERT INTO project.customers VALUES ('p2', 'c2', NULL, '{}', NULL, 1, 1)",
        ]),
      ).rejects.toThrow(/row-level security/);
      await expect(
        asProject("p1", ["UPDATE project.customers SET project_id = 'p2' WHERE id = 'c1'"]),
      ).rejects.toThrow(/row-level security/);
    });

    it("numbers the seq-keyed tables from one identity", async () => {
      const seqs = await asProject<{ seq: number }>("p1", [
        "INSERT INTO project.outbox (project_id, job, created_at) VALUES ('p1', '{}', 1), ('p1', '{}', 2) RETURNING seq",
      ]);
      expect(seqs.map((row) => row.seq)).toEqual([1, 2]);
    });

    it("fails a project table added without isolation", async () => {
      expect(
        await changed(
          [
            "CREATE TABLE project.notes (body TEXT NOT NULL)",
            "CREATE INDEX notes_body ON project.notes (body)",
          ],
          () => projectIsolationProblems(database.owner),
        ),
      ).toEqual([
        "notes does not enable row-level security",
        "notes does not force row-level security",
        "notes has 0 policies, not one",
        "notes has no project_id",
        "notes's index notes_body does not lead with project_id",
      ]);
    });

    it("fails a view, a materialized view, or a foreign table in the project schema", async () => {
      // Row-level security binds tables only: a view reads its tables as the view's owner.
      expect(
        await changed(
          [
            "CREATE VIEW project.all_customers AS SELECT * FROM project.customers",
            "CREATE MATERIALIZED VIEW project.customer_ids AS SELECT id FROM project.customers",
          ],
          () => projectIsolationProblems(database.owner),
        ),
      ).toEqual([
        "all_customers is a view, which row-level security does not bind",
        "customer_ids is a materialized view, which row-level security does not bind",
      ]);
    });

    it("fails a SECURITY DEFINER function in the project schema", async () => {
      // It would run as its owner, whom row-level security does not bind.
      expect(
        await changed(
          [
            "CREATE FUNCTION project.count_all() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM project.customers'",
          ],
          () => projectIsolationProblems(database.owner),
        ),
      ).toEqual(["count_all is a SECURITY DEFINER function, which runs as its owner"]);
    });
  });
}

/** The facts of a SQLite store migrated to `version`, with `extra` statements run after. */
async function sqliteFacts(
  version = sqliteMigrations.length,
  extra: readonly string[] = [],
): Promise<string[]> {
  const sqlite = new DatabaseSync(":memory:");
  const db = new Kysely<DB>({ dialect: nodeSqliteDialect(sqlite) });
  try {
    await db.transaction().execute((trx) => migrateSqlite(trx, 0, version));
    for (const statement of extra) sqlite.exec(statement);
    return sqliteSchemaFacts(
      (query) => sqlite.prepare(query).all() as Record<string, unknown>[],
      PROJECT_RULES,
    );
  } finally {
    await db.destroy();
  }
}
