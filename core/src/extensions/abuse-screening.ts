// SPDX-License-Identifier: AGPL-3.0-only
// The abuse screening extension point (ADR 0039): `sendingDomains.add` asks it
// about each domain before the domain's row is written. It runs in process,
// with no network call. Unlike every other extension it fails closed (see
// core/src/sending-domains/screening.ts). The self-hosted default allows every
// domain and never throws.

/**
 * A screen's answer. A reason is one of the implementation's fixed codes, never built from the
 * domain, since it is logged (but never disclosed).
 */
export type ScreeningDecision = { decision: "allow" } | { decision: "refuse"; reason: string };

export interface AbuseScreening {
  /**
   * `domain` is in the normal form of `normalizeSendingDomain`, and is no public suffix. It
   * settles promptly: it makes no network call, and the add waits for it.
   */
  screenSendingDomain(request: { workspaceId: string; domain: string }): Promise<ScreeningDecision>;
}

/** The default: allows every domain. */
export const noAbuseScreening: AbuseScreening = {
  async screenSendingDomain() {
    return { decision: "allow" };
  },
};
