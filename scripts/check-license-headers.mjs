#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Checks the license notices (ADR 0027): that every public source file names
// its license in an SPDX header on its first line, or on its second after a
// shebang or doctype, and that NOTICE is tracked and has exactly one
// unindented line starting "Copyright", equal to COPYRIGHT below, which names
// the project (amendment of 2026-12-10). Public code is AGPL-3.0-only; a
// generated snapshot of a third-party list keeps that list's license. The
// private paths, which .gitattributes marks export-ignore (ADR 0078), are not
// checked: they never reach the public repository.
//
//   node scripts/check-license-headers.mjs [repository root]
//
// Lists the files git tracks in the repository root (default: the current
// directory) and exits 1, naming each file and the header it needs, when one
// is missing or names another license.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const LICENSE = "AGPL-3.0-only";
// Generated snapshots of third-party lists keep the list's license; NOTICE
// names their sources.
const THIRD_PARTY = new Map([
  ["core/src/sending-domains/public-suffix-list.ts", "MPL-2.0"],
  ["core/src/auth/disposable-email-domains.ts", "CC0-1.0"],
]);
const SOURCE = ["ts", "tsx", "js", "cjs", "mjs", "css", "sh", "sql", "html"];
// NOTICE's own copyright line, unindented; third-party lines under it are indented.
const COPYRIGHT = "Copyright (C) 2026 Customer.lite";

const root = process.argv[2] ?? ".";
const tracked = execFileSync("git", ["ls-files", "-z", "--", ...SOURCE.map((ext) => `*.${ext}`)], {
  cwd: root,
  encoding: "utf8",
});
// `git check-attr -z` answers with path, attribute, and value, each ended by NUL.
const answers = execFileSync("git", ["check-attr", "--stdin", "-z", "export-ignore"], {
  cwd: root,
  encoding: "utf8",
  input: tracked,
}).split("\0");
// A path is private only when export-ignore is set: `git archive` exports the rest.
const files = [];
for (let i = 0; i + 2 < answers.length; i += 3) {
  if (answers[i + 2] !== "set") files.push(answers[i]);
}
if (files.length === 0) {
  console.error("Found no public source file to check: is this the repository root?");
  process.exit(1);
}

const wrong = [];
for (const file of files) {
  const expected = THIRD_PARTY.get(file) ?? LICENSE;
  const [first = "", second = ""] = readFileSync(join(root, file), "utf8").split("\n", 2);
  const header = /^(#!|<!doctype)/i.test(first) ? second : first;
  const found = header.match(/SPDX-License-Identifier: (.+?)\s*(?:\*\/|-->)?\s*$/)?.[1];
  if (found !== expected) wrong.push(`${file}: needs "SPDX-License-Identifier: ${expected}"`);
}

let failed = false;
if (wrong.length > 0) {
  console.error(
    `${String(wrong.length)} source file(s) lack their SPDX license header. Add it as a comment on the first line, or the second after a shebang or doctype:\n` +
      wrong.join("\n"),
  );
  failed = true;
}

const notice = execFileSync("git", ["ls-files", "--", "NOTICE"], { cwd: root, encoding: "utf8" });
const own =
  notice === ""
    ? []
    : readFileSync(join(root, "NOTICE"), "utf8")
        .split("\n")
        .filter((line) => line.startsWith("Copyright"));
if (own.length !== 1 || own[0].trimEnd() !== COPYRIGHT) {
  console.error(`NOTICE: needs "${COPYRIGHT}" as its one unindented copyright line.`);
  failed = true;
}

if (failed) process.exit(1);
