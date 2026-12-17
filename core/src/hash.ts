// SPDX-License-Identifier: AGPL-3.0-only
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { WorkflowDefinition } from "./engine/definition";

/** Synchronous SHA-256 so commands can derive IDs without leaving the transaction. */
export function sha256Hex(input: string): string {
  return bytesToHex(sha256(utf8ToBytes(input)));
}

/** A deterministic ID from its parts: `prefix_` plus 32 hex characters. */
export function deriveId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${sha256Hex(parts.join("\u0000")).slice(0, 32)}`;
}

/**
 * The RFC 8785 (JCS) canonical JSON of a JSON value: object keys sorted by
 * UTF-16 code units, no whitespace, and ECMAScript's own string and number
 * serialization, which RFC 8785 adopts. An object property whose value is
 * undefined is left out, as `JSON.stringify` (and so the stored definition) does;
 * any other value JSON cannot hold throws.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON cannot hold a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      );
    return `{${entries.join(",")}}`;
  }
  throw new Error(`canonical JSON cannot hold a ${typeof value}`);
}

/**
 * The definition hash of ADR 0033: SHA-256 (hex) over the canonical JSON of a
 * workflow definition, computed once when a version is saved. Stored hashes and
 * the store migration that backfilled them depend on it, so it must not change.
 */
export function definitionHash(definition: WorkflowDefinition): string {
  return sha256Hex(canonicalJson(definition));
}

/** Compares two strings in time that does not depend on where they differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
