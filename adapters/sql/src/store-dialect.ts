// SPDX-License-Identifier: AGPL-3.0-only
import { sql, type Expression, type Kysely, type RawBuilder } from "kysely";

// What the shared SQL writes differently on SQLite and on Postgres (ADR 0079, decisions 8 and 14):
// the project store's and the control-plane stores'. Only differences a test has shown belong
// here; a new one joins in the pull request whose Postgres test fails on it.

export interface StoreDialect {
  /** The hint after a table name that makes the planner read `index`, or nothing. */
  indexHint(index: string): RawBuilder<unknown>;
  /** The operator matching a `LIKE` pattern with ASCII letters in any case. */
  readonly caseInsensitiveLike: RawBuilder<unknown>;
  /** Whether the store holds table `name`. */
  tableExists<T>(db: Kysely<T>, name: string): Promise<boolean>;
  /** A JSON object of `fields`, as text. Each field's value must be text: Postgres casts it so. */
  jsonObjectOfText(
    fields: ReadonlyArray<readonly [string, Expression<unknown>]>,
  ): RawBuilder<string>;
  /**
   * True, as Better Auth's boolean columns store it and as a condition that always holds: `1` on
   * SQLite, which has no boolean type, `true` on Postgres.
   */
  readonly booleanTrue: RawBuilder<unknown>;
  /**
   * A JSON object of one field, `name`, as text: the JSON boolean `true` where `flag`, an integer,
   * is 1, and `false` otherwise.
   */
  jsonObjectOfFlag(name: string, flag: Expression<unknown>): RawBuilder<string>;
  /** The elements of `array`, a JSON array of text, as a table whose one column is `value`. */
  jsonTextElements(array: Expression<unknown>): RawBuilder<unknown>;
  /**
   * `column` of the existing row, in an upsert's `DO UPDATE … WHERE` on `table`: Postgres reads
   * the bare name as ambiguous with `excluded`'s, so it is qualified there.
   */
  conflictingRowColumn(table: string, column: string): RawBuilder<unknown>;
  /** The text at `key` of `json`, a JSON object stored as text; null when it has none. */
  jsonTextField(json: Expression<unknown>, key: string): RawBuilder<unknown>;
  /** `condition` as an integer column's value: 1 where it holds, 0 where it does not. */
  integerOf(condition: Expression<unknown>): RawBuilder<unknown>;
  /** `value`, text or null, bound where nothing else gives the parameter a type, as in `IS NULL`. */
  nullableText(value: string | null): RawBuilder<unknown>;
  /**
   * `value`, an integer or null, bound where nothing else gives the parameter a type, as in a
   * `SELECT` list or `IS NULL`.
   */
  integerParameter(value: number | null): RawBuilder<unknown>;
  /** Whether `left` equals `right`, two nulls counting as equal. */
  isNotDistinctFrom(left: Expression<unknown>, right: Expression<unknown>): RawBuilder<unknown>;
  /** The larger of two values, neither of them null. */
  greatest(left: Expression<unknown>, right: Expression<unknown>): RawBuilder<unknown>;
  /** The smaller of two values, neither of them null. */
  least(left: Expression<unknown>, right: Expression<unknown>): RawBuilder<unknown>;
  /** The elements of `array`, a JSON array of integers, as a table whose one column is `value`. */
  jsonIntegerElements(array: Expression<unknown>): RawBuilder<unknown>;
  /** 32 random lowercase hex digits, as `IdGenerator` makes an ID's: SQLite's `randomblob(16)` in hex. */
  readonly randomHex: RawBuilder<string>;
}

const jsonFields = (
  fields: ReadonlyArray<readonly [string, Expression<unknown>]>,
  value: (expression: Expression<unknown>) => RawBuilder<unknown> | Expression<unknown>,
) => sql.join(fields.map(([name, expression]) => sql`${sql.lit(name)}, ${value(expression)}`));

