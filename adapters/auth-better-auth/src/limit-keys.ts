// SPDX-License-Identifier: AGPL-3.0-only
import { isValidIP, normalizeIP } from "@better-auth/core/utils/ip";

// The keys of every per-IP and per-host limit (ADR 0051), in one place, so no
// limit keys a client differently from another.

/**
 * IPv6 clients are keyed by their /64: one subscriber is usually given a whole
 * /64 (RFC 6177), so a key per address would let it start afresh at will.
 * Better Auth's own limiter is given the same prefix.
 */
export const IPV6_KEY_PREFIX = 64;

/** The part of a client IP its limits count: IPv4 whole, IPv6 by its /64; null if not one IP address. */
export function ipKeyOf(value: string | null | undefined): string | null {
  const ip = value?.trim() ?? "";
  if (ip === "" || !isValidIP(ip)) return null;
  return normalizeIP(ip, { ipv6Subnet: IPV6_KEY_PREFIX });
}

/** A hostname as limits and host checks compare it: lowercase, without trailing dots. */
export function normalizedHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, "");
}

/** The host of an https URL, normalized; null for anything else. */
export function hostKeyOf(url: string | URL): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = normalizedHost(parsed.hostname);
  return host === "" ? null : host;
}
