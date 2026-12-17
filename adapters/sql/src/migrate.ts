// SPDX-License-Identifier: AGPL-3.0-only
import { sql, type Kysely } from "kysely";
import { sqliteMigrations, type DB } from "./schema";

/**
 * Applies pending SQLite migrations, up to schema version `target` (the latest by
 * default; tests stop earlier to write data under an old schema). Runs inside the
 * target's own transaction (the DO calls it from blockConcurrencyWhile and a
 * storage transaction).
 */
export async function migrateSqlite(
  db: Kysely<DB>,
  now: number,
  target: number = sqliteMigrations.length,
): Promise<number> {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`.execute(
    db,
  );
  const row = await db
    .selectFrom("schema_migrations")
    .select((eb) => eb.fn.max("version").as("version"))
    .executeTakeFirst();
  const current = Number(row?.version ?? 0);
  for (let version = current + 1; version <= target; version += 1) {
    for (const step of sqliteMigrations[version - 1]!) {
      if (typeof step === "string") await sql.raw(step).execute(db);
      else await step(db);
    }
    await db.insertInto("schema_migrations").values({ version, applied_at: now }).execute();
  }
  return Math.max(current, target);
}
