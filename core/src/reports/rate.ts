// SPDX-License-Identifier: AGPL-3.0-only
// A rate in a report (ADR 0047): the count, the count it is taken out of, the
// name of that denominator, and the value. The value is null when the
// denominator is 0, so "no messages" never reads as "0%".

export interface Rate<Of extends string = string> {
  count: number;
  outOf: number;
  /** What `outOf` counts, such as `sent`. */
  of: Of;
  /** `count / outOf`, from 0 to 1; null when `outOf` is 0. */
  value: number | null;
}

export function rate<Of extends string>(count: number, outOf: number, of: Of): Rate<Of> {
  return { count, outOf, of, value: outOf === 0 ? null : count / outOf };
}
