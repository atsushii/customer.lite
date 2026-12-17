// SPDX-License-Identifier: AGPL-3.0-only
import { PGlite } from "@electric-sql/pglite";
import { inject } from "vitest";
import type { PostgresPool } from "../src/index";

/**
 * The PGlite tier's database (ADR 0079, decision 26): one in-memory Postgres,
 * used as the app role, which is neither a superuser nor `BYPASSRLS`, so
 * row-level security applies as it does on a real installation. Migrations
 * run as the owner role, as `MIGRATION_DATABASE_URL`'s role does.
 */
export interface PgliteDatabase {
  /** The session, as the app role. */
  readonly db: PGlite;
  /** Runs `fn` on the same session as the owner role, then returns to the app role. */
  asOwner<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export const OWNER_ROLE = "customer_lite_owner";
export const APP_ROLE = "customer_lite_app";

/** Opens a new database from the template that `pglite-template.ts` made, which has both roles. */
export async function openPgliteDatabase(): Promise<PgliteDatabase> {
  const template = inject("pgliteTemplate");
  if (!template)
    throw new Error("no PGlite template: run through adapters/postgres's vitest config");
  const db = await PGlite.create({ loadDataDir: new Blob([template]) });
  // PGlite runs as its bootstrap superuser. SET ROLE changes the role that
  // privileges and row-level security are checked against.
  await db.exec(`SET ROLE ${APP_ROLE};`);
  return {
    db,
    async asOwner(fn) {
      await db.exec(`RESET ROLE; SET ROLE ${OWNER_ROLE};`);
      try {
        return await fn();
      } finally {
        await db.exec(`RESET ROLE; SET ROLE ${APP_ROLE};`);
      }
    },
    close: () => db.close(),
  };
}

/**
 * A pool of PGlite's one session, as the app role: `connect` hands it out once the previous
 * holder released it, so transactions never interleave on it. Writes report the rows they changed
 * as `rowCount`, as `pg` does.
 */
export function singleSessionPool(database: PgliteDatabase): PostgresPool {
  let tail: Promise<void> = Promise.resolve();
  return {
    async connect() {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const previous = tail;
      tail = previous.then(() => released);
      await previous;
      return {
        async query(text, params) {
          const result = await database.db.query(text, params);
          return { rows: result.rows, rowCount: result.affectedRows ?? null };
        },
        release: () => release(),
      };
    },
  };
}
