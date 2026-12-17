// SPDX-License-Identifier: AGPL-3.0-only
import type { SecretProvider } from "@customer-lite/core";

// The key ring of stored secrets (ADR 0021, ADR 0059) from the environment: `SECRET_KEK_ID` names
// the kid that encrypts, and each `SECRET_KEK_<kid>` holds a key, the standard base64 of 32 bytes.
// Every key still set decrypts what it made, so a rotation sets a new kid beside the old one.

const VARIABLE_PREFIX = "SECRET_KEK_";
const ID_VARIABLE = "SECRET_KEK_ID";
const KID = /^[A-Za-z0-9_]{1,64}$/;

/** A key ring setting that cannot be used; it names the variable, never its value. */
export class SecretKeyConfigurationError extends Error {
  override name = "SecretKeyConfigurationError";
  constructor(
    readonly variable: string,
    readonly problem: string,
  ) {
    super(`${variable} ${problem}`);
  }
}

function keyOf(variable: string, value: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(value.trim()), (c) => c.charCodeAt(0));
  } catch {
    throw new SecretKeyConfigurationError(variable, "must be the base64 of 32 bytes");
  }
  if (bytes.length !== 32) {
    throw new SecretKeyConfigurationError(variable, "must be the base64 of 32 bytes");
  }
  return bytes;
}

/**
 * The key ring the variables hold, or null when `SECRET_KEK_ID` is unset or empty: the
 * installation then keeps no stored secrets. Refused: a `SECRET_KEK_ID` that is not a kid or
 * names no key, and any `SECRET_KEK_<kid>` that is not the base64 of 32 bytes.
 */
export function secretKeyRingFromEnv(
  variables: Readonly<Record<string, unknown>>,
): SecretProvider | null {
  const encryptingKid = variables[ID_VARIABLE];
  if (encryptingKid === undefined || encryptingKid === "") return null;
  if (typeof encryptingKid !== "string" || !KID.test(encryptingKid) || encryptingKid === "ID") {
    throw new SecretKeyConfigurationError(ID_VARIABLE, "must be a kid of letters, digits, and _");
  }
  const keys = new Map<string, Uint8Array>();
  for (const [variable, value] of Object.entries(variables)) {
    if (!variable.startsWith(VARIABLE_PREFIX) || variable === ID_VARIABLE) continue;
    if (typeof value !== "string" || value === "") continue;
    keys.set(variable.slice(VARIABLE_PREFIX.length), keyOf(variable, value));
  }
  if (!keys.has(encryptingKid)) {
    throw new SecretKeyConfigurationError(
      ID_VARIABLE,
      `names ${VARIABLE_PREFIX}${encryptingKid}, which is not set`,
    );
  }
  return { encryptingKid, getKey: async (kid) => keys.get(kid) ?? null };
}
