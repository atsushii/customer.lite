// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { normalizeSendingDomain } from "../src/sending-domains/normalize";
import {
  decodePublicSuffixRules,
  isPublicSuffix,
  publicSuffixMatcher,
} from "../src/sending-domains/public-suffix";
import {
  PUBLIC_SUFFIX_LIST_VERSION,
  PUBLIC_SUFFIX_RULES,
} from "../src/sending-domains/public-suffix-list";

// A sending domain that is a public suffix is refused; a name below one is
// accepted (ADR 0039). The algorithm is tested on rules of its own, so a
// refresh of the list cannot change these cases; the snapshot gets smoke checks.

const normalized = (input: string) => {
  const domain = normalizeSendingDomain(input);
  if (domain === null) throw new Error(`not a domain: ${input}`);
  return domain;
};

describe("publicSuffixMatcher", () => {
  const isSuffix = publicSuffixMatcher([
    "uk",
    "co.uk",
    "io",
    "github.io",
    "*.ck",
    "!www.ck",
    "jp",
    "*.kawasaki.jp",
    "!city.kawasaki.jp",
    "cn",
    "xn--55qx5d.cn",
  ]);

  it.each([
    ["co.uk", "a normal rule"],
    ["github.io", "a rule of more labels"],
    ["公司.cn", "a rule in A-labels, as normalizeSendingDomain writes the name"],
    ["CO.UK.", "a rule, as normalizeSendingDomain writes the name"],
    ["anything.ck", "a wildcard rule"],
    ["anything.kawasaki.jp", "a wildcard rule under a parent"],
  ])("refuses %s, %s", (input) => {
    expect(isSuffix(normalized(input))).toBe(true);
  });

  it.each([
    ["example.co.uk", "a name below a normal rule"],
    ["someone.github.io", "a name below a rule of more labels"],
    ["www.ck", "an exception to a wildcard"],
    ["mail.www.ck", "a name below an exception"],
    ["city.kawasaki.jp", "an exception to a wildcard under a parent"],
    ["a.anything.ck", "a name below a wildcard match"],
    ["example.notlisted", "a name below a top-level domain no rule names"],
  ])("accepts %s, %s", (input) => {
    expect(isSuffix(normalized(input))).toBe(false);
  });

  it("holds a single label to be one, by the list's default rule", () => {
    expect(isSuffix("uk")).toBe(true);
    expect(isSuffix("notlisted")).toBe(true);
  });
});

describe("the public suffix snapshot", () => {
  const rules = decodePublicSuffixRules(PUBLIC_SUFFIX_RULES);

  it("is dated, holds both sections, and backs isPublicSuffix", () => {
    expect(PUBLIC_SUFFIX_LIST_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_UTC$/);
    expect(rules.length).toBeGreaterThan(5000);
    // An ICANN rule and a private one; names below them are accepted.
    for (const suffix of ["co.uk", "github.io"]) {
      expect(rules).toContain(suffix);
      expect(isPublicSuffix(suffix)).toBe(true);
      expect(isPublicSuffix(`example.${suffix}`)).toBe(false);
    }
    expect(isPublicSuffix("example.com")).toBe(false);
  });

  it("decodes its encoding: a group's empty rest is its last label, and prefixes are kept", () => {
    expect(decodePublicSuffixRules("ck:!www,*;uk:co,")).toEqual(["!www.ck", "*.ck", "co.uk", "uk"]);
  });

  it("spells every rule as normalizeSendingDomain spells a domain", () => {
    const misspelled = rules
      .map((rule) => rule.replace(/^!|^\*\./, ""))
      .filter((name) => normalizeSendingDomain(`x.${name}`) !== `x.${name}`);
    expect(misspelled).toEqual([]);
  });
});
