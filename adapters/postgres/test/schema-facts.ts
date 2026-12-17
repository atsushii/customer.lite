// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresSession } from "../src/index";
import { normalizeExpression } from "../src/project-isolation";

// The schema-parity test's readers (ADR 0079, decision 9), for the `project`
// schema against the SQLite store and the `control` schema against D1. Each
// side's schema becomes a sorted list of facts in one vocabulary, so the two
// compare as lists:
// - a table and each column, by type class, nullability, and default;
// - the primary key, with the `seq` rule of decision 5;
// - every index the schema declares: unique, partial, or plain, by its key and
//   condition, and by name unless a table's UNIQUE constraint made it;
// - each trigger, by name and table (decision 8).
//
// A SQLite `INTEGER PRIMARY KEY` is the rowid, numbered by SQLite when an insert
// leaves it out, so its Postgres twin is an identity column. Any other primary-key
// column is not null on Postgres, which SQLite does not require.

/** What a schema's comparison allows beyond decision 6's mirrored types, each entry reviewed. */
export interface ParityRules {
  /** Tables keyed by one identity `seq` on SQLite, whose Postgres key is `(project_id, seq)`. */
  readonly seqTables: readonly string[];
  /**
   * Defaults written as different expressions with the same meaning on each side, by
   * `table.column`. Any other expression default must match word for word.
   */
  readonly equivalentDefaults: Readonly<Record<string, { sqlite: string; postgres: string }>>;
  /**
   * Columns whose Postgres type is not decision 6's mirror of SQLite's, by `table.column`: the
   * Postgres type, and the default Postgres gives the column where SQLite has none.
   */
  readonly declaredColumns: Readonly<Record<string, { type: string; default?: string }>>;
}

type Row = Record<string, unknown>;

/** The SQLite database's facts, read from a database its migrations built. */
export function sqliteSchemaFacts(all: (query: string) => Row[], rules: ParityRules): string[] {
  const facts: string[] = [];
  const tables = all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'",
  ) as { name: string }[];
  for (const { name: table } of tables) {
    facts.push(`table ${table}`);
    const columns = all(`SELECT * FROM pragma_table_info('${table}')`) as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }[];
    const key = columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
    // `INTEGER PRIMARY KEY` is the rowid: never null, though not declared NOT NULL.
    const rowid = key.length === 1 && key[0]!.type.toUpperCase() === "INTEGER" ? key[0]!.name : "";
    for (const column of columns) {
      const declared = rules.declaredColumns[`${table}.${column.name}`];
      facts.push(
        columnFact(
          table,
          column.name,
          declared ? `declared ${declared.type}` : sqliteTypeClass(column.type),
          column.notnull === 0 && column.pk === 0,
          declared?.default !== undefined && column.dflt_value === null
            ? `<declared ${declared.default}>`
            : defaultOf(table, column.name, column.dflt_value, "sqlite", rules),
          column.name === rowid,
        ),
      );
    }
    const keyColumns = key.map((c) => c.name);
    facts.push(
      primaryKeyFact(
        table,
        rules.seqTables.includes(table) && keyColumns.join() === "seq"
          ? ["project_id", "seq"]
          : keyColumns,
      ),
    );
    const indexes = all(`SELECT name, "unique", origin FROM pragma_index_list('${table}')`) as {
      name: string;
      unique: number;
      origin: string;
    }[];
    for (const index of indexes) {
      if (index.origin === "pk") continue;
      if (index.origin === "u") {
        const keyNames = (
          all(`SELECT name FROM pragma_index_info('${index.name}') ORDER BY seqno`) as {
            name: string;
          }[]
        ).map((c) => c.name);
        facts.push(indexFact(table, null, true, keyNames, null));
        continue;
      }
      const [{ sql: definition }] = all(
        `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = '${index.name}'`,
      ) as [{ sql: string }];
      const parsed = parseSqliteIndex(definition);
      facts.push(indexFact(table, index.name, index.unique === 1, parsed.key, parsed.where));
    }
  }
  const triggers = all("SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'") as {
    name: string;
    tbl_name: string;
  }[];
  for (const { name, tbl_name } of triggers) facts.push(triggerFact(tbl_name, name));
  return facts.sort();
}

