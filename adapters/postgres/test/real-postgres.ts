// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { connectPostgres } from "../src/index";

/**
 * The real-Postgres tier's server (ADR 0079, decision 26). TEST_DATABASE_URL
 * names an administrative role of a disposable server (docker-compose.test.yml,
 * or CI's service container): the tests create and drop their own roles and
 * databases on it.
 */
export class TestServer {
  private readonly roles: string[] = [];
  private readonly databases: string[] = [];
  private readonly clients: pg.Client[] = [];

  private constructor(
    private readonly url: URL,
    readonly admin: pg.Client,
  ) {}

  static async open(): Promise<TestServer> {
    const url = process.env.TEST_DATABASE_URL;
    if (!url) throw new Error("TEST_DATABASE_URL is not set");
    return new TestServer(
      new URL(url),
      await connectPostgres("TEST_DATABASE_URL", url, "read committed"),
    );
  }

  /** A login role with these attributes (such as `SUPERUSER` or `BYPASSRLS`), and its URL. */
  async createRole(attributes = ""): Promise<TestRole> {
    const name = uniqueName("role");
    const password = randomBytes(16).toString("hex");
    await this.admin.query(`CREATE ROLE ${name} LOGIN PASSWORD '${password}' ${attributes}`);
    this.roles.push(name);
    return {
      name,
      password,
      urlFor: (database) => {
        const url = new URL(this.url);
        url.username = name;
        url.password = password;
        url.pathname = `/${database}`;
        return url.toString();
      },
    };
  }

  /** A database with the given owner and locale (`C` unless stated), and `ctype` if it differs. */
  async createDatabase(owner: string, locale = "C", ctype?: string): Promise<string> {
    const name = uniqueName("db");
    await this.admin.query(
      `CREATE DATABASE ${name} OWNER ${owner} TEMPLATE template0 ENCODING 'UTF8' LOCALE '${locale}'` +
        (ctype === undefined ? "" : ` LC_CTYPE '${ctype}'`),
    );
    this.databases.push(name);
    return name;
  }

  /** A session of the administrative role on `database`, closed by `close`. */
  async adminOn(database: string): Promise<pg.Client> {
    const url = new URL(this.url);
    url.pathname = `/${database}`;
    const client = await connectPostgres("TEST_DATABASE_URL", url.toString(), "read committed");
    this.clients.push(client);
    return client;
  }

  async close(): Promise<void> {
    await Promise.all(this.clients.map((client) => client.end()));
    for (const database of this.databases) {
      await this.admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    }
    for (const role of this.roles) await this.admin.query(`DROP ROLE IF EXISTS ${role}`);
    await this.admin.end();
  }
}

export interface TestRole {
  readonly name: string;
  readonly password: string;
  urlFor(database: string): string;
}

function uniqueName(kind: string): string {
  return `p1test_${kind}_${randomBytes(6).toString("hex")}`;
}

/** Polls `condition` until it holds, for the barriers of the concurrency tests. */
export async function waitUntil(condition: () => Promise<boolean>, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the barrier");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
