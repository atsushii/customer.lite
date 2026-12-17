// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A tracking setting a composition root cannot run with (ADR 0055): `variable` names the setting
 * and `problem` says what is wrong, never its value or a secret, so each target reports it in its
 * own way.
 */
export class TrackingSettingError extends Error {
  override readonly name = "TrackingSettingError";
  constructor(
    readonly variable: "TRACKING_ORIGIN" | "TRACKING_SIGNING_KEYS",
    readonly problem: string,
  ) {
    super(`${variable} ${problem}`);
  }
}
