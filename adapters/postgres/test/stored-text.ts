// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresPool } from "../src/index";

/**
 * Everything stored for the project, as the app role sees it in the project's transaction: its
 * rows of every `project` table, its wake row, its workspace binding, and its tombstone; only
 * tables holding a row.
 */
export async function storedText(pool: PostgresPool, projectId: string): Promise<string> {
  const session = await pool.connect();
  try {
    await session.query("BEGIN");
    await session.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
    const tables = (
      await session.query(
        `SELECT 'project.' || quote_ident(c.relname) AS name FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'project' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
          ORDER BY c.relname`,
      )
    ).rows as Array<{ name: string }>;
    const stored: Array<{ table: string; rows: unknown[] }> = [];
    for (const table of [
      ...tables.map((t) => t.name),
      "runtime.project_wakeups",
      "runtime.project_bindings",
      "runtime.project_tombstones",
    ]) {
      const { rows } = await session.query(
        `SELECT * FROM ${table} AS t WHERE project_id = $1 ORDER BY t::text`,
        [projectId],
      );
      if (rows.length > 0) stored.push({ table, rows });
    }
    await session.query("COMMIT");
    return JSON.stringify(stored);
  } finally {
    session.release();
  }
}
