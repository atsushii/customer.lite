// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import pg from "pg";

const INT8_OID = 20;

/**
 * Reads `int8` as a number (ADR 0079, decision 6): every stored integer and
 * millisecond time is below 2^53. One that is not fails loudly rather than
 * rounding.
 */
export function parseInt8(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError("An int8 value is beyond what a number holds exactly (2^53).");
  }
  return n;
}

const types: pg.CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    oid === INT8_OID
      ? parseInt8
      : pg.types.getTypeParser(oid, format)) as pg.CustomTypesConfig["getTypeParser"],
};

/**
 * A connection's default transaction isolation (ADR 0079, decision 15): `serializable` for the
 * control plane's connections, so Better Auth's single-statement writes, which it runs outside a
 * transaction, are serialized too; `read committed` for the runtime's claims and the project
 * executor's commands.
 */
export type TransactionIsolation = "serializable" | "read committed";

/** Loopback hosts, reached without TLS unless the URL asks for it. */
function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * A single-label name that starts with a letter: how a compose network names a
 * service. It is reached without TLS only with an explicit `sslmode=disable`, so
 * a name that DNS search domains send elsewhere is never downgraded silently.
 */
function isServiceName(host: string): boolean {
  return /^[a-z][a-z0-9_-]*$/i.test(host);
}

/**
 * The query parameters read. Any other is refused rather than ignored: libpq
 * reads some (`host`, `options`) as settings, so a URL written for it would
 * mean something else here.
 */
const PARAMETERS = new Set(["sslmode", "sslrootcert"]);

/**
 * The `pg` settings for a connection URL held in the setting `setting` (such as
 * `DATABASE_URL`). We parse the URL ourselves, so no query parameter can move
 * the host or weaken TLS. A host that is not loopback requires
 * `sslmode=verify-full`, unless it is a compose service named with
 * `sslmode=disable`. Errors name the setting, never its value
 * (ADR 0032). The connection sets its own default transaction isolation when it
 * starts, whatever the database's or the role's default.
 */
export function postgresClientConfig(
  setting: string,
  url: string,
  isolation: TransactionIsolation,
): pg.ClientConfig {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${setting} is not a postgres:// URL.`);
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`${setting} is not a postgres:// URL.`);
  }
  for (const key of parsed.searchParams.keys()) {
    if (!PARAMETERS.has(key)) {
      throw new Error(
        `${setting} has a query parameter that is not supported: only sslmode and sslrootcert are.`,
      );
    }
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  if (host === "") throw new Error(`${setting} names no host.`);

  const sslmode = parsed.searchParams.get("sslmode");
  const sslrootcert = parsed.searchParams.get("sslrootcert");
  const verified = sslmode === "verify-full";
  const plainAllowed =
    (isLoopback(host) && (sslmode === null || sslmode === "disable")) ||
    (isServiceName(host) && sslmode === "disable");
  if (!verified && !plainAllowed) {
    throw new Error(
      `${setting} must set sslmode=verify-full unless its host is loopback, or a compose service with sslmode=disable: other modes do not verify the server.`,
    );
  }
  if (sslrootcert !== null && !verified) {
    throw new Error(`${setting} sets sslrootcert, which needs sslmode=verify-full.`);
  }

  let user: string, password: string, database: string;
  try {
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
    database = decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    throw new Error(`${setting} has a malformed percent-encoding.`);
  }
  return {
    host,
    port: parsed.port === "" ? 5432 : Number(parsed.port),
    ...(user === "" ? {} : { user }),
    ...(password === "" ? {} : { password }),
    ...(database === "" ? {} : { database }),
    ssl: verified
      ? {
          rejectUnauthorized: true,
          ...(sslrootcert === null ? {} : { ca: readCertificates(setting, sslrootcert) }),
        }
      : false,
    // A startup option, so it holds from the connection's first statement. The space of
    // `read committed` is escaped as the server's option parser reads it.
    options: `-c default_transaction_isolation=${isolation.replace(" ", "\\ ")}`,
    types,
  };
}

function readCertificates(setting: string, path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error(`${setting} names an sslrootcert file that cannot be read.`);
  }
}

/**
 * Opens one session on the database `url` (held in the setting `setting`) names, with
 * `isolation` as its default transaction isolation.
 */
export async function connectPostgres(
  setting: string,
  url: string,
  isolation: TransactionIsolation,
): Promise<pg.Client> {
  const client = new pg.Client(postgresClientConfig(setting, url, isolation));
  await client.connect();
  return client;
}