/** The facts of the Postgres schema `schema`, read from Postgres's catalog. */
export async function postgresSchemaFacts(
  db: PostgresSession,
  schema: string,
  rules: ParityRules,
): Promise<string[]> {
  const facts: string[] = [];
  const columns = (
    await db.query(
      `SELECT c.relname AS table, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type,
         NOT a.attnotnull AS nullable, a.attidentity <> '' AS identity,
         pg_get_expr(d.adbin, d.adrelid) AS default
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
       WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')`,
      [schema],
    )
  ).rows as {
    table: string;
    column: string;
    type: string;
    nullable: boolean;
    identity: boolean;
    default: string | null;
  }[];
  for (const table of new Set(columns.map((c) => c.table))) facts.push(`table ${table}`);
  for (const c of columns) {
    const declared = rules.declaredColumns[`${c.table}.${c.column}`];
    facts.push(
      columnFact(
        c.table,
        c.column,
        declared?.type === c.type ? `declared ${c.type}` : postgresTypeClass(c.type),
        c.nullable,
        declared?.default !== undefined && c.default === declared.default
          ? `<declared ${declared.default}>`
          : defaultOf(c.table, c.column, c.default, "postgres", rules),
        c.identity,
      ),
    );
  }
  const indexes = (
    await db.query(
      `SELECT t.relname AS table, i.relname AS name, x.indisunique AS unique,
         x.indisprimary AS primary, con.contype = 'u' AS constraint_unique,
         ARRAY(SELECT pg_get_indexdef(x.indexrelid, k, true)
               FROM generate_series(1, x.indnkeyatts) AS k ORDER BY k) AS key,
         pg_get_expr(x.indpred, x.indrelid, true) AS where
       FROM pg_index x
       JOIN pg_class i ON i.oid = x.indexrelid
       JOIN pg_class t ON t.oid = x.indrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       LEFT JOIN pg_constraint con ON con.conindid = x.indexrelid AND con.contype = 'u'
       WHERE n.nspname = $1`,
      [schema],
    )
  ).rows as {
    table: string;
    name: string;
    unique: boolean;
    primary: boolean;
    constraint_unique: boolean | null;
    key: string[];
    where: string | null;
  }[];
  for (const index of indexes) {
    if (index.primary) facts.push(primaryKeyFact(index.table, index.key));
    else if (index.constraint_unique)
      facts.push(indexFact(index.table, null, true, index.key, null));
    else facts.push(indexFact(index.table, index.name, index.unique, index.key, index.where));
  }
  const triggers = (
    await db.query(
      `SELECT c.relname AS table, t.tgname AS name
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND NOT t.tgisinternal`,
      [schema],
    )
  ).rows as { table: string; name: string }[];
  for (const { table, name } of triggers) facts.push(triggerFact(table, name));
  return facts.sort();
}

/** What the two lists hold apart, one line per fact; empty when the schemas agree. */
export function parityDifferences(
  sqlite: readonly string[],
  postgres: readonly string[],
): string[] {
  const inPostgres = new Set(postgres);
  const inSqlite = new Set(sqlite);
  return [
    ...sqlite.filter((fact) => !inPostgres.has(fact)).map((fact) => `only on SQLite: ${fact}`),
    ...postgres.filter((fact) => !inSqlite.has(fact)).map((fact) => `only on Postgres: ${fact}`),
  ];
}

function columnFact(
  table: string,
  column: string,
  type: string,
  nullable: boolean,
  defaultValue: string | null,
  identity: boolean,
): string {
  return [
    `column ${table}.${column} ${type}`,
    nullable ? "null" : "not null",
    identity ? "identity" : `default ${defaultValue ?? "none"}`,
  ].join(" ");
}

function primaryKeyFact(table: string, key: readonly string[]): string {
  return `primary key ${table} (${key.map(normalizeExpression).join(", ")})`;
}

function indexFact(
  table: string,
  name: string | null,
  unique: boolean,
  key: readonly string[],
  where: string | null,
): string {
  return [
    unique ? "unique index" : "index",
    name ?? "(constraint)",
    `on ${table} (${key.map(normalizeExpression).join(", ")})`,
    ...(where === null ? [] : [`where ${normalizeExpression(where)}`]),
  ].join(" ");
}

function triggerFact(table: string, name: string): string {
  return `trigger ${name} on ${table}`;
}

function sqliteTypeClass(declared: string): string {
  const type = declared.toUpperCase();
  if (type === "INTEGER") return "integer";
  if (type === "TEXT") return "text";
  if (type === "REAL") return "real";
  return `sqlite:${declared}`;
}

// Decision 6: BIGINT for integers and times, SMALLINT for 0 or 1, TEXT, DOUBLE PRECISION.
function postgresTypeClass(type: string): string {
  if (type === "bigint" || type === "smallint") return "integer";
  if (type === "text") return "text";
  if (type === "double precision") return "real";
  return `postgres:${type}`;
}

function defaultOf(
  table: string,
  column: string,
  value: string | null,
  side: "sqlite" | "postgres",
  rules: ParityRules,
): string | null {
  if (value === null) return null;
  const equivalent = rules.equivalentDefaults[`${table}.${column}`];
  if (equivalent && normalizeExpression(equivalent[side]) === normalizeExpression(value))
    return `<the declared ${table}.${column}>`;
  // A literal: Postgres writes `'x'::text` and `'-1'::bigint`; SQLite `'x'` and `-1`.
  const literal = /^'(-?\d+(?:\.\d+)?)'::[a-z ]+$|^(-?\d+(?:\.\d+)?)$/.exec(value);
  if (literal) return literal[1] ?? literal[2]!;
  const text = /^('(?:[^']|'')*')(?:::text)?$/.exec(value);
  if (text) return text[1]!;
  return `${side}:${value}`;
}

/**
 * An index key, an index's condition, or a policy's expression, without the spacing, casts, and
 * parentheses Postgres adds, and with `x = ANY (ARRAY[…])` read back as the `x IN (…)` it came from.
 */

/** A `CREATE [UNIQUE] INDEX name ON table (key) [WHERE condition]` statement's key and condition. */
function parseSqliteIndex(definition: string): { key: string[]; where: string | null } {
  const open = definition.indexOf("(");
  let depth = 0;
  let close = -1;
  for (let i = open; i < definition.length; i += 1) {
    if (definition[i] === "(") depth += 1;
    if (definition[i] === ")") depth -= 1;
    if (depth === 0) {
      close = i;
      break;
    }
  }
  const key: string[] = [];
  let part = "";
  depth = 0;
  for (const char of definition.slice(open + 1, close)) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      key.push(part.trim());
      part = "";
    } else part += char;
  }
  key.push(part.trim());
  const rest = definition.slice(close + 1).trim();
  const where = /^WHERE\s+([\s\S]+)$/i.exec(rest);
  return { key, where: where ? where[1]!.trim() : null };
}
