// SPDX-License-Identifier: AGPL-3.0-only
import type pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { checkAppDatabase, checkMigrationRole, connectPostgres } from "../src/index";
import { TestServer, type TestRole } from "./real-postgres";

// The start refusals of ADR 0079, decision 7: each names the problem, never the URL.
describe("checkAppDatabase on a real Postgres", () => {
  let server: TestServer;
  let app: pg.Client | undefined;
  beforeAll(async () => {
    server = await TestServer.open();
  });
  afterEach(async () => {
    await app?.end();
    app = undefined;
  });
  afterAll(() => server.close());

  /** Connects as `role` to `database` the way the app does, from a URL. */
  async function check(role: TestRole, database: string): Promise<string | undefined> {
    const url = role.urlFor(database);
    app = await connectPostgres("DATABASE_URL", url, "read committed");
    try {
      await checkAppDatabase(app);
      return undefined;
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain(url);
      expect(message).not.toContain(role.name);
      expect(message).not.toContain(role.password);
      return message;
    }
  }

  /** Makes `login`'s sessions start as `role` (`ALTER ROLE … SET role`), and shows they do. */
  async function startingAs(login: TestRole, role: TestRole, database: string) {
    await server.admin.query(`GRANT ${role.name} TO ${login.name}`);
    await server.admin.query(`ALTER ROLE ${login.name} SET role = ${role.name}`);
    const session = await connectPostgres("DATABASE_URL", login.urlFor(database), "read committed");
    try {
      const { rows } = await session.query("SELECT session_user AS login, current_user AS role");
      expect(rows).toEqual([{ login: login.name, role: role.name }]);
    } finally {
      await session.end();
    }
  }

  /** Every way a role can be a member of another: each still lets it reach the other's powers. */
  const MEMBERSHIPS = [
    ["may SET ROLE to it", ""],
    ["inherits it but may not SET ROLE to it", "WITH SET FALSE, INHERIT TRUE"],
    ["may SET ROLE to it but does not inherit it", "WITH SET TRUE, INHERIT FALSE"],
  ] as const;

  /** A database whose `project` tables belong to `owner`. */
  async function databaseWithProjectTables(owner: string, locale?: string, ctype?: string) {
    const database = await server.createDatabase(owner, locale, ctype);
    const admin = await server.adminOn(database);
    await admin.query(`
      CREATE SCHEMA project AUTHORIZATION ${owner};
      CREATE TABLE project.notes (project_id TEXT NOT NULL);
      ALTER TABLE project.notes OWNER TO ${owner};
    `);
    return database;
  }

  it("accepts a plain role on a C database whose project tables another role owns", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    expect(await check(role, await databaseWithProjectTables(owner.name))).toBeUndefined();
  });

  it("refuses a superuser", async () => {
    const owner = await server.createRole();
    const role = await server.createRole("SUPERUSER");
    expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(/superuser/);
  });

  it("refuses a BYPASSRLS role", async () => {
    const owner = await server.createRole();
    const role = await server.createRole("BYPASSRLS");
    expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(/BYPASSRLS/);
  });

  it("refuses the role that owns the project tables", async () => {
    const role = await server.createRole();
    expect(await check(role, await databaseWithProjectTables(role.name))).toMatch(
      /owns the project tables/,
    );
  });

  it("refuses a superuser whose sessions start as the app role", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    const superuser = await server.createRole("SUPERUSER");
    const database = await databaseWithProjectTables(owner.name);
    await startingAs(superuser, role, database);
    expect(await check(superuser, database)).toMatch(/superuser/);
  });

  it.each(MEMBERSHIPS)("refuses a member of a superuser role that %s", async (_, options) => {
    const owner = await server.createRole();
    const role = await server.createRole();
    const superuser = await server.createRole("SUPERUSER");
    await server.admin.query(`GRANT ${superuser.name} TO ${role.name} ${options}`);
    expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(/superuser/);
  });

  it("refuses a BYPASSRLS login whose sessions start as the app role", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    const login = await server.createRole("BYPASSRLS");
    const database = await databaseWithProjectTables(owner.name);
    await startingAs(login, role, database);
    expect(await check(login, database)).toMatch(/BYPASSRLS/);
  });

  it.each(MEMBERSHIPS)("refuses a member of a BYPASSRLS role that %s", async (_, options) => {
    const owner = await server.createRole();
    const role = await server.createRole();
    const bypassing = await server.createRole("BYPASSRLS");
    await server.admin.query(`GRANT ${bypassing.name} TO ${role.name} ${options}`);
    expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(/BYPASSRLS/);
  });

  it("refuses the project tables' owner whose sessions start as the app role", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    const database = await databaseWithProjectTables(owner.name);
    await startingAs(owner, role, database);
    expect(await check(owner, database)).toMatch(/owns the project tables/);
  });

  it.each(MEMBERSHIPS)(
    "refuses a member of the project tables' owner that %s",
    async (_, options) => {
      const owner = await server.createRole();
      const role = await server.createRole();
      await server.admin.query(`GRANT ${owner.name} TO ${role.name} ${options}`);
      expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(
        /owns the project tables/,
      );
    },
  );

  it.each([
    ["has REPLICATION", "REPLICATION", false],
    ["is a member of a REPLICATION role", "", true],
  ])("refuses a login that %s, which reads every row's changes", async (_, attributes, member) => {
    const owner = await server.createRole();
    const role = await server.createRole(attributes);
    if (member) {
      const replicating = await server.createRole("REPLICATION");
      await server.admin.query(`GRANT ${replicating.name} TO ${role.name}`);
    }
    expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(/REPLICATION/);
  });

  it("refuses a login that owns the project schema, though not its tables", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    const database = await databaseWithProjectTables(owner.name);
    const admin = await server.adminOn(database);
    await admin.query(`ALTER SCHEMA project OWNER TO ${role.name}`);
    expect(await check(role, database)).toMatch(/owns the project/);
  });

  it("accepts a member of a predefined role that reaches neither files nor rows", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    await server.admin.query(`GRANT pg_read_all_stats TO ${role.name}`);
    expect(await check(role, await databaseWithProjectTables(owner.name))).toBeUndefined();
  });

  // pg_create_subscription needs CREATE on the database, which the app role has not (ADR 0079,
  // amendment of 2026-12-13).
  it("accepts a member of pg_create_subscription", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    await server.admin.query(`GRANT pg_create_subscription TO ${role.name}`);
    expect(await check(role, await databaseWithProjectTables(owner.name))).toBeUndefined();
  });

  it("refuses a member of a server-file role through a group role", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    const group = await server.createRole();
    await server.admin.query(`GRANT pg_read_server_files TO ${group.name}`);
    await server.admin.query(`GRANT ${group.name} TO ${role.name}`);
    expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(
      /server's files/,
    );
  });

  it.each(["pg_read_server_files", "pg_write_server_files", "pg_execute_server_program"])(
    "refuses a member of %s, which reaches the server's files and programs",
    async (serverRole) => {
      const owner = await server.createRole();
      const role = await server.createRole();
      await server.admin.query(`GRANT ${serverRole} TO ${role.name}`);
      expect(await check(role, await databaseWithProjectTables(owner.name))).toMatch(
        /server's files/,
      );
    },
  );

  it("refuses a database whose collation is not C", async () => {
    const owner = await server.createRole();
    const role = await server.createRole();
    expect(await check(role, await databaseWithProjectTables(owner.name, "en_US.utf8"))).toMatch(
      /collation/,
    );
  });

  it("refuses a database whose collation is C but whose ctype is not", async () => {
    // lower() and ILIKE fold case by the ctype: past ASCII, unlike SQLite's.
    const owner = await server.createRole();
    const role = await server.createRole();
    expect(
      await check(role, await databaseWithProjectTables(owner.name, "C", "en_US.utf8")),
    ).toMatch(/character classification \(ctype\) is not C/);
  });

  describe("checkMigrationRole", () => {
    /** Connects as `role` the way the migrations do, from a URL; the refusal's message, if any. */
    async function checkMigration(role: TestRole, database: string) {
      const url = role.urlFor(database);
      app = await connectPostgres("MIGRATION_DATABASE_URL", url, "read committed");
      try {
        await checkMigrationRole(app);
        return undefined;
      } catch (error) {
        const message = (error as Error).message;
        expect(message).not.toContain(url);
        expect(message).not.toContain(role.name);
        expect(message).not.toContain(role.password);
        return message;
      }
    }

    it("accepts the database's owner", async () => {
      const owner = await server.createRole();
      expect(await checkMigration(owner, await server.createDatabase(owner.name))).toBeUndefined();
    });

    it("refuses a superuser", async () => {
      const owner = await server.createRole();
      const superuser = await server.createRole("SUPERUSER");
      expect(await checkMigration(superuser, await server.createDatabase(owner.name))).toMatch(
        /superuser/,
      );
    });

    it("refuses a superuser whose sessions start as the owner", async () => {
      // The login, not the role it starts as, is what the password opens: it can RESET ROLE.
      const owner = await server.createRole();
      const superuser = await server.createRole("SUPERUSER");
      await server.admin.query(`ALTER ROLE ${superuser.name} SET role = ${owner.name}`);
      const database = await server.createDatabase(owner.name);
      const session = await connectPostgres(
        "MIGRATION_DATABASE_URL",
        superuser.urlFor(database),
        "read committed",
      );
      try {
        const { rows } = await session.query("SELECT session_user AS login, current_user AS role");
        expect(rows).toEqual([{ login: superuser.name, role: owner.name }]);
      } finally {
        await session.end();
      }
      expect(await checkMigration(superuser, database)).toMatch(/superuser/);
    });

    it("refuses a login that has REPLICATION", async () => {
      const owner = await server.createRole("REPLICATION");
      expect(await checkMigration(owner, await server.createDatabase(owner.name))).toMatch(
        /REPLICATION/,
      );
    });

    it.each(["pg_read_server_files", "pg_write_server_files", "pg_execute_server_program"])(
      "refuses a member of %s, which reaches the server's files and programs",
      async (serverRole) => {
        const owner = await server.createRole();
        await server.admin.query(`GRANT ${serverRole} TO ${owner.name}`);
        expect(await checkMigration(owner, await server.createDatabase(owner.name))).toMatch(
          /server's files/,
        );
      },
    );

    // Some managed providers give it to the logins they create; the owner already owns every
    // table a subscription would write into (ADR 0079, amendment of 2026-12-16).
    it.each([
      ["directly", false],
      ["through a group role", true],
    ])("accepts an owner that is a member of pg_create_subscription %s", async (_, viaGroup) => {
      const owner = await server.createRole();
      let member = owner;
      if (viaGroup) {
        member = await server.createRole();
        await server.admin.query(`GRANT ${member.name} TO ${owner.name}`);
      }
      await server.admin.query(`GRANT pg_create_subscription TO ${member.name}`);
      expect(await checkMigration(owner, await server.createDatabase(owner.name))).toBeUndefined();
    });

    // Without SET it still inherits the superuser's objects, such as its SECURITY DEFINER
    // functions; without INHERIT it can still SET ROLE to it.
    it.each(MEMBERSHIPS)("refuses a member of a superuser role that %s", async (_, options) => {
      const superuser = await server.createRole("SUPERUSER");
      const owner = await server.createRole();
      await server.admin.query(`GRANT ${superuser.name} TO ${owner.name} ${options}`);
      expect(await checkMigration(owner, await server.createDatabase(owner.name))).toMatch(
        /superuser/,
      );
    });
  });

  it("reads int8 as a number, and refuses one past 2^53", async () => {
    const role = await server.createRole();
    app = await connectPostgres("DATABASE_URL", role.urlFor("postgres"), "read committed");
    expect((await app.query("SELECT 9007199254740991::int8 AS n")).rows).toEqual([
      { n: Number.MAX_SAFE_INTEGER },
    ]);
    await expect(app.query("SELECT 9007199254740992::int8 AS n")).rejects.toThrow(RangeError);
    expect((await app.query("SELECT 1::int8 AS n")).rows).toEqual([{ n: 1 }]);
  });
});
