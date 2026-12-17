// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALERT_WINDOW_MS,
  controlPlaneAlert,
  controlPlaneIncidentId,
  incidentId,
  noControlPlaneAlerts,
  raiseControlPlaneAlert,
} from "../src/index";

// The control plane's operator alerts (ADR 0038, ADR 0068): one incident per condition,
// organization, and hour window, so the minute job raising the same failure every minute is one
// incident for the implementation to raise once; and raising never throws into its caller.

const HOUR = Date.UTC(2027, 1, 20, 9);

afterEach(() => vi.restoreAllMocks());

describe("a control-plane alert", () => {
  it("keys repeats within the hour as one incident, and the next hour as another", () => {
    const first = controlPlaneAlert("allowance_push_failed", HOUR + 60_000, null, ["org_a"]);
    const again = controlPlaneAlert("allowance_push_failed", HOUR + ALERT_WINDOW_MS - 1, null, [
      "org_b",
    ]);
    const later = controlPlaneAlert("allowance_push_failed", HOUR + ALERT_WINDOW_MS, null);
    expect(first.incident).toEqual({
      condition: "allowance_push_failed",
      organizationId: null,
      windowStart: HOUR,
    });
    expect(controlPlaneIncidentId(again.incident)).toBe(controlPlaneIncidentId(first.incident));
    expect(controlPlaneIncidentId(later.incident)).not.toBe(controlPlaneIncidentId(first.incident));
  });

  it("is a separate incident per organization and per condition, and never a message incident", () => {
    const a = controlPlaneAlert("billing_mail_no_admin", HOUR, "org_a");
    const b = controlPlaneAlert("billing_mail_no_admin", HOUR, "org_b");
    const failed = controlPlaneAlert("billing_mail_failed", HOUR, "org_a");
    expect(a.organizationIds).toEqual(["org_a"]);
    const ids = new Set([a, b, failed].map((x) => controlPlaneIncidentId(x.incident)));
    expect(ids.size).toBe(3);
    const message = incidentId({
      provider: null,
      condition: "failed:provider_unavailable",
      providerReason: null,
      windowStart: HOUR,
    });
    expect(ids.has(message)).toBe(false);
  });

  it("is raised without throwing when the implementation rejects, logging only its condition", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const alert = controlPlaneAlert("billing_mail_failed", HOUR, "org_a");
    await expect(
      raiseControlPlaneAlert({ raise: async () => Promise.reject(new Error("down")) }, alert),
    ).resolves.toBeUndefined();
    expect(log.mock.calls.flat().join(" ")).toContain("billing_mail_failed");
    await expect(raiseControlPlaneAlert(noControlPlaneAlerts, alert)).resolves.toBeUndefined();
  });
});
