// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// scripts/check-license-headers.mjs (ADR 0027): every public source file names
// its license, and NOTICE's copyright line names the project, not a person.
// Run on a temporary git repository holding the given files and, unless they
// name their own (null for none), a NOTICE that passes.

const SCRIPT = fileURLToPath(new URL("../../scripts/check-license-headers.mjs", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PASSING_NOTICE = "Customer.lite\nCopyright (C) 2026 Customer.lite\n";

function check(files: Record<string, string | null>): { passed: boolean; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), "license-headers-"));
  dirs.push(dir);
  for (const [file, text] of Object.entries({ NOTICE: PASSING_NOTICE, ...files })) {
    if (text === null) continue;
    mkdirSync(join(dir, dirname(file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  try {
    execFileSync(process.execPath, [SCRIPT, dir], { stdio: "pipe" });
    return { passed: true, stderr: "" };
  } catch (error) {
    return { passed: false, stderr: String((error as { stderr?: Buffer }).stderr ?? "") };
  }
}

describe("scripts/check-license-headers.mjs", () => {
  it("passes when every source file names AGPL-3.0-only in its comment syntax", () => {
    expect(
      check({
        "core/a.ts": "// SPDX-License-Identifier: AGPL-3.0-only\nexport {};\n",
        "apps/b.css": "/* SPDX-License-Identifier: AGPL-3.0-only */\n",
        "scripts/c.sh": "#!/bin/sh\n# SPDX-License-Identifier: AGPL-3.0-only\n",
        "migrations/d.sql": "-- SPDX-License-Identifier: AGPL-3.0-only\n",
        "apps/e.html": "<!doctype html>\n<!-- SPDX-License-Identifier: AGPL-3.0-only -->\n",
        "README.md": "no header needed\n",
      }),
    ).toEqual({ passed: true, stderr: "" });
  });

  it("names each source file whose header is missing, late, or another license", () => {
    const result = check({
      "core/missing.ts": "export {};\n",
      "core/late.ts": "// one\n// SPDX-License-Identifier: AGPL-3.0-only\n",
      "core/other.ts": "// SPDX-License-Identifier: MIT\n",
      "core/either.ts": "// SPDX-License-Identifier: AGPL-3.0-only OR MIT\n",
      "core/fine.ts": "// SPDX-License-Identifier: AGPL-3.0-only\n",
    });
    expect(result.passed).toBe(false);
    expect(result.stderr).toContain(
      'core/missing.ts: needs "SPDX-License-Identifier: AGPL-3.0-only"',
    );
    expect(result.stderr).toContain("core/late.ts");
    expect(result.stderr).toContain("core/other.ts");
    expect(result.stderr).toContain("core/either.ts");
    expect(result.stderr).not.toContain("core/fine.ts");
  });

  it("expects a third-party snapshot to keep its list's license", () => {
    expect(
      check({
        "core/src/sending-domains/public-suffix-list.ts":
          "// SPDX-License-Identifier: AGPL-3.0-only\n",
      }).stderr,
    ).toContain('needs "SPDX-License-Identifier: MPL-2.0"');
  });

  it("checks a file whose export-ignore is unset, since git archive still exports it", () => {
    expect(
      check({
        ".gitattributes": "/private/** export-ignore\n/private/kept.ts -export-ignore\n",
        "private/kept.ts": "export {};\n",
      }).stderr,
    ).toContain("private/kept.ts");
  });

  it("fails when it finds no public source file to check", () => {
    expect(
      check({ ".gitattributes": "/private/** export-ignore\n", "private/x.ts": "export {};\n" })
        .passed,
    ).toBe(false);
  });

  it("skips the private paths, as .gitattributes marks them export-ignore", () => {
    const attributes = "/cloud export-ignore\n/cloud/** export-ignore\n/private/** export-ignore\n";
    expect(
      check({
        ".gitattributes": attributes,
        "cloud/site/x.ts": "export {};\n",
        "private/y.sh": "echo\n",
        "public/a.ts": "// SPDX-License-Identifier: AGPL-3.0-only\n",
      }).passed,
    ).toBe(true);
    expect(check({ ".gitattributes": attributes, "public/z.ts": "export {};\n" }).stderr).toContain(
      "public/z.ts",
    );
  });

  // ADR 0027, amendment of 2026-12-10: the copyright line names the project.
  describe("NOTICE's copyright line", () => {
    const source = { "core/a.ts": "// SPDX-License-Identifier: AGPL-3.0-only\n" };
    const notice = (line: string) =>
      `Customer.lite\n${line}\n\nThird-party material\n  Copyright 2019 Some Corp.\n`;

    it("passes when it names Customer.lite", () => {
      expect(check({ ...source, NOTICE: notice("Copyright (C) 2026 Customer.lite") })).toEqual({
        passed: true,
        stderr: "",
      });
    });

    it("fails when it names anyone else", () => {
      const result = check({ ...source, NOTICE: notice("Copyright (C) 2026 Jane Doe") });
      expect(result.passed).toBe(false);
      expect(result.stderr).toContain('NOTICE: needs "Copyright (C) 2026 Customer.lite"');
    });

    it("fails when a second unindented copyright line follows", () => {
      const result = check({
        ...source,
        NOTICE: notice("Copyright (C) 2026 Customer.lite\nCopyright (C) 2026 Jane Doe"),
      });
      expect(result.passed).toBe(false);
      expect(result.stderr).toContain("one unindented copyright line");
    });

    it("reports a missing header and a wrong NOTICE in one run", () => {
      const result = check({
        "core/missing.ts": "export {};\n",
        NOTICE: notice("Copyright (C) 2026 Jane Doe"),
      });
      expect(result.stderr).toContain("core/missing.ts");
      expect(result.stderr).toContain("NOTICE: needs");
    });

    it("fails when there is no NOTICE", () => {
      expect(check({ ...source, NOTICE: null }).stderr).toContain(
        'NOTICE: needs "Copyright (C) 2026 Customer.lite"',
      );
    });

    it("fails when NOTICE has no copyright line of its own", () => {
      expect(
        check({ ...source, NOTICE: "Customer.lite\n  Copyright 2019 Some Corp.\n" }).stderr,
      ).toContain('NOTICE: needs "Copyright (C) 2026 Customer.lite"');
    });
  });
});
