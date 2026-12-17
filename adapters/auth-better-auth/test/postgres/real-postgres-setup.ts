// SPDX-License-Identifier: AGPL-3.0-only
import {
  connectPostgres,
  migratePostgres,
  postgresClientConfig,
  postgresControlMigrations,
} from "@customer-lite/adapter-postgres";
import pg from "pg";
import { afterAll } from "vitest";
import { setControlPlane } from "../control-plane";
import { postgresControlPlane } from "./control-plane";
import { setRealPool } from "./real-pool";

// The suite on a real Postgres in `pnpm test:postgres` (ADR 0079, decision 26): per test file, a
// database of its own on TEST_DATABASE_URL's disposable server, migrated as an owner role, and a
// pool of an app role's sessions that default to SERIALIZABLE, as the control plane's do on an
// installation.

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set");

const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
const name = (kind: string) => `a1test_${kind}_${hex(6)}`;
const admin = await connectPostgres("TEST_DATABASE_URL", url, "read committed");
const password = hex(16);
const [owner, app, database] = [name("owner"), name("app"), name("db")];
await admin.query(`CREATE ROLE ${owner} LOGIN PASSWORD '${password}'`);
await admin.query(`CREATE ROLE ${app} LOGIN PASSWORD '${password}'`);
await admin.query(
  `CREATE DATABASE ${database} OWNER ${owner} TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C'`,
);

const urlOf = (role: string) => {
  const roleUrl = new URL(url);
  roleUrl.username = role;
  roleUrl.password = password;
  roleUrl.pathname = `/${database}`;
  return roleUrl.toString();
};

const migrator = await connectPostgres("MIGRATION_DATABASE_URL", urlOf(owner), "read committed");
try {
  await migratePostgres(
    migrator,
    [{ schema: "control", migrations: postgresControlMigrations }],
    1,
    app,
  );
} finally {
  await migrator.end();
}

const pool = new pg.Pool({
  ...postgresClientConfig("DATABASE_URL", urlOf(app), "serializable"),
  max: 4,
});
setRealPool(pool);
setControlPlane(postgresControlPlane(pool));

afterAll(async () => {
  await pool.end();
  // The pool's end resolves before its sessions have closed: a session the drop below terminated
  // would raise its FATAL with nothing listening, so wait until the server shows none.
  for (let tries = 0; tries < 100; tries += 1) {
    const { rows } = await admin.query<{ open: string }>(
      "SELECT count(*) AS open FROM pg_stat_activity WHERE datname = $1",
      [database],
    );
    if (Number(rows[0]!.open) === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await admin.query(`DROP ROLE IF EXISTS ${owner}`);
  await admin.query(`DROP ROLE IF EXISTS ${app}`);
  await admin.end();
});
