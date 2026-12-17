// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import { noOperatorAlerts, projectCommands, runWake } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { approvalClient } from "@customer-lite/testing-contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresProjectExecutor, migratePostgres, postgresRuntimeMigrations } from "../src";
import { APP_ROLE, openPgliteDatabase, singleSessionPool, type PgliteDatabase } from "./pglite";

// The project store's dialect seam on Postgres (ADR 0079, decision 8), run through the executor on
// the PGlite tier, whose LC_CTYPE is C.UTF-8 rather than C.

describe("countUnsentFrom on Postgres", () => {
  let database: PgliteDatabase;
  beforeAll(async () => {
    database = await openPgliteDatabase();
    await database.asOwner(() =>
      migratePostgres(
        database.db,
        [
          { schema: "runtime", migrations: postgresRuntimeMigrations },
          { schema: "project", migrations: postgresProjectMigrations },
        ],
        1,
        APP_ROLE,
      ),
    );
  });
  afterAll(() => database.close());

  it("folds ASCII letters only, as SQLite's LIKE does, whatever the database's LC_CTYPE", async () => {
    const pool = singleSessionPool(database);
    const executor = createPostgresProjectExecutor({
      pool,
      commands: projectCommands,
      clock: new ManualClock(Date.UTC(2026, 0, 1)),
      ids: randomIdGenerator,
      deliveryQueue: { send: async () => {} },
      operatorAlerts: noOperatorAlerts,
      webhookQueue: { send: async () => {} },
      onWake: (execute) => runWake(execute, () => {}),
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
    const storeFromAddress = async (address: string) => {
      const session = await pool.connect();
      try {
        await session.query("BEGIN");
        await session.query("SELECT set_config('app.project_id', $1, true)", [scope.projectId]);
        await session.query("UPDATE project.messages SET from_address = $1", [address]);
        await session.query("COMMIT");
      } finally {
        session.release();
      }
    };
    const unsentFrom = async (domain: string) =>
      (await executor.execute(scope, "sendingDomainUse", { domain })).unsentMessages;

    // A saved step's domain is lower-cased; a message written before that (#16) keeps its capitals.
    await storeFromAddress("Team@Example.Test");
    expect(await unsentFrom("example.test")).toBe(1);
    // SQLite's LIKE leaves other letters' case alone, so Postgres must as well.
    await storeFromAddress("team@ÉXAMPLE.test");
    expect(await unsentFrom("éxample.test")).toBe(0);
    expect(await unsentFrom("Éxample.test")).toBe(1);
  });
});
