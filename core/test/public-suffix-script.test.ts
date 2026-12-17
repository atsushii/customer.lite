// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { decodePublicSuffixRules } from "../src/sending-domains/public-suffix";
import { PUBLIC_SUFFIX_RULES } from "../src/sending-domains/public-suffix-list";

// scripts/update-public-suffix-list.mjs (ADR 0039): the only way the public
// suffix snapshot changes. Run on a list given as a file, writing to a temporary file.

const SCRIPT = fileURLToPath(
  new URL("../../scripts/update-public-suffix-list.mjs", import.meta.url),
);
const COMMITTED = fileURLToPath(
  new URL("../src/sending-domains/public-suffix-list.ts", import.meta.url),
);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Run =
  { status: "written"; text: string } | { status: "failed"; stderr: string; wrote: boolean };

function run(list: string): Run {
  const dir = mkdtempSync(join(tmpdir(), "public-suffix-"));
  dirs.push(dir);
  const input = join(dir, "public_suffix_list.dat");
  const output = join(dir, "public-suffix-list.ts");
  writeFileSync(input, list);
  try {
    execFileSync(process.execPath, [SCRIPT, input, output], { stdio: "pipe" });
  } catch (error) {
    const stderr = String((error as { stderr?: Buffer }).stderr ?? "");
    return { status: "failed", stderr, wrote: existsSync(output) };
  }
  return { status: "written", text: readFileSync(output, "utf8") };
}

/** The generated file without the line that names its source list and day, which change on every run. */
function body(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith("// Made on "))
    .join("\n");
}

/** The generated rules string of `text`. */
function rulesOf(text: string): string {
  return /^ {2}"(.*)";$/m.exec(text)?.[1] ?? "";
}

function list(
  icann: string[],
  private_: string[],
  head = "// VERSION: 2026-01-02_03-04-05_UTC\n// COMMIT: abc1234\n",
): string {
  return [
    head,
    "// ===BEGIN ICANN DOMAINS===",
    ...icann,
    "// ===END ICANN DOMAINS===",
    "",
    "// ===BEGIN PRIVATE DOMAINS===",
    ...private_,
    "// ===END PRIVATE DOMAINS===",
    "",
  ].join("\n");
}

function sha256(text: string): Promise<string> {
  return crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(text))
    .then((d) => [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join(""));
}

describe("scripts/update-public-suffix-list.mjs", () => {
  it("writes both sections' rules in A-labels, grouped by last label, naming the list's version and SHA-256", async () => {
    const dat = list(
      ["// uk : comment", "uk", "co.uk", "", "*.ck", "!www.ck", "公司.cn", "cn"],
      ["github.io", "Example.CO.uk extra words", "github.io"],
    );
    const result = run(dat);
    expect(result.status).toBe("written");
    const text = result.status === "written" ? result.text : "";
    expect(text).toMatch(
      new RegExp(
        `^// Made on \\d{4}-\\d{2}-\\d{2} from a list with SHA-256 ${await sha256(dat)}\\.$`,
        "m",
      ),
    );
    expect(text).toContain("// List version 2026-01-02_03-04-05_UTC, commit abc1234.\n");
    expect(text).toContain('export const PUBLIC_SUFFIX_LIST_VERSION = "2026-01-02_03-04-05_UTC";');
    expect(text).toContain("Mozilla Public License, v. 2.0");
    expect(rulesOf(text)).toBe("ck:!www,*;cn:,xn--55qx5d;io:github;uk:co,example.co,");
  });

  it.each([
    ["no VERSION header", "// COMMIT: abc1234\n"],
    [
      "a VERSION header that is not a time",
      '// VERSION: x";globalThis.pwned=1;"\n// COMMIT: abc1234\n',
    ],
    [
      "a COMMIT header that is not a commit",
      "// VERSION: 2026-01-02_03-04-05_UTC\n// COMMIT: <b>\n",
    ],
  ])("refuses a list with %s, writing nothing", (_, head) => {
    const result = run(list(["uk"], ["github.io"], head));
    expect(result).toMatchObject({ status: "failed", wrote: false });
    expect(result.status === "failed" && result.stderr).toMatch(/header of the form/);
  });

  it("keeps no rule from outside the sections", () => {
    const result = run(`outside.example\n${list(["uk"], ["github.io"])}after.example\n`);
    expect(result.status === "written" && rulesOf(result.text)).toBe("io:github;uk:");
  });

  it.each([
    [
      "no private section, as a download cut off mid-list",
      list(["uk"], []).split("// ===END PRIVATE")[0]!,
      /no complete PRIVATE section/,
    ],
    [
      "no ICANN section",
      "// ===BEGIN PRIVATE DOMAINS===\ngithub.io\n// ===END PRIVATE DOMAINS===\n",
      /no complete ICANN section/,
    ],
    ["no rules", list([], []), /no rules/],
  ])("refuses a list with %s, writing nothing", (_, dat, message) => {
    const result = run(dat);
    expect(result).toMatchObject({ status: "failed", wrote: false });
    expect(result.status === "failed" && result.stderr).toMatch(message);
  });

  it.each(["under_score.uk", "-bad.uk", "a..uk", "ex/ample.uk", "user@example.uk", "0x7f.1"])(
    "refuses a rule that is not a domain name, such as %s, naming its line",
    (rule) => {
      const result = run(list(["uk", rule], []));
      expect(result).toMatchObject({ status: "failed", wrote: false });
      expect(result.status === "failed" && result.stderr).toContain(
        `line 6: "${rule}" is not a rule`,
      );
    },
  );

  it("wrote the committed file: in its format, from a list of its own rules", () => {
    const committed = readFileSync(COMMITTED, "utf8");
    const [, version, commit] = /^\/\/ List version (\S+), commit (\S+)\.$/m.exec(committed)!;
    const rules = decodePublicSuffixRules(PUBLIC_SUFFIX_RULES);
    const result = run(list(rules, [], `// VERSION: ${version!}\n// COMMIT: ${commit!}\n`));
    expect(result.status === "written" && body(result.text)).toBe(body(committed));
  });
});
