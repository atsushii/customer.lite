// SPDX-License-Identifier: AGPL-3.0-only
import { recordChange } from "../changes/record";
import type { ProjectCommand, ProjectTx } from "../ports";
import type { CallerPrincipalRef } from "../records";
import { DEFAULT_TRACKING, sameTracking, type TrackingSettings } from "../tracking/settings";

/** The project's tracking settings (ADR 0046): `DEFAULT_TRACKING` until the project sets them. */
export async function projectTracking(tx: ProjectTx): Promise<TrackingSettings> {
  return (await tx.projectSettings.getTracking()) ?? { ...DEFAULT_TRACKING };
}

export const getTrackingSettings: ProjectCommand<Record<string, never>, TrackingSettings> = (tx) =>
  projectTracking(tx);

/**
 * Replaces the project's tracking settings and answers them as stored. A change of what is tracked
 * is recorded as one by `by` (ADR 0057); setting the values in effect records none, but is still
 * stored, so a project that chose the defaults keeps them if the defaults change.
 */
export const setTrackingSettings: ProjectCommand<
  TrackingSettings & { by: CallerPrincipalRef },
  TrackingSettings
> = async (tx, input, env) => {
  const tracking = { opens: input.opens, clicks: input.clicks };
  const before = await projectTracking(tx);
  await tx.projectSettings.setTracking(tracking);
  if (!sameTracking(before, tracking)) {
    await recordChange(tx, env, env.clock.now(), input.by, {
      kind: "tracking_changed",
      workflowId: null,
      tracking,
    });
  }
  return tracking;
};
