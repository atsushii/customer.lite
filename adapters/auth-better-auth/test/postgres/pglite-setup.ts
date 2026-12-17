// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresPool } from "@customer-lite/adapter-postgres";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, inject } from "vitest";
import { setControlPlane } from "../control-plane";
import { postgresControlPlane } from "./control-plane";
import { APP_ROLE } from "./pglite-template";

// The suite on Postgres in `pnpm test` (ADR 0079, decision 26's PGlite tier): one in-memory
// database per test file, loaded from the template that pglite-template.ts migrated as the owner
// role, and used as the app role, as on an installation. PGlite is one session, so statements
// never run concurrently here; the real Postgres run (`pnpm test:postgres`) has a pool of sessions.

const template = inject("pgliteTemplate");
if (!template) throw new Error("no PGlite template: run through vitest.pglite.config.ts");
const database = await PGlite.create({ loadDataDir: new Blob([template]) });
await database.exec(`SET ROLE ${APP_ROLE};`);
afterAll(() => database.close());

/** PGlite's one session as a pool: `connect` hands it out once the previous holder released it. */
let tail: Promise<void> = Promise.resolve();
const pool: PostgresPool = {
  async connect() {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const previous = tail;
    tail = previous.then(() => released);
    await previous;
    return {
      async query(text, params) {
        const result = await database.query(text, params);
        return { rows: result.rows, rowCount: result.affectedRows ?? null };
      },
      release: () => release(),
    };
  },
};

setControlPlane(postgresControlPlane(pool));
