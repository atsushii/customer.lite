// SPDX-License-Identifier: AGPL-3.0-only
import type { AbuseScreening } from "../extensions/abuse-screening";
import { logError } from "../log";

// How `sendingDomains.add` asks the abuse screen (ADR 0039): fail closed. A
// screen that throws, or answers anything but a decision, refuses the add, and
// the action raises the operator alert `provisioning:screening:failed`; a
// lookalike domain passes every other check, and the user can retry. Nothing
// here logs the domain, which can be personal data (ADR 0032).

/**
 * What the screen decided for an add. The action answers `sending_domain_refused` for `refused`
 * and `failed` alike, and raises an operator alert for `failed`.
 */
export type SendingDomainScreening = "allowed" | "refused" | "failed";

/** The shape of a reason code. Anything else is never logged, since it could name the domain. */
const REASON_CODE = /^[a-z0-9_]{1,64}$/;

/**
 * Screens `domain` for `sendingDomains.add`, failing closed. A refusal is logged by workspace ID
 * and reason code only; a failure by workspace ID only, without the error, whose message could
 * name the domain. The screen's answer is read once, inside the guard, so no getter of an
 * implementation's answer can throw past it or change between check and log.
 */
export async function screenSendingDomain(
  screening: AbuseScreening,
  request: { workspaceId: string; domain: string },
): Promise<SendingDomainScreening> {
  const { workspaceId } = request;
  let decision: unknown;
  let reason: unknown;
  try {
    const answer: unknown = await screening.screenSendingDomain(request);
    if (typeof answer === "object" && answer !== null) {
      ({ decision, reason } = answer as { decision?: unknown; reason?: unknown });
    }
  } catch {
    decision = undefined;
  }
  if (decision === "allow") return "allowed";
  if (decision === "refuse") {
    const code = typeof reason === "string" && REASON_CODE.test(reason) ? reason : "invalid_reason";
    logError(`sending domain refused by screening: workspace ${workspaceId}, reason ${code}`);
    return "refused";
  }
  logError(`sending domain screening failed: workspace ${workspaceId}`);
  return "failed";
}
