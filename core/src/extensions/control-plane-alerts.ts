// SPDX-License-Identifier: AGPL-3.0-only
// The control plane's operator alerts (ADR 0038, ADR 0068): what the control plane itself alerts
// the operator to, beside the message outcomes that project stores raise through
// `OperatorAlerts`. Core raises each occurrence directly, outside any transaction; none waits in
// an outbox, so an occurrence that is not raised is raised again by the next one of its incident.
// The default raises nothing: self-hosted installations have no budget and no billing.

import { logError } from "../log";
import { ALERT_WINDOW_MS } from "./operator-alerts";

/**
 * What an occurrence reports: `allowance_push_failed`, a run of the minute job that failed, or
 * pushed an organization's allowance that failed (ADR 0068, "A failed run raises an operator
 * alert"); `allowance_push_backlog`, a run that reached its bound and left organizations due;
 * `allowance_push_refused`, an allowance the organization's budget refused; `billing_mail_no_admin`,
 * a billing mail to an organization with no admin whose address is verified, so it reached no
 * one; `billing_mail_failed`, a billing mail that some or all of the organization's admins did
 * not receive; `stripe_price_mismatch`, a configured subscription price that the processor refused;
 * `credit_purchase_unattributed`, a verified credit-pack payment event that granted nothing because
 * the processor did not confirm it or it matches no checkout the control plane recorded (ADR 0068,
 * amendment of 2026-12-06); `credit_grant_voided`, a refund or dispute of a credit purchase's
 * payment that voided unused credits of its grant; `credit_dispute_won`, a dispute won after it
 * voided credits, which are not restored, so the operator decides whether to grant them again by
 * hand (ADR 0063, amendment of 2026-12-09).
 */
export const CONTROL_PLANE_ALERT_CONDITIONS = [
  "allowance_push_failed",
  "allowance_push_backlog",
  "allowance_push_refused",
  "billing_mail_no_admin",
  "billing_mail_failed",
  "stripe_price_mismatch",
  "credit_purchase_unattributed",
  "credit_grant_voided",
  "credit_dispute_won",
] as const;
export type ControlPlaneAlertCondition = (typeof CONTROL_PLANE_ALERT_CONDITIONS)[number];

/** What makes occurrences one incident: within ALERT_WINDOW_MS, the same condition and organization. */
export interface ControlPlaneIncidentKey {
  condition: ControlPlaneAlertCondition;
  /** The organization it concerns; null for an installation-wide incident. */
  organizationId: string | null;
  /** The start of the ALERT_WINDOW_MS window the occurrence falls in, in milliseconds since the epoch. */
  windowStart: number;
}

/** One occurrence. It holds IDs and codes only: no address, content, or provider text (ADR 0032). */
export interface ControlPlaneAlert {
  incident: ControlPlaneIncidentKey;
  /** The organizations it names, such as those whose push failed in a run; at most a run's bound. */
  organizationIds: readonly string[];
  /** When it occurred, in milliseconds since the epoch. */
  at: number;
}

/**
 * Raises the control plane's operator alerts. Deduplication by incident is the implementation's:
 * the minute job raises the same incident every minute while it lasts, with the same key.
 */
export interface ControlPlaneAlerts {
  /** A rejection is logged by the caller and changes nothing it was doing. */
  raise(alert: ControlPlaneAlert): Promise<void>;
}

/** The default: raises nothing. */
export const noControlPlaneAlerts: ControlPlaneAlerts = { async raise() {} };

/** The occurrence of `condition` at `at`, keyed by its hour window. */
export function controlPlaneAlert(
  condition: ControlPlaneAlertCondition,
  at: number,
  organizationId: string | null,
  organizationIds: readonly string[] = organizationId === null ? [] : [organizationId],
): ControlPlaneAlert {
  const windowStart = Math.floor(at / ALERT_WINDOW_MS) * ALERT_WINDOW_MS;
  return { incident: { condition, organizationId, windowStart }, organizationIds, at };
}

/** The incident key as one string, equal for equal keys and never a message incident's. */
export function controlPlaneIncidentId(key: ControlPlaneIncidentKey): string {
  return JSON.stringify(["control_plane", key.condition, key.organizationId, key.windowStart]);
}

/** Raises the alert; a failure is logged, never thrown, so no caller is held up by it. */
export async function raiseControlPlaneAlert(
  alerts: ControlPlaneAlerts,
  alert: ControlPlaneAlert,
): Promise<void> {
  try {
    await alerts.raise(alert);
  } catch (error) {
    logError(`the operator alert ${alert.incident.condition} was not raised`, error);
  }
}
