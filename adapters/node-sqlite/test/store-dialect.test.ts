// SPDX-License-Identifier: AGPL-3.0-only
import {
  createProjectTx,
  postgresStoreDialect,
  sqliteStoreDialect,
  type DB,
  type StoreDialect,
} from "@customer-lite/adapter-sql";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { noOperatorAlerts, projectCommands, runWake } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { approvalClient } from "@customer-lite/testing-contracts";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createNodeSqliteExecutor, nodeSqliteDialect } from "../src";

// The project store's dialect seam (ADR 0079, decision 8): what the store reads on SQLite, and the
// SQL that createProjectTx sends with each dialect value, recorded from a driver that runs nothing.

describe("countUnsentFrom on node-sqlite", () => {
  it("counts a message whose sender's domain is stored in another case", async () => {
    const databases: DatabaseSync[] = [];
    const executor = createNodeSqliteExecutor({
      commands: projectCommands,
      clock: new ManualClock(Date.UTC(2026, 0, 1)),
      ids: randomIdGenerator,
      deliveryQueue: { send: async () => {} },
      operatorAlerts: noOperatorAlerts,
      webhookQueue: { send: async () => {} },
      onWake: (execute) => runWake(execute, () => {}),
      openDatabase: () => {
        const database = new DatabaseSync(":memory:");
        databases.push(database);
        return database;
      },
    });
    const scope = scopeForTest("wsp_1", "prj_1");
    await executor.execute(scope, "replaceSenderReplica", {
      version: 1,
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: ["example.test"],
      workspaceState: "open",
    });
    await executor.execute(scope, "upsertWorkflow", {
      by: { kind: "project_key", id: "key_test" },
      id: "welcome",
      name: "Welcome",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [
          { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hi" },
        ],
      },
    });
    await approvalClient({ executor, ids: randomIdGenerator }, scope).activate("welcome");
    await executor.execute(scope, "upsertCustomer", { id: "ada", email: "ada@example.test" });
    await executor.execute(scope, "ingestEvent", { customerId: "ada", name: "signup" });
    // A saved step's domain is lower-cased; a message written before that (#16) keeps its capitals.
    databases[0]!.exec("UPDATE messages SET from_address = 'Team@Example.Test'");
    expect(
      await executor.execute(scope, "sendingDomainUse", { domain: "example.test" }),
    ).toMatchObject({ unsentMessages: 1 });
    // LIKE folds ASCII letters only, which Postgres's dialect matches.
    databases[0]!.exec("UPDATE messages SET from_address = 'team@ÉXAMPLE.test'");
    expect(
      await executor.execute(scope, "sendingDomainUse", { domain: "éxample.test" }),
    ).toMatchObject({ unsentMessages: 0 });
  });
});

const recording = (target: "sqlite" | "postgres") => {
  const sent: string[] = [];
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => (target === "sqlite" ? new SqliteAdapter() : new PostgresAdapter()),
      createDriver: () => new DummyDriver(),
      createIntrospector: (k) =>
        target === "sqlite" ? new SqliteIntrospector(k) : new PostgresIntrospector(k),
      createQueryCompiler: () =>
        target === "sqlite" ? new SqliteQueryCompiler() : new PostgresQueryCompiler(),
    },
    log: (event) => {
      if (event.level === "query") sent.push(event.query.sql);
    },
  });
  return { db, sent };
};

const sentBy = async (
  target: "sqlite" | "postgres",
  dialect: StoreDialect,
  read: (tx: ReturnType<typeof createProjectTx>) => Promise<unknown>,
) => {
  const { db, sent } = recording(target);
  await read(createProjectTx(db, dialect, "prj_1", () => 0));
  return sent.join("\n");
};

describe("the project store's dialect values", () => {
  it("name the index on SQLite and on Postgres leave the hint out", async () => {
    const count = (tx: ReturnType<typeof createProjectTx>) => tx.messages.countPausedToRelease();
    expect(await sentBy("sqlite", sqliteStoreDialect, count)).toContain(
      "INDEXED BY messages_waiting",
    );
    expect(await sentBy("postgres", postgresStoreDialect, count)).not.toContain("INDEXED BY");
  });

  it("match a sender's domain in any case with LIKE on SQLite and ILIKE on Postgres", async () => {
    const count = (tx: ReturnType<typeof createProjectTx>) =>
      tx.messages.countUnsentFrom("example.test");
    expect(await sentBy("sqlite", sqliteStoreDialect, count)).toMatch(/from_address LIKE \?/);
    expect(await sentBy("postgres", postgresStoreDialect, count)).toMatch(
      /from_address COLLATE "C" ILIKE \$\d+/,
    );
  });

  it("check for a table on SQLite", async () => {
    const database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE customers (id TEXT)");
    const db = new Kysely<DB>({ dialect: nodeSqliteDialect(database) });
    expect(await sqliteStoreDialect.tableExists(db, "customers")).toBe(true);
    expect(await sqliteStoreDialect.tableExists(db, "events")).toBe(false);
  });

  it("check for a table on Postgres through the catalog, never sqlite_master", async () => {
    const { db, sent } = recording("postgres");
    expect(await postgresStoreDialect.tableExists(db, "customers")).toBe(false);
    expect(sent.join("\n")).toMatch(/to_regclass\(\$1\)/);
    expect(sent.join("\n")).not.toContain("sqlite_master");
  });
});
