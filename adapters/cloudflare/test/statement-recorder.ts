// SPDX-License-Identifier: AGPL-3.0-only

// The SQL a D1 store sends, recorded at the binding (ADR 0079, decision 14): what X1's trial must
// leave unchanged apart from formatting when a store moves to shared statements.

/** One statement as D1 received it: its text and the values bound to it. */
export interface SentStatement {
  sql: string;
  params: unknown[];
}

/** One call on the binding: a batch of statements, or one statement run on its own. */
export interface SentCall {
  call: "batch" | "all" | "first" | "run" | "raw";
  statements: SentStatement[];
}

interface RecordedStatement {
  readonly sent: SentStatement;
  readonly inner: D1PreparedStatement;
}

const recorded = new WeakMap<object, RecordedStatement>();

/**
 * `db` with every statement it is sent recorded in `calls`, in order. Statements are recorded
 * when they run, as D1 runs them, not when they are prepared.
 */
export function recordStatements(db: D1Database): { db: D1Database; calls: SentCall[] } {
  const calls: SentCall[] = [];
  const wrap = (sent: SentStatement, inner: D1PreparedStatement): D1PreparedStatement => {
    const once = (call: SentCall["call"]) => calls.push({ call, statements: [sent] });
    const statement = {
      bind: (...params: unknown[]) => wrap({ sql: sent.sql, params }, inner.bind(...params)),
      all: () => (once("all"), inner.all()),
      first: (column?: string) => (once("first"), column ? inner.first(column) : inner.first()),
      run: () => (once("run"), inner.run()),
      raw: () => (once("raw"), inner.raw()),
    } as unknown as D1PreparedStatement;
    recorded.set(statement, { sent, inner });
    return statement;
  };
  const unwrap = (statement: D1PreparedStatement) => {
    const entry = recorded.get(statement);
    if (entry === undefined) throw new Error("a statement not prepared on the recorder was sent");
    return entry;
  };
  const recorder = {
    prepare: (sql: string) => wrap({ sql, params: [] }, db.prepare(sql)),
    batch: (statements: D1PreparedStatement[]) => {
      const entries = statements.map(unwrap);
      calls.push({ call: "batch", statements: entries.map((e) => e.sent) });
      return db.batch(entries.map((e) => e.inner));
    },
    exec: () => {
      throw new Error("the recorder does not record exec");
    },
  } as unknown as D1Database;
  return { db: recorder, calls };
}

type Token = string;

/**
 * A statement as a list of tokens, with everything that is formatting taken out: whitespace,
 * comments, the case of keywords and names, identifier quotes, and how parameters are written (`?`, `?3`).
 * Each placeholder becomes the value bound to it, numbered as SQLite numbers them, so a value
 * moved to another parameter is a change, and a numbered placeholder used twice reads the same as
 * two placeholders bound to one value. String literals are kept as written.
 */
export function normalizeStatement({ sql, params }: SentStatement): Token[] {
  const tokens: Token[] = [];
  let largest = 0;
  const pattern =
    /\s+|--[^\n]*|'(?:[^']|'')*'|"((?:[^"]|"")*)"|\?(\d*)|([A-Za-z_][A-Za-z0-9_]*)|(\d+)|(<>|<=|>=|!=|\|\||.)/gy;
  while (pattern.lastIndex < sql.length) {
    const at = pattern.lastIndex;
    const match = pattern.exec(sql);
    if (match === null) throw new Error(`cannot read the statement at ${at}: ${sql}`);
    const [text, quoted, placeholder, word, number, symbol] = match;
    if (/^\s+$/.test(text) || text.startsWith("--")) continue;
    if (text.startsWith("'")) tokens.push(text);
    else if (quoted !== undefined) tokens.push(quoted.replaceAll('""', '"').toLowerCase());
    else if (placeholder !== undefined) {
      // As SQLite numbers them: `?` is one past the largest number assigned so far.
      const index = placeholder === "" ? largest : Number(placeholder) - 1;
      largest = Math.max(largest, index + 1);
      if (index >= params.length) throw new Error(`no value is bound to ${text} in: ${sql}`);
      tokens.push(`<${JSON.stringify(params[index])}>`);
    } else tokens.push((word ?? number ?? symbol ?? text).toLowerCase());
  }
  return tokens;
}

/** The calls with each statement normalized, as one line of tokens each, for comparing. */
export function normalizeCalls(calls: readonly SentCall[]) {
  return calls.map(({ call, statements }) => ({
    call,
    statements: statements.map((s) => normalizeStatement(s).join(" ")),
  }));
}
