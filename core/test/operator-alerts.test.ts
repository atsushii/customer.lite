// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  ALERT_CONDITIONS,
  incidentId,
  noOperatorAlerts,
  PROVISIONING_ALERT_CONDITIONS,
  provisioningAlertOccurrence,
  type AlertIncidentKey,
} from "../src/extensions/operator-alerts";
import { alertConditionOf } from "../src/messages/alerts";
import type { MessageStatus } from "../src/messages/states";
import type { MessageRecord } from "../src/records";

// Which message outcomes alert the operator (ADR 0034, ADR 0038), and the
// no-op default of the extension point.

const STATUSES: MessageStatus[] = [
  { state: "queued", reason: null },
  { state: "queued", reason: "provider_retryable" },
  { state: "queued", reason: "provider_unavailable" },
  { state: "waiting", reason: "plan_limit" },
  { state: "sending", reason: null },
  { state: "accepted", reason: null },
  { state: "unknown", reason: "lease_expired" },
  { state: "unknown", reason: "adapter_error" },
  { state: "unknown", reason: "provider" },
  { state: "failed", reason: "provider_rejected" },
  { state: "failed", reason: "provider_unavailable" },
  { state: "failed", reason: "retries_exhausted" },
  { state: "failed", reason: "outcome_unknown" },
  { state: "skipped", reason: "unsubscribed" },
  { state: "skipped", reason: "sender_not_verified" },
];

const withStatus = (status: MessageStatus, providerReason: string | null) =>
  ({ ...status, providerReason }) as MessageRecord;

describe("alert conditions", () => {
  it("alerts exactly the outcomes of ADR 0034 and ADR 0012, and a rejection only as a bad request", () => {
    const alerting = STATUSES.map((s) => alertConditionOf(withStatus(s, "bad_request"))).filter(
      (c) => c !== null,
    );
    expect(alerting).toEqual([
      "queued:provider_unavailable",
      "unknown:lease_expired",
      "unknown:adapter_error",
      "unknown:provider",
      "failed:provider_rejected",
      "failed:provider_unavailable",
      "failed:retries_exhausted",
      "failed:outcome_unknown",
    ]);
    expect(
      alertConditionOf(
        withStatus({ state: "failed", reason: "provider_rejected" }, "message_rejected"),
      ),
    ).toBeNull();
    // Every condition but these three, raised by provider events and due work, is raised by an outcome.
    const eventConditions = [
      "accepted:send_event_missing",
      "accepted:late",
      "bounced:account_suppression_list",
    ];
    expect(new Set([...alerting, ...eventConditions])).toEqual(new Set(ALERT_CONDITIONS));
  });
});

describe("the default operator alerts", () => {
  it("raises nothing and never fails", async () => {
    const key: AlertIncidentKey = {
      provider: "fake",
      condition: "unknown:provider",
      providerReason: "timeout",
      windowStart: 0,
    };
    await expect(
      noOperatorAlerts.raise([
        {
          v: 1,
          kind: "alert",
          incident: key,
          workspaceId: "w",
          projectId: "p",
          messageId: "m",
          at: 0,
        },
      ]),
    ).resolves.toBeUndefined();
  });
});

describe("incident IDs", () => {
  it("are equal for equal keys and differ in each field", () => {
    const key: AlertIncidentKey = {
      provider: "ses",
      condition: "queued:provider_unavailable",
      providerReason: "sending_paused",
      windowStart: 3_600_000,
    };
    expect(incidentId({ ...key })).toBe(incidentId(key));
    for (const other of [
      { ...key, provider: "fake" },
      { ...key, condition: "failed:provider_unavailable" as const },
      { ...key, providerReason: null },
      { ...key, windowStart: 7_200_000 },
    ]) {
      expect(incidentId(other)).not.toBe(incidentId(key));
    }
  });
});

describe("provisioning occurrences (ADR 0039)", () => {
  const input: Parameters<typeof provisioningAlertOccurrence>[0] = {
    provider: "ses",
    condition: "provisioning:create_domain:failed",
    providerReason: "limit_exceeded",
    workspaceId: "wsp_a",
    domainId: "sdm_a",
    at: 3_600_000 + 59 * 60_000,
  };

  it("carry ADR 0038's incident key, in the hour window of their time", () => {
    expect(provisioningAlertOccurrence(input)).toEqual({
      v: 1,
      kind: "provisioning_alert",
      incident: {
        provider: "ses",
        condition: "provisioning:create_domain:failed",
        providerReason: "limit_exceeded",
        windowStart: 3_600_000,
      },
      workspaceId: "wsp_a",
      domainId: "sdm_a",
      at: 3_600_000 + 59 * 60_000,
    });
  });

  it("are one incident across workspaces and domains, and another for each key field", () => {
    const id = (change: Partial<typeof input>) =>
      incidentId(provisioningAlertOccurrence({ ...input, ...change }).incident);
    expect(id({ workspaceId: "wsp_b", domainId: null })).toBe(id({}));
    for (const change of [
      { provider: null },
      { condition: "provisioning:tenant:failed" } as const,
      { providerReason: null },
      { at: 7_200_000 },
    ]) {
      expect(id(change)).not.toBe(id({}));
    }
  });

  it("never carry provider text: a reason that is not an adapter's code is replaced before the outbox", () => {
    expect(
      provisioningAlertOccurrence({ ...input, providerReason: "Identity customer.example exists" })
        .incident.providerReason,
    ).toBe("invalid_provider_reason");
  });

  it("report conditions of their own closed list, which no message condition shares", () => {
    for (const condition of PROVISIONING_ALERT_CONDITIONS) {
      expect(condition).toMatch(/^provisioning:[a-z_]+:[a-z_]+$/);
    }
    const messages: readonly string[] = ALERT_CONDITIONS;
    expect(PROVISIONING_ALERT_CONDITIONS.filter((c) => messages.includes(c))).toEqual([]);
    expect(new Set(PROVISIONING_ALERT_CONDITIONS).size).toBe(PROVISIONING_ALERT_CONDITIONS.length);
  });

  it("are raised by the default as nothing, and it forgets nothing, never failing", async () => {
    await expect(
      noOperatorAlerts.raiseProvisioning([provisioningAlertOccurrence(input)]),
    ).resolves.toBeUndefined();
    await expect(noOperatorAlerts.forgetWorkspace("wsp_a")).resolves.toBeUndefined();
  });
});