/** SQLite's: `INDEXED BY`, whose missing index is an error rather than a scan, and `LIKE`, which ignores ASCII case. */
export const sqliteStoreDialect: StoreDialect = {
  indexHint: (index) => sql`INDEXED BY ${sql.raw(index)}`,
  caseInsensitiveLike: sql`LIKE`,
  async tableExists(db, name) {
    const { rows } =
      await sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${name}`.execute(db);
    return rows.length > 0;
  },
  jsonObjectOfText: (fields) => sql<string>`json_object(${jsonFields(fields, (e) => e)})`,
  booleanTrue: sql`1`,
  jsonObjectOfFlag: (name, flag) =>
    sql<string>`json_object(${sql.lit(name)}, json(CASE ${flag} WHEN 1 THEN 'true' ELSE 'false' END))`,
  jsonTextElements: (array) => sql`json_each(${array})`,
  conflictingRowColumn: (_table, column) => sql.ref(column),
  jsonTextField: (json, key) => sql`json_extract(${json}, ${sql.lit(`$.${key}`)})`,
  integerOf: (condition) => sql`(${condition})`,
  nullableText: (value) => sql`${value}`,
  integerParameter: (value) => sql`${value}`,
  isNotDistinctFrom: (left, right) => sql`${left} IS ${right}`,
  greatest: (left, right) => sql`MAX(${left}, ${right})`,
  least: (left, right) => sql`MIN(${left}, ${right})`,
  jsonIntegerElements: (array) => sql`json_each(${array})`,
  randomHex: sql<string>`lower(hex(randomblob(16)))`,
};

/**
 * Postgres's: no index hint; `ILIKE` under the `C` collation, which folds ASCII letters only, as
 * SQLite's `LIKE` does, whatever the database's `LC_CTYPE`; and a table (plain or partitioned)
 * found on the search path.
 */
export const postgresStoreDialect: StoreDialect = {
  indexHint: () => sql``,
  caseInsensitiveLike: sql`COLLATE "C" ILIKE`,
  async tableExists(db, name) {
    const { rows } = await sql<{ present: boolean }>`SELECT EXISTS (
        SELECT 1 FROM pg_class WHERE oid = to_regclass(${name}) AND relkind IN ('r', 'p')
      ) AS present`.execute(db);
    return rows[0]?.present === true;
  },
  // A parameter's type is unknown inside `json_build_object`, so each field is cast to text.
  jsonObjectOfText: (fields) =>
    sql<string>`CAST(json_build_object(${jsonFields(fields, (e) => sql`CAST(${e} AS text)`)}) AS text)`,
  booleanTrue: sql`true`,
  jsonObjectOfFlag: (name, flag) =>
    sql<string>`CAST(json_build_object(${sql.lit(name)}, ${flag} = 1) AS text)`,
  // A parameter's type is unknown, so the array is cast to JSON.
  jsonTextElements: (array) => sql`json_array_elements_text(CAST(${array} AS json))`,
  conflictingRowColumn: (table, column) => sql.ref(`${table}.${column}`),
  jsonTextField: (json, key) => sql`(CAST(${json} AS json) ->> ${sql.lit(key)})`,
  // A boolean is not assigned to an integer column, but casts to one.
  integerOf: (condition) => sql`CAST((${condition}) AS integer)`,
  // Nothing else gives a parameter compared only with NULL a type.
  nullableText: (value) => sql`CAST(${value} AS text)`,
  // A parameter in a `SELECT` list is text, which an `INSERT … SELECT` does not assign to bigint,
  // and one compared only with `NULL` has no type.
  integerParameter: (value) => sql`CAST(${value} AS bigint)`,
  isNotDistinctFrom: (left, right) => sql`${left} IS NOT DISTINCT FROM ${right}`,
  // SQLite's two-argument MAX and MIN are aggregates on Postgres.
  greatest: (left, right) => sql`GREATEST(${left}, ${right})`,
  least: (left, right) => sql`LEAST(${left}, ${right})`,
  // A JSON array's elements are text, which Postgres does not compare with a bigint.
  jsonIntegerElements: (array) =>
    sql`(SELECT CAST(value AS bigint) AS value FROM json_array_elements_text(CAST(${array} AS json))) AS elements`,
  // As the `control` schema's default sending-domain ID: no extension needed.
  randomHex: sql<string>`substr(encode(sha256((gen_random_uuid()::text || gen_random_uuid()::text)::bytea), 'hex'), 1, 32)`,
};
