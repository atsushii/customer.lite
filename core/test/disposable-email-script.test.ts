// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { DISPOSABLE_EMAIL_DOMAINS } from "../src/auth/disposable-email-domains";

// scripts/update-disposable-email-domains.mjs (ADR 0040): the only way the disposable domain
// snapshot changes. Run on a list given as a file, writing to a temporary file.

describe("scripts/update-disposable-email-domains.mjs", () => {
  const SCRIPT = fileURLToPath(
    new URL("../../scripts/update-disposable-email-domains.mjs", import.meta.url),
  );
  const COMMIT = "0123456789abcdef0123456789abcdef01234567";
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  type Run =
    { status: "written"; text: string } | { status: "failed"; stderr: string; wrote: boolean };

  function run(list: string, commit = COMMIT): Run {
    const dir = mkdtempSync(join(tmpdir(), "disposable-"));
    dirs.push(dir);
    const input = join(dir, "disposable_email_blocklist.conf");
    const output = join(dir, "disposable-email-domains.ts");
    writeFileSync(input, list);
    try {
      execFileSync(process.execPath, [SCRIPT, input, commit, output], { stdio: "pipe" });
    } catch (error) {
      const stderr = String((error as { stderr?: Buffer }).stderr ?? "");
      return { status: "failed", stderr, wrote: existsSync(output) };
    }
    return { status: "written", text: readFileSync(output, "utf8") };
  }

  /** `count` distinct domains, enough to pass the cut-off check. */
  const many = (count = 1000) => Array.from({ length: count }, (_, i) => `d${i}.example`);

  it("writes the domains sorted and deduplicated, naming the commit", () => {
    const result = run([...many(), "b.example", "a.example", "a.example", ""].join("\n"));
    expect(result.status).toBe("written");
    const text = (result as { text: string }).text;
    expect(text).toContain(`// Commit ${COMMIT}.`);
    expect(text).toContain(`export const DISPOSABLE_EMAIL_DOMAINS_COMMIT = "${COMMIT}";`);
    const domains = /^ {2}"(.*)";$/m.exec(text)?.[1]?.split(" ") ?? [];
    expect(domains).toHaveLength(1002);
    expect(domains.slice(0, 2)).toEqual(["a.example", "b.example"]);
    expect(domains).toEqual([...domains].sort());
  });

  it("matches the committed snapshot's form", () => {
    const committed = readFileSync(
      fileURLToPath(new URL("../src/auth/disposable-email-domains.ts", import.meta.url)),
      "utf8",
    );
    const regenerated = run(DISPOSABLE_EMAIL_DOMAINS.split(" ").join("\n"));
    expect(regenerated.status).toBe("written");
    const withoutMade = (text: string) =>
      text
        .split("\n")
        .filter((line) => !line.startsWith("// Made on ") && !line.startsWith("// Commit "))
        .filter((line) => !line.includes("DISPOSABLE_EMAIL_DOMAINS_COMMIT ="))
        .join("\n");
    expect(withoutMade((regenerated as { text: string }).text)).toBe(withoutMade(committed));
  });

  it("refuses a line that is not a lower-case domain, a short list, or a missing commit", () => {
    for (const bad of ["Upper.example", "nodot", "under_score.example", "-lead.example"]) {
      const result = run([...many(), bad].join("\n"));
      expect(result).toMatchObject({ status: "failed", wrote: false });
      expect((result as { stderr: string }).stderr).toContain(`"${bad}"`);
    }
    expect(run(many(999).join("\n"))).toMatchObject({ status: "failed", wrote: false });
    expect(run(many().join("\n"), "main")).toMatchObject({ status: "failed", wrote: false });
  });
});
