// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migratePostgres, postgresControlMigrations } from "../src/index";
import { APP_ROLE, openPgliteDatabase, type PgliteDatabase } from "./pglite";

// The parity test does not compare CHECK constraints (ADR 0079, decision 9), and those of
// `sending_domains` were written for Postgres by hand: the same rows must be accepted or refused
// on D1's schema and on `control` alike.
const D1_MIGRATIONS = new URL("../../cloudflare/migrations/control/", import.meta.url);

const columns =
  "(id, workspace_id, domain, status, managed_by, ownership_token, removal_reason, waiting_reason, mail_from_domain)";
interface DomainRow {
  status: string;
  managed_by: string;
  ownership_token: string | null;
  removal_reason: string | null;
  waiting_reason: string | null;
  mail_from_domain: string | null;
}
const runtime = (overrides: Partial<DomainRow>): (string | null)[] => {
  const row: DomainRow = {
    status: "pending_ownership",
    managed_by: "runtime",
    ownership_token: "t",
    removal_reason: null,
    waiting_reason: null,
    mail_from_domain: "mail.example.test",
    ...overrides,
  };
  return [
    row.status,
    row.managed_by,
    row.ownership_token,
    row.removal_reason,
    row.waiting_reason,
    row.mail_from_domain,
  ];
};

const cases: [string, (string | null)[]][] = [
  ["a runtime row", runtime({})],
  [
    "an operator row",
    runtime({
      status: "verified",
      managed_by: "operator",
      ownership_token: null,
      mail_from_domain: null,
    }),
  ],
  [
    "an operator row being provisioned",
    runtime({
      status: "provisioning",
      managed_by: "operator",
      ownership_token: null,
      mail_from_domain: null,
    }),
  ],
  ["a runtime row without a token", runtime({ ownership_token: null })],
  ["a runtime row without a MAIL FROM domain", runtime({ mail_from_domain: null })],
  ["a MAIL FROM domain of two labels", runtime({ mail_from_domain: "a.b.example.test" })],
  ["a MAIL FROM domain of another domain", runtime({ mail_from_domain: "mail.example.org" })],
  ["a MAIL FROM domain that is the domain", runtime({ mail_from_domain: "example.test" })],
  ["a MAIL FROM domain glued to the domain", runtime({ mail_from_domain: "mailexample.test" })],
  ["a removing row with its reason", runtime({ status: "removing", removal_reason: "removed" })],
  ["a removing row without a reason", runtime({ status: "removing" })],
  ["a reason on a row not removing", runtime({ removal_reason: "removed" })],
  ["a waiting reason while pending ownership", runtime({ waiting_reason: "no_plan" })],
  [
    "a waiting reason on a verified row",
    runtime({ status: "verified", waiting_reason: "no_plan" }),
  ],
  ["an unknown status", runtime({ status: "lost" })],
];

describe("the control schema's CHECK constraints", () => {
  let sqlite: DatabaseSync;
  let postgres: PgliteDatabase;
  beforeAll(async () => {
    sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    for (const file of readdirSync(D1_MIGRATIONS)
      .filter((f) => f.endsWith(".sql"))
      .sort())
      sqlite.exec(readFileSync(new URL(file, D1_MIGRATIONS), "utf8"));
    postgres = await openPgliteDatabase();
    await postgres.asOwner(async () => {
      await migratePostgres(
        postgres.db,
        [{ schema: "control", migrations: postgresControlMigrations }],
        1,
        APP_ROLE,
      );
      // Rows are inserted without their workspace: only the CHECKs are under test.
      await postgres.db.exec(
        "ALTER TABLE control.sending_domains DROP CONSTRAINT sending_domains_workspace_id_fkey",
      );
    });
  });
  afterAll(async () => {
    sqlite.close();
    await postgres.close();
  });

  it.each(cases)("accepts or refuses %s alike", async (_, values) => {
    const id = `sdm_${String(Math.random()).slice(2)}`;
    const params = [id, id, "example.test", ...values];
    let onD1 = true;
    try {
      sqlite
        .prepare(`INSERT INTO sending_domains ${columns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(...params);
    } catch {
      onD1 = false;
    }
    const onPostgres = await postgres
      .asOwner(() =>
        postgres.db.query(
          `INSERT INTO control.sending_domains ${columns} VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          params,
        ),
      )
      .then(
        () => true,
        () => false,
      );
    expect(onPostgres).toBe(onD1);
  });

  it("covers both outcomes", () => {
    // The table holds rows D1 accepts and rows it refuses, so neither side passes vacuously.
    const accepted = (values: (string | null)[]) => {
      try {
        sqlite
          .prepare(`INSERT INTO sending_domains ${columns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(
            `sdm_${String(Math.random()).slice(2)}`,
            `w${String(Math.random())}`,
            "example.test",
            ...values,
          );
        return true;
      } catch {
        return false;
      }
    };
    const outcomes = new Set(cases.map(([, values]) => accepted(values)));
    expect(outcomes).toEqual(new Set([true, false]));
  });
});
