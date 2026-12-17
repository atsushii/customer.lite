// SPDX-License-Identifier: AGPL-3.0-only
import type { SendEmailStep } from "../engine/definition";
import type { Attributes, TrackingSettings } from "../records";
import type { SendStream } from "../ports";

export type { TrackingSettings } from "../records";

/**
 * A project that never set its tracking tracks both (the maintainer's decision in ADR 0046), and a new workflow
 * follows its project for both (the amendment of 2026-11-23).
 */
export const DEFAULT_TRACKING: Readonly<TrackingSettings> = Object.freeze({
  opens: true,
  clicks: true,
});

/** Whether two tracking settings track the same things. */
export function sameTracking(a: TrackingSettings, b: TrackingSettings): boolean {
  return a.opens === b.opens && a.clicks === b.clicks;
}

/** The reserved customer attribute that keeps a customer's mail untracked when it is `true` (ADR 0046). */
export const TRACKING_OPT_OUT_ATTRIBUTE = "trackingOptOut";

/**
 * Whether `value` may be written to `trackingOptOut`: absent, a boolean, or null. `customers.upsert`
 * refuses anything else, so the value a customer is written with says what it means.
 */
export function isTrackingOptOutValue(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "boolean";
}

/**
 * Whether a stored `trackingOptOut` keeps the customer untracked: anything but `false`, null, or
 * absent. A value written before `customers.upsert` refused non-booleans, such as `"yes"` or `1`,
 * is read as the opt-out it most likely meant (#166).
 */
function isOptedOut(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

/**
 * Whether one message may carry the pixel (`opens`) and rewritten links
 * (`clicks`) (ADR 0046). Each layer can only turn tracking off: the project's
 * settings, the workflow's settings (amendment of 2026-11-23), the send step's
 * `tracking` (of the run's pinned version), and the customer's `trackingOptOut`.
 * Transactional mail and text-only mail are never tracked. Whether a message
 * was tracked is decided later, by the delivery that adds the pixel and
 * rewrites links, which can only narrow this (ADR 0055).
 */
export function allowedTracking(message: {
  project: TrackingSettings;
  /** The workflow's own settings, where `true` follows the project and `false` turns it off. */
  workflow: TrackingSettings;
  step: Pick<SendEmailStep, "html" | "tracking">;
  customerAttributes: Attributes;
  stream: SendStream;
}): TrackingSettings {
  const { project, workflow, step, customerAttributes, stream } = message;
  const trackable =
    stream === "marketing" &&
    step.html !== undefined &&
    !isOptedOut(customerAttributes[TRACKING_OPT_OUT_ATTRIBUTE]);
  const configured = configuredTracking(project, workflow, step);
  return { opens: trackable && configured.opens, clicks: trackable && configured.clicks };
}

/**
 * What the project's settings, the workflow's, and the send step's `tracking` leave on for the
 * step's messages, before what each message decides: its stream, whether the step has an html,
 * and its customer's opt-out.
 */
export function configuredTracking(
  project: TrackingSettings,
  workflow: TrackingSettings,
  step: Pick<SendEmailStep, "tracking">,
): TrackingSettings {
  return {
    opens: project.opens && workflow.opens && step.tracking?.opens !== false,
    clicks: project.clicks && workflow.clicks && step.tracking?.clicks !== false,
  };
}
