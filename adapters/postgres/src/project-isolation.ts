// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresSession } from "./session";

// Decision 7 of ADR 0079 as the catalog shows it: what keeps a project's rows from every other
// project's on one database. The parity test asserts it after every migration, and `apps/node`
// refuses to start while it finds a problem, so a later migration cannot add a table without it.

const PROJECT_SCOPE = "project_id = current_setting('app.project_id', true)";

/** The relation kinds row-level security does not bind, which the `project` schema may not hold. */
const UNBOUND_RELATIONS: Readonly<Record<string, string>> = {
  v: "a view",
  m: "a materialized view",
  f: "a foreign table",
};

/**
 * Where the `project` schema breaks decision 7: every table holds `project_id
 * NOT NULL`, leads every index with it, has row-level security enabled and
 * forced, and has exactly one policy, a permissive `FOR ALL` one for every role
 * with both `USING` and `WITH CHECK` on the project's setting. Nothing in it reads
 * the tables past row-level security: no view, materialized view, or foreign
 * table, and no `SECURITY DEFINER` function, which runs as its owner. Empty when
 * none.
 */
export async function projectIsolationProblems(db: PostgresSession): Promise<string[]> {
  const problems: string[] = [];
  const tables = (
    await db.query(
      `SELECT c.oid, c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
         (SELECT NOT a.attnotnull FROM pg_attribute a
          WHERE a.attrelid = c.oid AND a.attname = 'project_id' AND NOT a.attisdropped) AS nullable
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'project' AND c.relkind IN ('r', 'p')`,
    )
  ).rows as {
    oid: number;
    table: string;
    enabled: boolean;
    forced: boolean;
    nullable: boolean | null;
  }[];
  const policies = (
    await db.query(
      `SELECT tablename AS table, policyname AS name, permissive, roles::text[] AS roles, cmd,
         qual, with_check FROM pg_policies WHERE schemaname = 'project'`,
    )
  ).rows as {
    table: string;
    name: string;
    permissive: string;
    roles: string[];
    cmd: string;
    qual: string | null;
    with_check: string | null;
  }[];
  const indexes = (
    await db.query(
      `SELECT t.relname AS table, i.relname AS name, pg_get_indexdef(x.indexrelid, 1, true) AS first
       FROM pg_index x
       JOIN pg_class i ON i.oid = x.indexrelid
       JOIN pg_class t ON t.oid = x.indrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = 'project'`,
    )
  ).rows as { table: string; name: string; first: string }[];
  for (const t of tables) {
    if (t.nullable === null) problems.push(`${t.table} has no project_id`);
    else if (t.nullable) problems.push(`${t.table}.project_id is nullable`);
    if (!t.enabled) problems.push(`${t.table} does not enable row-level security`);
    if (!t.forced) problems.push(`${t.table} does not force row-level security`);
    const own = policies.filter((p) => p.table === t.table);
    if (own.length !== 1) {
      problems.push(`${t.table} has ${String(own.length)} policies, not one`);
      continue;
    }
    const [policy] = own as [(typeof own)[number]];
    if (policy.cmd !== "ALL")
      problems.push(`${t.table}'s policy is FOR ${policy.cmd}, not FOR ALL`);
    if (policy.permissive !== "PERMISSIVE") problems.push(`${t.table}'s policy is restrictive`);
    if (policy.roles.join() !== "public") problems.push(`${t.table}'s policy names roles`);
    if (normalizeExpression(policy.qual) !== normalizeExpression(PROJECT_SCOPE))
      problems.push(`${t.table}'s policy USING is not the project's: ${String(policy.qual)}`);
    if (normalizeExpression(policy.with_check) !== normalizeExpression(PROJECT_SCOPE))
      problems.push(
        `${t.table}'s policy WITH CHECK is not the project's: ${String(policy.with_check)}`,
      );
  }
  for (const index of indexes) {
    if (index.first !== "project_id")
      problems.push(`${index.table}'s index ${index.name} does not lead with project_id`);
  }
  const unbound = (
    await db.query(
      `SELECT c.relname AS name, c.relkind AS kind
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'project' AND c.relkind IN ('v', 'm', 'f')`,
    )
  ).rows as { name: string; kind: string }[];
  for (const { name, kind } of unbound)
    problems.push(`${name} is ${UNBOUND_RELATIONS[kind]!}, which row-level security does not bind`);
  const definers = (
    await db.query(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'project' AND p.prosecdef`,
    )
  ).rows as { name: string }[];
  for (const { name } of definers)
    problems.push(`${name} is a SECURITY DEFINER function, which runs as its owner`);
  return problems.sort();
}

/**
 * A catalog expression in one spelling: casts, spaces, quotes, and case dropped, `= ANY (ARRAY[…])`
 * read as `IN (…)`, and the outer parentheses removed, so two spellings of one expression compare
 * equal.
 */
export function normalizeExpression(expression: string | null): string {
  if (expression === null) return "";
  let text = expression
    .replace(/::[a-z ]+?(?=[\s),\]]|$)/gi, "")
    .replace(/\s+|"/g, "")
    .toLowerCase()
    .replace(/\((\w+)=any\(array\[([^\]]*)\]\)\)/g, "$1in($2)")
    .replace(/(\w+)=any\(array\[([^\]]*)\]\)/g, "$1in($2)");
  while (text.startsWith("(") && text.endsWith(")") && balanced(text.slice(1, -1)))
    text = text.slice(1, -1);
  return text;
}

function balanced(text: string): boolean {
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}
