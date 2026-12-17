// SPDX-License-Identifier: AGPL-3.0-only
import type { TransactionIsolation } from "./connection";
import type { PostgresSession } from "./session";

/** The oldest server this release supports (ADR 0079, decision 24), as `server_version_num`. */
const OLDEST_SERVER_VERSION = 170_000;

/** What the session's login holds, through itself or any role it is a member of. */
interface LoginPrivileges {
  superuser: boolean;
  bypassRls: boolean;
  /** `REPLICATION`, which reads every database's changes, rows of every project included. */
  replication: boolean;
  /** Membership of `pg_read_server_files`, `pg_write_server_files`, or `pg_execute_server_program`. */
  serverFiles: boolean;
}

/**
 * What the session's login (`session_user`) holds, itself and every role it is a member of
 * together. The login, not the role it runs as (`current_user`): a login whose sessions start as
 * another role (`ALTER ROLE … SET role`) can return to its own, and a member of a role can become
 * it or, granted without `SET`, still inherits its privileges and objects. The server-file roles
 * read and write files and run programs on the server as its operating-system user.
 */
async function loginPrivileges(db: PostgresSession): Promise<LoginPrivileges> {
  return (
    await db.query(
      `SELECT bool_or(rolsuper) AS superuser, bool_or(rolbypassrls) AS "bypassRls",
              bool_or(rolreplication) AS replication,
              bool_or(rolname IN ('pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program')) AS "serverFiles"
       FROM pg_roles WHERE pg_has_role(session_user, oid, 'MEMBER')`,
    )
  ).rows[0] as LoginPrivileges;
}

/** Where the guide says how to find and revoke a membership start refuses. */
const REVOKE_GUIDE = '(docs/self-hosting-docker.md, "Your own Postgres")';

/**
 * The start refusals of ADR 0079 (decisions 6, 7, and 24), run on the app's own
 * connection: the server is Postgres 17 or later, row-level security must bind
 * its role, and text must order, compare, and fold case as in SQLite. Each error
 * names the problem, never the connection's URL or role.
 */
export async function checkAppDatabase(db: PostgresSession): Promise<void> {
  await checkAppServer(db);
  await checkNotProjectOwner(db);
}

/**
 * The refusals of `checkAppDatabase` that need no migrated schema: the server's version, a login
 * row-level security does not bind or that reaches the server's files, and the database's text.
 * A service runs them before it migrates or waits, so it leaves a database it refuses untouched.
 */
export async function checkAppServer(db: PostgresSession): Promise<void> {
  const { version } = (
    await db.query("SELECT current_setting('server_version_num')::integer AS version")
  ).rows[0] as { version: number };
  if (version < OLDEST_SERVER_VERSION) {
    throw new Error(
      "The database server is older than Postgres 17, the oldest this release supports.",
    );
  }
  const login = await loginPrivileges(db);
  if (login.superuser) {
    throw new Error(
      `The database login is a superuser, or a member of one, which row-level security does not bind: connect as the app role, without that attribute or membership ${REVOKE_GUIDE}.`,
    );
  }
  if (login.bypassRls) {
    throw new Error(
      `The database login has BYPASSRLS, or is a member of a role that has it, so row-level security does not bind it: connect as the app role, without that attribute or membership ${REVOKE_GUIDE}.`,
    );
  }
  if (login.replication) {
    throw new Error(
      `The database login has REPLICATION, or is a member of a role that has it, which reads every database's changes past row-level security: connect as the app role, without that attribute or membership ${REVOKE_GUIDE}.`,
    );
  }
  if (login.serverFiles) {
    throw new Error(
      `The database login is a member of pg_read_server_files, pg_write_server_files, or pg_execute_server_program, which reach the server's files and programs: connect as the app role, without that membership ${REVOKE_GUIDE}.`,
    );
  }

  const database = (
    await db.query(
      "SELECT datlocprovider AS provider, datcollate AS collate, datctype AS ctype, datlocale AS locale FROM pg_database WHERE datname = current_database()",
    )
  ).rows[0] as { provider: string; collate: string; ctype: string; locale: string | null };
  const isC =
    (database.provider === "c" && database.collate === "C") ||
    (database.provider === "b" && database.locale === "C");
  if (!isC) {
    throw new Error(
      "The database's collation is not C, so text would order and compare differently from SQLite: create the database with LOCALE 'C'.",
    );
  }
  // lower() and ILIKE fold case by the ctype: a libc ctype other than C folds letters past ASCII,
  // which SQLite's do not. The builtin provider's C locale folds as C does.
  if (database.provider === "c" && database.ctype !== "C") {
    throw new Error(
      "The database's character classification (ctype) is not C, so lower() and ILIKE would fold case differently from SQLite: create the database with LOCALE 'C'.",
    );
  }
}

/**
 * The refusal of `checkAppDatabase` that looks at the project tables, run once they are there: a
 * login that owns them or their schema, or is a member of their owner, can turn row-level security
 * off or replace the tables, whatever
 * role its sessions start as (`loginPrivileges`).
 */
export async function checkNotProjectOwner(db: PostgresSession): Promise<void> {
  const { owns } = (
    await db.query(
      `SELECT EXISTS (
         SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'project' AND c.relkind IN ('r', 'p')
           AND (pg_has_role(session_user, c.relowner, 'MEMBER')
             OR pg_has_role(session_user, n.nspowner, 'MEMBER'))
       ) AS owns`,
    )
  ).rows[0] as { owns: boolean };
  if (owns) {
    throw new Error(
      `The database login owns the project tables or their schema, or is a member of their owner, and an owner can turn row-level security off or replace the tables: connect as the app role, not the migration owner, and without that membership ${REVOKE_GUIDE}.`,
    );
  }
}

/**
 * The start refusals of `MIGRATION_DATABASE_URL`'s login (ADR 0079, decision 7): a superuser, or a
 * member of one, whose password opens every database on the server, a login with `REPLICATION`, or a
 * member of a server-file role (`loginPrivileges`), where the migrations need only the database's owner. Run before
 * `migratePostgres`, so a refused database is left untouched; the error names the problem, never
 * the role.
 */
export async function checkMigrationRole(db: PostgresSession): Promise<void> {
  const login = await loginPrivileges(db);
  if (login.superuser) {
    throw new Error(
      `The migration login is a superuser, or a member of one, whose password opens every database on the server: connect as the owner of Customer.lite's database, without that attribute or membership ${REVOKE_GUIDE}.`,
    );
  }
  if (login.replication) {
    throw new Error(
      `The migration login has REPLICATION, or is a member of a role that has it, which reads every database's changes: connect as the owner of Customer.lite's database, without that attribute or membership ${REVOKE_GUIDE}.`,
    );
  }
  if (login.serverFiles) {
    throw new Error(
      `The migration login is a member of pg_read_server_files, pg_write_server_files, or pg_execute_server_program, which reach the server's files and programs: connect as the owner of Customer.lite's database, without that membership ${REVOKE_GUIDE}.`,
    );
  }
}

/**
 * Refuses a connection whose default transaction isolation is not `isolation` (ADR 0079,
 * decision 15), as a pooler that drops startup options would leave it: checked when a service
 * starts, so the control plane's single statements are never run at a weaker level unnoticed.
 */
export async function checkDefaultIsolation(
  db: PostgresSession,
  isolation: TransactionIsolation,
): Promise<void> {
  const { level } = (
    await db.query("SELECT current_setting('default_transaction_isolation') AS level")
  ).rows[0] as { level: string };
  if (level !== isolation) {
    throw new Error(
      `The connection's default transaction isolation is ${level}, not ${isolation}.`,
    );
  }
}
