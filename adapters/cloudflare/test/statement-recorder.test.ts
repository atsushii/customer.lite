// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { normalizeStatement } from "./statement-recorder";

const same = (a: string, aParams: unknown[], b: string, bParams: unknown[]) =>
  normalizeStatement({ sql: a, params: aParams }).join(" ") ===
  normalizeStatement({ sql: b, params: bParams }).join(" ");

describe("normalizeStatement", () => {
  it("ignores whitespace, case, identifier quotes, and how parameters are written", () => {
    expect(
      same(
        "SELECT id FROM api_keys\n  WHERE id = ?1 AND project_id = ?2 AND created_by = ?1",
        ["k", "p"],
        'select "id" from "api_keys" where "id" = ? and "project_id" = ? and "created_by" = ?',
        ["k", "p", "k"],
      ),
    ).toBe(true);
  });

  it("ignores a comment, whose quote starts no literal", () => {
    expect(same("SELECT ?1 -- the caller's\n  AND ?1", ["a"], "SELECT ? AND ?", ["a", "a"])).toBe(
      true,
    );
  });

  it("sees a value bound to another parameter, a changed keyword or literal, and a new token", () => {
    const base = "SELECT id FROM api_keys WHERE id = ? AND role = 'admin'";
    expect(same(base, ["k"], base, ["other"])).toBe(false);
    expect(same(base, ["k"], base.replace("AND", "OR"), ["k"])).toBe(false);
    expect(same(base, ["k"], base.replace("'admin'", "'Admin'"), ["k"])).toBe(false);
    expect(same(base, ["k"], base.replace("FROM api_keys", "FROM api_keys AS a"), ["k"])).toBe(
      false,
    );
  });

  it("numbers a bare placeholder after a numbered one as SQLite does: one past the largest so far", () => {
    // SQLite gives `?` the number one past the largest it has assigned, so after `?3` it is `?4`.
    expect(
      same(
        "SELECT ?1, ?3 WHERE a = ? AND b = ?2 AND c = ?",
        ["x", "y", "z", "w", "v"],
        "SELECT ?, ? WHERE a = ? AND b = ? AND c = ?",
        ["x", "z", "w", "y", "v"],
      ),
    ).toBe(true);
  });

  it("refuses a placeholder with no value bound", () => {
    expect(() => normalizeStatement({ sql: "SELECT ?2", params: ["a"] })).toThrow(/no value/);
  });
});
