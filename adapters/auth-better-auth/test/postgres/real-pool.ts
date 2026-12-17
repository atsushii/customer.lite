// SPDX-License-Identifier: AGPL-3.0-only
import type pg from "pg";

// The real Postgres run's pool (real-postgres-setup.ts), for the tests that drive its sessions.

let current: pg.Pool | undefined;

export function setRealPool(pool: pg.Pool): void {
  current = pool;
}

export function realPool(): pg.Pool {
  if (current === undefined)
    throw new Error("no real Postgres pool: run through pnpm test:postgres");
  return current;
}
