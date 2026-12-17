// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkAppDatabase } from "../src/index";
import { APP_ROLE, openPgliteDatabase, type PgliteDatabase } from "./pglite";

describe("the PGlite harness", () => {
  let database: PgliteDatabase;
  beforeEach(async () => {
    database = await openPgliteDatabase();
  });
  afterEach(() => database.close());

  it("runs as a role that is neither a superuser nor BYPASSRLS, from a superuser login", async () => {
    const { rows } = await database.db.query(
      "SELECT current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(rows).toEqual([{ role: APP_ROLE, rolsuper: false, rolbypassrls: false }]);
    // Its login is PGlite's superuser, which `checkAppDatabase` refuses: a session can RESET ROLE.
    await expect(checkAppDatabase(database.db)).rejects.toThrow(/login is a superuser/);
  });

  it("applies row-level security to the app role", async () => {
    await database.asOwner(async () => {
      await database.db.exec(`
        CREATE SCHEMA project;
        GRANT USAGE ON SCHEMA project TO ${APP_ROLE};
        CREATE TABLE project.notes (project_id TEXT NOT NULL, body TEXT NOT NULL);
        ALTER TABLE project.notes ENABLE ROW LEVEL SECURITY;
        ALTER TABLE project.notes FORCE ROW LEVEL SECURITY;
        CREATE POLICY notes_project ON project.notes FOR ALL
          USING (project_id = current_setting('app.project_id', true))
          WITH CHECK (project_id = current_setting('app.project_id', true));
        GRANT SELECT, INSERT ON project.notes TO ${APP_ROLE};
      `);
    });
    const { db } = database;
    const asProject = <T>(projectId: string, sqlText: string) =>
      db.transaction(async (tx) => {
        await tx.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
        return (await tx.query<T>(sqlText)).rows;
      });
    await asProject("p1", "INSERT INTO project.notes VALUES ('p1', 'mine')");
    await expect(
      asProject("p1", "INSERT INTO project.notes VALUES ('p2', 'theirs')"),
    ).rejects.toThrow(/row-level security/);
    expect(await asProject("p1", "SELECT body FROM project.notes")).toEqual([{ body: "mine" }]);
    expect(await asProject("p2", "SELECT body FROM project.notes")).toEqual([]);
    expect((await db.query("SELECT body FROM project.notes")).rows).toEqual([]);
  });
});
