// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import type { ApiAction } from "./define";

// What a refused call says of a field its input does not define, so an AI
// assistant corrects its call rather than believing the field was stored.

/** A field name compared without case, '_' or '-': `idempotency_key` is `idempotencyKey`. */
const loose = (key: string) => key.toLowerCase().replace(/[_-]/g, "");

/** The one of `names` that `key` is, compared without case, '_' or '-'; undefined if none. */
export const looseMatch = (key: string, names: readonly string[]) =>
  names.find((name) => loose(name) === loose(key));

/**
 * The message of `key`, an unknown field of the action's input (at its top
 * level when `topLevel`): it is not a field, the field it misspells, or else
 * what the action's `unknownFieldHint` says of it.
 */
export function unknownFieldMessage(action: ApiAction, topLevel: boolean, key: string): string {
  if (!topLevel) return "is not a field of this object";
  const notAField = `is not a field of ${action.name}`;
  const fields = action.input instanceof z.ZodObject ? Object.keys(action.input.shape) : [];
  const meant = looseMatch(key, fields);
  if (meant !== undefined) return `${notAField}; did you mean ${meant}?`;
  const hint = action.unknownFieldHint?.(key);
  return hint === undefined ? notAField : `${notAField}: ${hint}`;
}
