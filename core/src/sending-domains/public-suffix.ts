// SPDX-License-Identifier: AGPL-3.0-only
import { PUBLIC_SUFFIX_RULES } from "./public-suffix-list";

// A sending domain that is a public suffix is refused (ADR 0039): no one
// workspace may own a name under which unrelated parties register theirs. The
// rules are the dated snapshot of the Public Suffix List in ./public-suffix-list,
// ICANN and private sections; a name below a public suffix is accepted.

/** The rules of the snapshot's encoding, `last:rest,rest;…`, each with its `!` or `*.` kept. */
export function decodePublicSuffixRules(encoded: string): string[] {
  return encoded.split(";").flatMap((group) => {
    const colon = group.indexOf(":");
    const last = group.slice(0, colon);
    return group
      .slice(colon + 1)
      .split(",")
      .map((rest) => (rest === "" ? last : `${rest}.${last}`));
  });
}

/**
 * Whether a domain, in the normal form of `normalizeSendingDomain`, is a public suffix under
 * `rules`, by the list's algorithm: a rule of exactly its labels matches it (a `*` matching any
 * one label), and no exception rule matches it or a parent. A single label is one, by the
 * list's default rule `*`.
 */
export function publicSuffixMatcher(rules: readonly string[]): (domain: string) => boolean {
  const suffixes = new Set(rules.filter((rule) => !rule.startsWith("!")));
  const exceptions = new Set(rules.filter((r) => r.startsWith("!")).map((r) => r.slice(1)));
  return (domain) => {
    const labels = domain.split(".");
    if (labels.length < 2) return true;
    for (let i = 0; i < labels.length - 1; i += 1) {
      if (exceptions.has(labels.slice(i).join("."))) return false;
    }
    return suffixes.has(domain) || suffixes.has(`*.${labels.slice(1).join(".")}`);
  };
}

let snapshot: ((domain: string) => boolean) | null = null;

/** Whether `domain` is a public suffix under the snapshot, which is read on first use rather than when the Worker starts. */
export function isPublicSuffix(domain: string): boolean {
  snapshot ??= publicSuffixMatcher(decodePublicSuffixRules(PUBLIC_SUFFIX_RULES));
  return snapshot(domain);
}
