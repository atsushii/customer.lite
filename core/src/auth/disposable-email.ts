// SPDX-License-Identifier: AGPL-3.0-only
import { normalizeSendingDomain } from "../sending-domains/normalize";
import { DISPOSABLE_EMAIL_DOMAINS } from "./disposable-email-domains";

// While anyone may sign in, an address at a disposable domain does not sign up
// (ADR 0040, amendment of 2026-12-06). The domains are the vendored snapshot in
// ./disposable-email-domains; a domain below a listed one is disposable too,
// since such services hand out addresses on any subdomain.

/**
 * Whether `email`'s domain, the part after its last `@` in the normal form of
 * `normalizeSendingDomain` (lower case, A-labels, no trailing dot), is one of
 * `domains` or below one of them.
 */
export function disposableEmailMatcher(domains: Iterable<string>): (email: string) => boolean {
  const listed = new Set(domains);
  return (email) => {
    const trimmed = email.trim();
    const at = trimmed.lastIndexOf("@");
    if (at < 0) return false;
    // The sending domains' normal form, reused on purpose: any domain name, case and IDN folded.
    const domain = normalizeSendingDomain(trimmed.slice(at + 1));
    if (domain === null) return false;
    const labels = domain.split(".");
    for (let i = 0; i < labels.length - 1; i += 1) {
      if (listed.has(labels.slice(i).join("."))) return true;
    }
    return false;
  };
}

let snapshot: ((email: string) => boolean) | null = null;

/** Whether `email` is at a disposable domain of the snapshot, which is read on first use rather than when the Worker starts. */
export function isDisposableEmail(email: string): boolean {
  snapshot ??= disposableEmailMatcher(DISPOSABLE_EMAIL_DOMAINS.split(" "));
  return snapshot(email);
}
