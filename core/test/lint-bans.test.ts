// SPDX-License-Identifier: AGPL-3.0-only
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// The determinism ban, the ProjectScope cast ban, and the console ban are lint
// rules (eslint.config.js); these cases keep them from silently missing a spelling.

const eslint = new ESLint({ cwd: decodeURIComponent(new URL("../..", import.meta.url).pathname) });

// Loading the config and typescript-eslint is slow; pay for it once, outside the cases' timeout.
beforeAll(() => eslint.lintText("", { filePath: "core/src/probe.ts" }), 60_000);

async function violations(
  code: string,
  filePath: string,
  ruleId = "no-restricted-syntax",
): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath });
  return result!.messages.filter((m) => m.ruleId === ruleId).length;
}

describe("lint bans", () => {
  it.each([
    "export const t = Date.now();",
    'export const t = Date["now"]();',
    "export const t = Date();",
    "export const t = new Date();",
    "export const r = Math.random();",
    'export const r = Math["random"]();',
    "export const c = crypto.randomUUID();",
    "export const c = globalThis.crypto;",
  ])("core rejects %s", async (code) => {
    expect(await violations(code, "core/src/probe.ts")).toBe(1);
  });

  it("core accepts time passed in", async () => {
    expect(await violations("export const t = new Date(0);", "core/src/probe.ts")).toBe(0);
  });

  const cast =
    'import type { ProjectScope } from "@customer-lite/core";\nexport const s = { workspaceId: "w", projectId: "p" } as ProjectScope;';

  it("rejects a cast to ProjectScope outside core/auth", async () => {
    expect(await violations(cast, "adapters/cloudflare/src/probe.ts")).toBe(1);
    expect(await violations(cast, "core/src/commands/probe.ts")).toBe(1);
  });

  it("allows core/auth to mint a ProjectScope", async () => {
    expect(await violations(cast, "core/src/auth/probe.ts")).toBe(0);
  });

  // Message rows are written only by core/messages, through the transition table (ADR 0011).
  it.each(["await tx.messages.put(message);", "await tx.messages.insertIfAbsent(message);"])(
    "rejects %s outside core/messages",
    async (code) => {
      const body = `export async function f(tx: any, message: any) { ${code} }`;
      expect(await violations(body, "core/src/commands/probe.ts")).toBe(1);
      expect(await violations(body, "core/src/engine/probe.ts")).toBe(1);
      expect(await violations(body, "core/src/messages/probe.ts")).toBe(0);
    },
  );

  // Server logs go through core's logError or logWarning, which redact (ADR 0032).
  it.each([
    "core/src/commands/probe.ts",
    "adapters/cloudflare/src/probe.ts",
    "surfaces/mcp/src/probe.ts",
    "apps/workers/src/probe.ts",
    "scripts/probe.js",
  ])("rejects console outside the logging module in %s", async (filePath) => {
    expect(await violations('console.error("x", new Error());', filePath, "no-console")).toBe(1);
    expect(await violations('console.log("x");', filePath, "no-console")).toBe(1);
    expect(
      await violations('globalThis.console.error("x");', filePath, "no-restricted-properties"),
    ).toBe(1);
  });

  it("allows console in the logging module and in tests", async () => {
    for (const filePath of [
      "core/src/log.ts",
      "apps/workers/test/probe.ts",
      "core/src/x.test.ts",
    ]) {
      expect(await violations('console.error("x");', filePath, "no-console")).toBe(0);
    }
  });

  // app.project_id is set per transaction by set_config(…, true) with a bound parameter,
  // never by SET built from a string, and never for the session (ADR 0079, decision 7).
  const projectSetting = "customer-lite/project-setting-per-transaction";

  it.each([
    "export const q = \"SET app.project_id = 'p1'\";",
    "export const q = `set local app.project_id = '${id}'`;",
    'export const q = "SET SESSION app.project_id TO p1";',
    "export const q = \"SELECT set_config('app.project_id', $1, false)\";",
    "export const q = sql`SELECT set_config('app.project_id', ${id}, FALSE)`;",
  ])("rejects %s in the Postgres and SQL adapters", async (code) => {
    const body = `declare const id: string; declare const sql: any;\n${code}`;
    for (const filePath of [
      "adapters/postgres/src/probe.ts",
      "adapters/sql/src/probe.ts",
      "adapters/postgres/test/probe.test.ts",
    ]) {
      expect(await violations(body, filePath, projectSetting)).toBe(1);
    }
  });

  it("accepts set_config(…, true) with a bound parameter", async () => {
    const body =
      "declare const id: string; declare const sql: any;\n" +
      "export const a = \"SELECT set_config('app.project_id', $1, true)\";\n" +
      "export const b = sql`SELECT set_config('app.project_id', ${id}, true)`;\n" +
      'export const c = "SET LOCAL lock_timeout = 1000";';
    expect(await violations(body, "adapters/postgres/src/probe.ts", projectSetting)).toBe(0);
  });
});
