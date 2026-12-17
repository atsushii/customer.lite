// SPDX-License-Identifier: AGPL-3.0-only
import { createServer, type Server } from "node:net";
import { ConfigurationError } from "@customer-lite/composition";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { connectPostgres, migratePostgres } from "@customer-lite/adapter-postgres";
import { startApi, startServices, type RunningApi, type ServiceName } from "../src/services";
import type { Environment } from "../src/environment";
import { run } from "../src/main";
import { SCHEMAS } from "../src/database";
import { openInstallationDatabase, TestServer, type InstallationDatabase } from "./node-postgres";

// `api`'s start on a real Postgres (ADR 0079, decisions 6, 7, 9, 17, and 24): the migrations at
// start, or the wait for them; and each refusal of a database the app role may not run on, naming
// its variable, never its value.

const clock = { now: () => Date.now() };
let server: TestServer;
const running: RunningApi[] = [];

beforeAll(async () => {
  server = await TestServer.open();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((api) => api.close()));
  vi.restoreAllMocks();
});

afterAll(() => server.close());

const environment = (database: InstallationDatabase, migrate = true): Environment => ({
  APP_ORIGIN: "https://app.example.test",
  DATABASE_URL: database.databaseUrl,
  ...(migrate ? { MIGRATION_DATABASE_URL: database.migrationDatabaseUrl } : {}),
});

async function start(env: Environment): Promise<RunningApi> {
  const api = await startApi(env, { clock, port: 0, dashboardDirectory: null });
  running.push(api);
  return api;
}

