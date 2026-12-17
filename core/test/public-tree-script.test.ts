// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// scripts/check-public-tree.sh (ADR 0002): the checks scripts/export-oss.sh runs
// on an exported tree before anything is published. Run against a repository
// whose .gitattributes marks `private/` as a private path.

const SCRIPT = fileURLToPath(new URL("../../scripts/check-public-tree.sh", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Result = { passed: true } | { passed: false; stderr: string };

function check(
  files: Record<string, string>,
  denylist: string | null = "operator.invalid-host\n",
  attributes = "/private export-ignore\n/private/** export-ignore\n",
  links: Record<string, string> = {},
): Result {
  const base = mkdtempSync(join(tmpdir(), "public-tree-"));
  dirs.push(base);
  const repo = join(base, "repo");
  const tree = join(base, "tree");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  mkdirSync(repo);
  git("init", "-q");
  writeFileSync(join(repo, ".gitattributes"), attributes);
  git("add", ".gitattributes");
  git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "init",
  );
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), text);
  }
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    symlinkSync(target, join(tree, path));
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.OSS_EXPORT_DENYLIST;
  if (denylist !== null) {
    env.OSS_EXPORT_DENYLIST = join(base, "denylist");
    writeFileSync(env.OSS_EXPORT_DENYLIST, denylist);
  }
  try {
    execFileSync("sh", [SCRIPT, tree], { cwd: repo, env, stdio: "pipe" });
    return { passed: true };
  } catch (error) {
    return { passed: false, stderr: String((error as { stderr?: Buffer }).stderr ?? "") };
  }
}

function failure(result: Result): string {
  return result.passed ? "" : result.stderr;
}

describe("scripts/check-public-tree.sh", () => {
  it("passes a tree with reserved and test addresses and documentation AWS accounts", () => {
    expect(
      check({
        "README.md": "Write to ann@example.com or ops@mail.example.test.\n",
        "test/ses.test.ts": 'const arn = "arn:aws:ses:us-east-1:123456789012:identity/x";\n',
        "test/screening.test.ts":
          'const to = ["someone@mailinator.com", "success@simulator.amazonses.com"];\n',
      }),
    ).toEqual({ passed: true });
  });

  it("refuses a file under a private path", () => {
    const result = check({ "private/notes.md": "x\n", "README.md": "x\n" });
    expect(failure(result)).toContain("private path: private\n");
    expect(failure(result)).not.toContain("README.md");
  });

  it("refuses an operator value from the denylist in any case, printing where but not the value", () => {
    const result = check(
      { "docs/a.md": "Served at app.Operator.Invalid-Host today.\n", "docs/b.md": "# heading\n" },
      "operator.invalid-host\n",
    );
    expect(failure(result)).toContain("docs/a.md:1\n");
    expect(failure(result)).toContain("operator values");
    expect(failure(result)).not.toMatch(/invalid-host/i);
    expect(failure(result)).not.toContain("docs/b.md");
  });

  it("reads one value a line, without comments, blank lines, carriage returns, or surrounding blanks", () => {
    const denylist = "# README\r\n\r\n  operator.invalid-host  \r\n";
    expect(check({ "README.md": "README\n" }, denylist)).toEqual({ passed: true });
    expect(failure(check({ "a.md": "operator.invalid-host\n" }, denylist))).toContain("a.md:1");
  });

  it("refuses export-subst, which would write commit details into the tree", () => {
    const result = check(
      { "README.md": "x\n" },
      undefined,
      "/private export-ignore\n/README.md export-subst\n",
    );
    expect(failure(result)).toContain("export-subst");
  });

  it("refuses an operator value in a link target", () => {
    const result = check({ "README.md": "x\n" }, undefined, undefined, {
      "docs/link": "../operator.invalid-host/x",
    });
    expect(failure(result)).toContain("link targets");
  });

  it("refuses an operator value in a file name", () => {
    const result = check({ "docs/operator.invalid-host.md": "x\n" });
    expect(failure(result)).toContain("in file names");
  });

  it("refuses an email address outside reserved and test domains", () => {
    // Built from parts, so this file itself passes the check it tests.
    const address = ["maintainer", "realmail.com"].join("@");
    const result = check({ "docs/a.md": `Mail ${address}.\n` });
    expect(failure(result)).toContain(`docs/a.md:1:${address}`);
  });

  it.each([
    ["a global ARN", ["arn:aws:iam:", "999988887777", "role/x"]],
    ["an ARN of any region", ["arn:aws:ses:*", "999988887777", "identity/*"]],
  ])("refuses %s with a real-looking account", (_, parts) => {
    const result = check({ "a.json": `"${parts.join(":")}"\n` });
    expect(failure(result)).toMatch(/AWS account IDs/);
  });

  it("refuses to run without a denylist", () => {
    expect(failure(check({ "README.md": "x\n" }, null))).toContain("OSS_EXPORT_DENYLIST");
    expect(failure(check({ "README.md": "x\n" }, "# nothing\n"))).toContain(
      "lists no operator values",
    );
  });

  it("is given the private paths of this repository by its .gitattributes", () => {
    const attributes = readFileSync(new URL("../../.gitattributes", import.meta.url), "utf8");
    for (const path of [
      "/AGENTS.cloud.md",
      "/cloud",
      "/cloud/**",
      "/docs/cloud",
      "/docs/cloud/**",
      "/.github/workflows/deploy-managed.yml",
    ]) {
      expect(attributes.split("\n")).toContain(`${path} export-ignore`);
    }
  });
});
