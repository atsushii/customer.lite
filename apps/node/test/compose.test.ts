// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SESSIONS_PER_PROCESS } from "../src/database";
import { SHUTDOWN_GRACE_MS } from "../src/main";

// The image and compose files as ADR 0079 decides them (decisions 23, 24, and 25), read as text:
// what a change to them must keep. The smoke scenario (image.smoke.test.ts) runs them.

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const compose = read("docker-compose.yml");
const dockerfile = read("apps/node/Dockerfile");
const dockerignore = read(".dockerignore").split("\n");
const envExample = read(".env.example");
const init = read("docker/postgres-init.sh");

/** The lines of one service's block in docker-compose.yml. */
function service(name: string): string[] {
  const lines = compose.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  expect(start, name).toBeGreaterThan(-1);
  const end = lines.findIndex((line, i) => i > start && /^ {0,2}\S/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/** The items of a list under `key` in a service's block. */
function listOf(block: string[], key: string): string[] {
  const start = block.findIndex((line) => line.trim() === `${key}:`);
  if (start === -1) return [];
  const items: string[] = [];
  for (const line of block.slice(start + 1)) {
    const item = /^\s+- (.+)$/.exec(line);
    if (item === null) break;
    items.push(item[1]!.replace(/^"|"$/g, ""));
  }
  return items;
}

describe("docker-compose.yml", () => {
  it("publishes no Postgres port, and api only on 127.0.0.1", () => {
    expect(service("postgres").some((line) => /^\s+(ports|expose):/.test(line))).toBe(false);
    const ports = listOf(service("customer-lite"), "ports");
    expect(ports.length).toBeGreaterThan(0);
    for (const port of ports) expect(port).toMatch(/^127\.0\.0\.1:/);
  });

  it("refuses to start with any password empty: none has a default", () => {
    const passwords = [...compose.matchAll(/\$\{([A-Z_]*PASSWORD[A-Z_]*)([^}]*)\}/g)];
    expect(passwords.length).toBeGreaterThan(0);
    for (const [, name, rest] of passwords) expect(rest, name).toMatch(/^:\?/);
  });

  it("pins postgres:17 by digest and initializes it with the C locale", () => {
    expect(compose).toMatch(/image: postgres:17@sha256:[0-9a-f]{64}\n/);
    expect(compose).toContain("POSTGRES_INITDB_ARGS: --locale=C --encoding=UTF8");
  });

  it("connects as the app role and migrates as the owner, the roles the init script creates", () => {
    const user = (variable: string) =>
      new RegExp(`${variable}: postgres://([a-z0-9_]+):`).exec(compose)?.[1];
    const app = user("DATABASE_URL");
    const owner = user("MIGRATION_DATABASE_URL");
    expect(app).toBeDefined();
    expect(owner).toBeDefined();
    expect(app).not.toBe(owner);
    expect(init).toContain(`CREATE ROLE ${app!} LOGIN`);
    expect(init).toContain(`CREATE ROLE ${owner!} LOGIN`);
    expect(init).toContain(`OWNER TO ${owner!};`);
    // The compose network is not loopback: without TLS there, each URL says so (decision 23).
    for (const url of compose.matchAll(/DATABASE_URL: (postgres:\/\/.+)$/gm)) {
      expect(url[1]).toMatch(/\?sslmode=disable$/);
    }
  });

  it("lets the services' shutdown grace run out before Docker kills them", () => {
    const grace = /stop_grace_period: (\d+)s/.exec(service("customer-lite").join("\n"));
    expect(Number(grace?.[1]) * 1000).toBeGreaterThanOrEqual(SHUTDOWN_GRACE_MS + 5_000);
  });

  it("gives Postgres the sessions of one process, its migrations, and the superuser's reserve", () => {
    const max = Number(/max_connections=(\d+)/.exec(compose)?.[1]);
    // superuser_reserved_connections is 3 by default.
    expect(max - 3).toBeGreaterThanOrEqual(SESSIONS_PER_PROCESS + 1);
    expect(compose).toContain(`up to ${String(SESSIONS_PER_PROCESS)} sessions`);
  });
});

describe(".env.example", () => {
  const entries = envExample
    .split("\n")
    .filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line))
    .map((line) => line.split("=", 2) as [string, string]);

  it("lists every variable compose reads without a default, each empty", () => {
    const listed = new Set(entries.map(([name]) => name));
    for (const [, name] of compose.matchAll(/\$\{([A-Z0-9_]+):\?/g)) {
      expect(listed.has(name!), name).toBe(true);
    }
    for (const [name, value] of entries) expect(value, name).toBe("");
  });
});

describe("the image's build", () => {
  it("pins its base by digest and builds every stage from it", () => {
    expect(dockerfile).toMatch(/^ARG NODE_IMAGE=node:24-bookworm-slim@sha256:[0-9a-f]{64}$/m);
    const froms = [...dockerfile.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]);
    expect(froms.length).toBeGreaterThan(1);
    for (const from of froms) expect(from).toBe("${NODE_IMAGE}");
  });

  it("installs from the frozen lockfile, runs as a non-root user, and labels source and license", () => {
    expect(dockerfile).toContain("pnpm install --frozen-lockfile");
    expect(dockerfile).toMatch(/^USER node$/m);
    expect(dockerfile).toContain(
      'org.opencontainers.image.source="https://github.com/atsushii/customer.lite"',
    );
    expect(dockerfile).toContain('org.opencontainers.image.licenses="AGPL-3.0-only"');
    expect(dockerfile).toMatch(/^HEALTHCHECK /m);
    expect(dockerfile).toMatch(/^ENV NODE_ENV=production$/m);
  });

  it("keeps environment files and every private path out of its context", () => {
    expect(dockerignore).toEqual(expect.arrayContaining(["**/.env", "**/.env.*"]));
    const privatePaths = read(".gitattributes")
      .split("\n")
      .map((line) => /^\/(\S+) export-ignore$/.exec(line)?.[1])
      .filter((path): path is string => path !== undefined && !path.endsWith("/**"));
    expect(privatePaths.length).toBeGreaterThan(0);
    for (const path of privatePaths) {
      const covered = dockerignore.some((entry) => path === entry || path.startsWith(`${entry}/`));
      expect(covered, path).toBe(true);
    }
  });
});
