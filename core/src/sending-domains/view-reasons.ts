// SPDX-License-Identifier: AGPL-3.0-only
// Why a sending domain failed, as users see it (ADR 0077): on its view and in the errors that
// name it. A stored reason users can act on is shown as it is; any other, such as a provider's
// code for the installation's credentials, is `setup_failed`. The stored reason is open, since a
// provider's codes are, so this falls back rather than listing every stored reason; the operator's
// provisioning alert carries the code.

/** The stored reasons shown as they are. */
const SHOWN_AS_STORED = ["domain_in_use", "revoked"] as const;

/** Every reason a failed domain shows users. */
export const SENDING_DOMAIN_FAILURE_VIEW_REASONS = [...SHOWN_AS_STORED, "setup_failed"] as const;
export type SendingDomainFailureViewReason = (typeof SENDING_DOMAIN_FAILURE_VIEW_REASONS)[number];

/** A stored failure reason as users see it. */
export function sendingDomainFailureViewReason(stored: string): SendingDomainFailureViewReason {
  return (SHOWN_AS_STORED as readonly string[]).includes(stored)
    ? (stored as SendingDomainFailureViewReason)
    : "setup_failed";
}
