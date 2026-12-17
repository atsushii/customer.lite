// SPDX-License-Identifier: AGPL-3.0-only
import type { AlertOf, StepCommit } from "./context";
import { INTEGRITY_CONFIRM_MS } from "./schedule";

/** The integrity job's steps: the read, the probe after a refused read, and both again to confirm. */
export const INTEGRITY_STEP = {
  read: null,
  probe: "probe",
  confirm: "confirm",
  confirmProbe: "confirm_probe",
} as const;

/**
 * A verified domain's identity found gone, the first time: it keeps sending, the operator is
 * alerted, and the integrity read confirms an hour later before it is revoked (ADR 0039's amendment).
 */
export function confirmGoneLater(now: number): Pick<StepCommit, "next"> & { alerts: AlertOf[] } {
  return {
    next: {
      kind: "check_integrity",
      step: INTEGRITY_STEP.confirm,
      nextAt: now + INTEGRITY_CONFIRM_MS,
    },
    alerts: [{ condition: "provisioning:check_integrity:failed", providerReason: "identity_gone" }],
  };
}
