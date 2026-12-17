// SPDX-License-Identifier: AGPL-3.0-only
import type { TermsAcceptanceStore } from "../ports";

/**
 * The Terms of Service an installation asks its users to accept at sign-up (ADR 0071), from its
 * configuration: never in code.
 */
export interface TermsRequirement {
  /** The Terms' published effective date (ADR 0066), as `YYYY-MM-DD`. */
  version: string;
  /** Where the Terms are published. */
  termsUrl: string;
  /** Where the privacy policy is published. */
  privacyUrl: string;
}

/**
 * Whether an installation asks for the Terms at sign-up, and where it records acceptances (the
 * terms of service extension point, ADR 0071). A value rather than null, so a composition root
 * states the choice and the default is named.
 */
export type TermsOfService =
  { required: false } | ({ required: true; acceptances: TermsAcceptanceStore } & TermsRequirement);

/** The default, a self-hosted installation's: no Terms are asked for, and none are recorded. */
export const noTermsOfService: TermsOfService = { required: false };

/** Whether `value` is a Terms version: the Terms' effective date, a calendar date written `YYYY-MM-DD`. */
export function isTermsVersion(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}