/** The refusal `work` threw: its variable, with no URL, role, or password in its message. */
async function refusal(work: Promise<unknown>, database: InstallationDatabase) {
  const error = await work.then(
    () => null,
    (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(ConfigurationError);
  const { variable, message } = error as ConfigurationError;
  const host = new URL(database.databaseUrl).hostname;
  for (const secret of [
    database.app.password,
    database.owner.password,
    database.app.name,
    database.owner.name,
    database.name,
    host,
  ]) {
    expect(message).not.toContain(secret);
  }
  return { variable, message };
}

async function schemaVersions(database: InstallationDatabase) {
  const { rows } = await (
    await database.admin()
  ).query(
    "SELECT schema_name, max(version) AS version FROM runtime.schema_versions GROUP BY schema_name ORDER BY schema_name",
  );
  return Object.fromEntries(
    rows.map((r: { schema_name: string; version: number }) => [r.schema_name, r.version]),
  );
}

/**
 * Migrates `database` as an older release left it: one that knew every schema but `project`,
 * which is at version 0 then. Every schema is at its baseline in this release, so an older one
 * has fewer schemas, not fewer versions.
 */
async function migrateAsOlderRelease(database: InstallationDatabase): Promise<void> {
  const owner = await connectPostgres("TEST", database.migrationDatabaseUrl, "read committed");
  try {
    const older = SCHEMAS.filter(({ schema }) => schema !== "project");
    await migratePostgres(owner, older, 0, database.app.name);
  } finally {
    await owner.end();
  }
}

const RELEASE_VERSIONS = Object.fromEntries(
  SCHEMAS.map(({ schema, migrations }) => [schema, migrations.length]),
);

describe("api's start", () => {
  it("applies the migrations as MIGRATION_DATABASE_URL's role, then serves /healthz on its port", async () => {
    const database = await openInstallationDatabase(server);
    const api = await start(environment(database));
    expect(await schemaVersions(database)).toEqual(RELEASE_VERSIONS);
    const response = await fetch(`http://127.0.0.1:${api.port}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok\n");
  });

  it("without MIGRATION_DATABASE_URL runs no migration and waits for the migrate command", async () => {
    const database = await openInstallationDatabase(server);
    vi.spyOn(console, "error").mockImplementation(() => {});
    let started = false;
    const starting = start(environment(database, false)).then((api) => {
      started = true;
      return api;
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(started).toBe(false);

    await run("migrate", environment(database));
    expect(await schemaVersions(database)).toEqual(RELEASE_VERSIONS);
    await starting;
    expect(started).toBe(true);
  });

  it("refuses a database a later release migrated, naming DATABASE_URL", async () => {
    const database = await openInstallationDatabase(server);
    await run("migrate", environment(database));
    await (
      await database.admin()
    ).query(
      "INSERT INTO runtime.schema_versions (schema_name, version, applied_at) VALUES ('control', 9999, 0)",
    );
    const { variable, message } = await refusal(start(environment(database, false)), database);
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(/later release/);
  });
});

describe.each<ServiceName>(["delivery", "scheduler", "tracker"])("%s's start", (service) => {
  it("waits for a schema older than its release, migrating nothing itself, until migrate brings it up", async () => {
    const database = await openInstallationDatabase(server);
    await migrateAsOlderRelease(database);
    const before = await schemaVersions(database);
    vi.spyOn(console, "error").mockImplementation(() => {});
    let started = false;
    // MIGRATION_DATABASE_URL is set: only `api` and `all` apply migrations (decision 9).
    const starting = startServices(environment(database), [service], {
      clock,
      dashboardDirectory: null,
      trackerPort: 0,
    }).then((services) => {
      started = true;
      return services;
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(started).toBe(false);
    expect(await schemaVersions(database)).toEqual(before);

    await run("migrate", environment(database));
    const services = await starting;
    await services.close();
    expect(services.api).toBeNull();
    expect(services.tracker === null).toBe(service !== "tracker");
  });

  it("refuses a schema a later release migrated, naming DATABASE_URL", async () => {
    const database = await openInstallationDatabase(server);
    await run("migrate", environment(database));
    await (
      await database.admin()
    ).query(
      "INSERT INTO runtime.schema_versions (schema_name, version, applied_at) VALUES ('project', 9999, 0)",
    );
    const { variable, message } = await refusal(
      startServices(environment(database), [service], {
        clock,
        dashboardDirectory: null,
        trackerPort: 0,
      }),
      database,
    );
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(/later release/);
  });
});

describe("api refuses to start", () => {
  it.each([
    ["a superuser", "SUPERUSER"],
    ["a role that bypasses row-level security", "BYPASSRLS"],
  ])("as %s, naming DATABASE_URL", async (_, attributes) => {
    const database = await openInstallationDatabase(server);
    await run("migrate", environment(database));
    const role = await server.createRole(attributes);
    const env = { ...environment(database, false), DATABASE_URL: role.urlFor(database.name) };
    const { variable } = await refusal(start(env), database);
    expect(variable).toBe("DATABASE_URL");
  });

  it("as the owner of the tables, naming DATABASE_URL", async () => {
    const database = await openInstallationDatabase(server);
    await run("migrate", environment(database));
    const env = { ...environment(database, false), DATABASE_URL: database.migrationDatabaseUrl };
    const { variable } = await refusal(start(env), database);
    expect(variable).toBe("DATABASE_URL");
  });

  it("on a database whose ctype is not C, naming DATABASE_URL", async () => {
    const database = await openInstallationDatabase(server, "C", "en_US.utf8");
    const { variable, message } = await refusal(start(environment(database)), database);
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(/character classification \(ctype\) is not C/);
  });

  it("on a database whose collation is not C, naming DATABASE_URL", async () => {
    const database = await openInstallationDatabase(server, "en_US.utf8");
    const { variable } = await refusal(start(environment(database)), database);
    expect(variable).toBe("DATABASE_URL");
  });

  it.each([
    ["a view", "CREATE VIEW project.all_customers AS SELECT * FROM project.customers", /is a view/],
    [
      "a SECURITY DEFINER function",
      "CREATE FUNCTION project.count_all() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM project.customers'",
      /SECURITY DEFINER/,
    ],
  ])("with %s in the project schema, naming DATABASE_URL", async (_, statement, problem) => {
    const database = await openInstallationDatabase(server);
    await run("migrate", environment(database));
    // As the owner role, as a migration of the operator's own would.
    const owner = await database.server.adminOn(database.name);
    await owner.query(`SET ROLE ${database.owner.name}`);
    await owner.query(statement);
    const { variable, message } = await refusal(start(environment(database, false)), database);
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(problem);
  });

  it("when MIGRATION_DATABASE_URL names a role that cannot log in, naming it", async () => {
    const database = await openInstallationDatabase(server);
    const url = new URL(database.migrationDatabaseUrl);
    url.password = "not-the-password";
    const env = { ...environment(database), MIGRATION_DATABASE_URL: url.toString() };
    const { variable, message } = await refusal(start(env), database);
    expect(variable).toBe("MIGRATION_DATABASE_URL");
    expect(message).not.toContain("not-the-password");
  });

  it("when MIGRATION_DATABASE_URL names a superuser, naming it, and migrates nothing", async () => {
    const database = await openInstallationDatabase(server);
    const superuser = await server.createRole("SUPERUSER");
    const env = {
      ...environment(database),
      MIGRATION_DATABASE_URL: superuser.urlFor(database.name),
    };
    for (const work of [() => start(env), () => run("migrate", env)]) {
      const { variable, message } = await refusal(work(), database);
      expect(variable).toBe("MIGRATION_DATABASE_URL");
      expect(message).toMatch(/superuser/);
      expect(message).not.toContain(superuser.name);
      expect(message).not.toContain(superuser.password);
    }
    const { rows } = await (
      await database.admin()
    ).query("SELECT to_regnamespace('runtime') IS NULL AS untouched");
    expect(rows).toEqual([{ untouched: true }]);
  });
});

describe("api waiting for the migrations", () => {
  it("refuses a role the migrations gave no access to, rather than waiting for ever", async () => {
    const database = await openInstallationDatabase(server);
    await run("migrate", environment(database));
    const stranger = await server.createRole();
    const env = { ...environment(database, false), DATABASE_URL: stranger.urlFor(database.name) };
    const { variable, message } = await refusal(start(env), database);
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(/gave no access/);
  });
});

describe("a refusal's message", () => {
  it("names no part of the URL when the server refuses the login", async () => {
    const database = await openInstallationDatabase(server);
    const url = new URL(database.databaseUrl);
    url.password = "not-the-password";
    const { variable, message } = await refusal(
      start({ ...environment(database, false), DATABASE_URL: url.toString() }),
      database,
    );
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(/cannot log in/);
  });

  it("names no part of the URL when the database does not exist", async () => {
    const database = await openInstallationDatabase(server);
    const url = new URL(database.databaseUrl);
    url.pathname = "/no_such_database_here";
    const { message } = await refusal(
      start({ ...environment(database, false), DATABASE_URL: url.toString() }),
      database,
    );
    expect(message).toMatch(/does not exist/);
    expect(message).not.toContain("no_such_database_here");
  });
});

describe("api after its own migrations", () => {
  it("refuses a DATABASE_URL whose role is the migrations' owner, naming DATABASE_URL", async () => {
    const database = await openInstallationDatabase(server);
    const env = { ...environment(database), DATABASE_URL: database.migrationDatabaseUrl };
    const { variable, message } = await refusal(start(env), database);
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(/must not be the migration owner/);
  });

  it("refuses a DATABASE_URL on another database than MIGRATION_DATABASE_URL's", async () => {
    const database = await openInstallationDatabase(server);
    const other = await server.createDatabase(database.owner.name);
    const env = { ...environment(database), DATABASE_URL: database.app.urlFor(other) };
    const { variable, message } = await refusal(start(env), database);
    expect(variable).toBe("DATABASE_URL");
    expect(message).toMatch(/must name the same database/);
  });
});

describe("api waiting while another process migrates", () => {
  it("keeps waiting while the runner holds its lock, before it has granted the app role", async () => {
    const database = await openInstallationDatabase(server);
    // A runner part-way: the versions' table is there, the grants are not, and the lock is held.
    const runner = await database.server.adminOn(database.name);
    await runner.query(`SET ROLE ${database.owner.name}`);
    await runner.query("SELECT pg_advisory_lock(17260, 1)");
    await runner.query("CREATE SCHEMA runtime");
    await runner.query(
      "CREATE TABLE runtime.schema_versions (schema_name TEXT NOT NULL, version INTEGER NOT NULL, applied_at BIGINT NOT NULL, PRIMARY KEY (schema_name, version))",
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    let settled = false;
    const starting = start(environment(database, false)).finally(() => (settled = true));
    starting.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(settled).toBe(false);

    // The runner's own migrations wait on the lock, which passes to them as it is let go.
    const migrating = run("migrate", environment(database));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await runner.query("SELECT pg_advisory_unlock(17260, 1)");
    await migrating;
    await starting;
  });
});

/** A server listening on a port the system picked, on every address, as the services listen. */
async function holdPort(): Promise<{ server: Server; port: number }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return { server, port: (server.address() as { port: number }).port };
}

const free = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

describe("all with the tracker's port taken", () => {
  it("refuses to start, and stops api, which already listened", async () => {
    const database = await openInstallationDatabase(server);
    const taken = await holdPort();
    const apiPort = await holdPort();
    await free(apiPort.server);
    try {
      const error = await startServices(environment(database), ["api", "tracker"], {
        clock,
        dashboardDirectory: null,
        port: apiPort.port,
        trackerPort: taken.port,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect((error as { code?: string }).code).toBe("EADDRINUSE");
      // api's port is free again: listening on it succeeds.
      const again = createServer();
      await new Promise<void>((resolve, reject) => {
        again.once("error", reject);
        again.listen(apiPort.port, resolve);
      });
      await free(again);
    } finally {
      await free(taken.server);
    }
  });
});
