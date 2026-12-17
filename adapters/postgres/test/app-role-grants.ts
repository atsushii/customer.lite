// SPDX-License-Identifier: AGPL-3.0-only
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  migratePostgres,
  postgresControlMigrations,
  postgresRuntimeMigrations,
  type PostgresSession,
  type SchemaMigrations,
} from "../src/index";

/** An empty database, with a session of its owner and one of the app role. */
export interface GrantsDatabase {
  /** The migration owner's session, which owns the database. */
  readonly owner: PostgresSession;
  /** A session of `appRole`, which is neither a superuser, `BYPASSRLS`, nor the owner. */
  readonly app: PostgresSession;
  readonly appRole: string;
  close(): Promise<void>;
}

const schemas: SchemaMigrations[] = [
  { schema: "runtime", migrations: postgresRuntimeMigrations },
  { schema: "control", migrations: postgresControlMigrations },
  { schema: "project", migrations: postgresProjectMigrations },
];

/**
 * The app role's grants (ADR 0079, decision 7): `migratePostgres` gives it the data grants on
 * every table of `runtime`, `control`, and `project`, and only reads on `runtime.schema_versions`;
 * it can change no schema. On the PGlite tier and on a real Postgres alike.
 */
export function describeAppRoleGrants(open: () => Promise<GrantsDatabase>): void {
  describe("the app role's grants", () => {
    let database: GrantsDatabase;
    beforeAll(async () => {
      database = await open();
      await migratePostgres(database.owner, schemas, 1, database.appRole);
    });
    afterAll(() => database.close());

    const app = async (text: string, params?: unknown[]) =>
      (await database.app.query(text, params)).rows;
    // One transaction of the app role, in the project `projectId`.
    const asProject = async (projectId: string, statements: string[]) => {
      await database.app.query("BEGIN");
      try {
        await database.app.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
        let rows: unknown[] = [];
        for (const statement of statements) rows = (await database.app.query(statement)).rows;
        await database.app.query("COMMIT");
        return rows;
      } catch (error) {
        await database.app.query("ROLLBACK");
        throw error;
      }
    };

    it("reads and writes the control tables", async () => {
      await app(
        "INSERT INTO control.users (id, name, email, email_verified, updated_at) VALUES ('u1', 'U', 'u1@example.test', true, now())",
      );
      await app(
        "INSERT INTO control.workspaces (id, created_at, created_by) VALUES ('w1', 1, 'u1')",
      );
      await app("UPDATE control.workspaces SET name = 'W' WHERE id = 'w1'");
      expect(await app("SELECT name, send_approval_required FROM control.workspaces")).toEqual([
        { name: "W", send_approval_required: 0 },
      ]);
      expect(await app("SELECT email_verified FROM control.users")).toEqual([
        { email_verified: true },
      ]);
      await app(
        "INSERT INTO control.provisioning_alerts (workspace_id, condition, occurred_at) VALUES ('w1', 'c', 1)",
      );
      await app("DELETE FROM control.provisioning_alerts");
    });

    it("reads and writes the runtime tables", async () => {
      expect(
        await app(
          "INSERT INTO runtime.jobs (queue, body, visible_at, enqueued_at) VALUES ('deliveries', '{}', 1, 1) RETURNING id",
        ),
      ).toEqual([{ id: 1 }]);
      await app("INSERT INTO runtime.project_wakeups (project_id, next_at) VALUES ('p1', 5)");
      await app("UPDATE runtime.project_wakeups SET next_at = 6 WHERE project_id = 'p1'");
      await app("INSERT INTO runtime.project_tombstones (project_id, purged_at) VALUES ('p2', 1)");
      await app(
        "INSERT INTO runtime.provisioning_pacing (region, interval_ms, recent_calls) VALUES ('r', 1000, '[]')",
      );
      await app("DELETE FROM runtime.jobs");
      expect(await app("SELECT project_id, next_at FROM runtime.project_wakeups")).toEqual([
        { project_id: "p1", next_at: 6 },
      ]);
    });

    it("reads and writes the project tables, in its project only", async () => {
      expect(
        await asProject("p1", [
          "INSERT INTO project.outbox (project_id, job, created_at) VALUES ('p1', '{}', 1) RETURNING seq",
        ]),
      ).toEqual([{ seq: 1 }]);
      await asProject("p1", ["DELETE FROM project.outbox"]);
      await expect(
        asProject("p1", [
          "INSERT INTO project.outbox (project_id, job, created_at) VALUES ('p2', '{}', 1)",
        ]),
      ).rejects.toThrow(/row-level security/);
    });

    it("reads the schema versions, and cannot change them", async () => {
      expect(
        await app("SELECT schema_name, version FROM runtime.schema_versions ORDER BY 1"),
      ).toEqual([
        { schema_name: "control", version: 1 },
        { schema_name: "project", version: 1 },
        { schema_name: "runtime", version: 1 },
      ]);
      for (const statement of [
        "INSERT INTO runtime.schema_versions VALUES ('control', 2, 1)",
        "UPDATE runtime.schema_versions SET version = 9",
        "DELETE FROM runtime.schema_versions",
      ]) {
        await expect(app(statement)).rejects.toThrow(/permission denied for table schema_versions/);
      }
    });

    it("cannot change any schema", async () => {
      for (const schema of ["control", "runtime", "project", "public"]) {
        await expect(app(`CREATE TABLE ${schema}.notes (body TEXT)`)).rejects.toThrow(
          /permission denied for schema/,
        );
      }
      await expect(app("CREATE SCHEMA notes")).rejects.toThrow(/permission denied for database/);
      for (const statement of [
        "ALTER TABLE control.workspaces ADD COLUMN note TEXT",
        "DROP TABLE runtime.jobs",
        "ALTER TABLE project.customers NO FORCE ROW LEVEL SECURITY",
        "CREATE INDEX notes ON control.workspaces (name)",
      ]) {
        await expect(app(statement)).rejects.toThrow(/must be owner/);
      }
      await expect(app("TRUNCATE project.customers")).rejects.toThrow(/permission denied/);
    });

    it("refuses to grant to the owner itself, or to a name that is not a plain role name", async () => {
      const current = (
        (await database.owner.query("SELECT current_user AS name")).rows[0] as { name: string }
      ).name;
      await expect(migratePostgres(database.owner, schemas, 2, current)).rejects.toThrow(
        "The app role must not be the migration owner",
      );
      await expect(
        migratePostgres(database.owner, schemas, 2, 'app"; DROP TABLE x; --'),
      ).rejects.toThrow("The app role's name must be");
      // Names SQL reads as other than one existing role: every role, or a built-in one.
      for (const name of [
        "public",
        "current_user",
        "session_user",
        "current_role",
        "nobody_here",
      ]) {
        await expect(migratePostgres(database.owner, schemas, 2, name)).rejects.toThrow(
          "The app role does not exist",
        );
      }
      await expect(migratePostgres(database.owner, schemas, 2, "pg_read_all_data")).rejects.toThrow(
        "The app role's name must be",
      );
      const grantees = (
        await database.owner.query(
          "SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_schema = 'control' AND grantee <> current_user",
        )
      ).rows;
      expect(grantees).toEqual([{ grantee: database.appRole }]);
    });
    it("gets the data grants on the tables later migrations add", async () => {
      await migratePostgres(
        database.owner,
        [
          {
            schema: "control",
            migrations: [...postgresControlMigrations, ["CREATE TABLE control.later (id TEXT)"]],
          },
        ],
        2,
        database.appRole,
      );
      await app("INSERT INTO control.later VALUES ('x')");
      // Default privileges: a table the owner adds outside the runner, too.
      await database.owner.query("CREATE TABLE runtime.later (id TEXT)");
      await app("INSERT INTO runtime.later VALUES ('x')");
      expect(await app("SELECT id FROM runtime.later")).toEqual([{ id: "x" }]);
    });
  });
}
