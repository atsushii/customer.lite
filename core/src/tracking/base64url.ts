// SPDX-License-Identifier: AGPL-3.0-only
// base64url without padding (RFC 4648 §5), for tracking tokens. Core has no
// platform types (ADR 0018), so no `btoa`, `TextEncoder`, or `Buffer`: payloads
// are ASCII by construction, and each character is one byte.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VALUE_OF = new Map([...ALPHABET].map((char, value) => [char, value]));

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += ALPHABET[a >> 2]!;
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    if (b !== undefined) out += ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    if (c !== undefined) out += ALPHABET[c & 63]!;
  }
  return out;
}

/** The bytes of an ASCII string; throws on any other character, which a payload never holds. */
export function asciiToBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) throw new Error("tracking tokens and their keys are ASCII");
    bytes[i] = code;
  }
  return bytes;
}

/**
 * The ASCII string `encoded` holds, or null when `encoded` is not the one
 * base64url spelling of an ASCII string: a character outside the alphabet, an
 * impossible length, unused bits that are not zero, or a byte above 0x7f.
 */
export function base64UrlToAscii(encoded: string): string | null {
  if (encoded.length % 4 === 1) return null;
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < encoded.length; i += 1) {
    const value = VALUE_OF.get(encoded[i]!);
    if (value === undefined) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const byte = (buffer >> bits) & 0xff;
      if (byte > 0x7f) return null;
      out += String.fromCharCode(byte);
      buffer &= (1 << bits) - 1;
    }
  }
  return buffer === 0 ? out : null;
}
