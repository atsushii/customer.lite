// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { messageVerdict, type Verdict } from "../src/pages/messages/message-verdict";
import type { MessageWithRunLog } from "../src/project/project-client";
import { SKIPPED } from "./customer-fixtures";

type Evidence = Pick<MessageWithRunLog, "state" | "reason" | "deliveryStatus"> &
  Partial<Pick<MessageWithRunLog, "runLog">>;

/** A message as core writes it: the state, its reason and the delivery result set together. */
function message({ runLog = [], ...evidence }: Evidence): MessageWithRunLog {
  return { ...SKIPPED, attemptCount: 1, ...evidence, runLog, engagements: [] };
}

const said = (text: string): Verdict["detail"] => ({ text, raw: false });

describe("a message's verdict", () => {
  it.each<[Evidence, Verdict]>([
    [
      { state: "accepted", reason: null, deliveryStatus: null },
      { words: "Sent", tone: "hollow", detail: said("no delivery result yet") },
    ],
    [
      { state: "accepted", reason: null, deliveryStatus: "delivered" },
      { words: "Delivered", tone: "success", detail: null },
    ],
    [
      { state: "accepted", reason: null, deliveryStatus: "delayed" },
      { words: "Sent", tone: "hollow", detail: said("delivery delayed") },
    ],
    [
      { state: "accepted", reason: null, deliveryStatus: "soft_bounced" },
      { words: "Sent", tone: "hollow", detail: said("soft bounce") },
    ],
    // A complaint means the customer got the mail, and marked it as spam.
    [
      { state: "accepted", reason: null, deliveryStatus: "complained" },
      { words: "Delivered", tone: "danger", detail: said("marked as spam") },
    ],
    [
      { state: "accepted", reason: null, deliveryStatus: "bounced" },
      { words: "Not delivered", tone: "danger", detail: said("bounced") },
    ],
    [
      { state: "accepted", reason: null, deliveryStatus: "content_rejected" },
      { words: "Not delivered", tone: "danger", detail: said("content rejected") },
    ],
    [
      { state: "queued", reason: null, deliveryStatus: null },
      { words: "Not sent yet", tone: "hollow", detail: null },
    ],
    [
      { state: "queued", reason: "unavailable", deliveryStatus: null },
      { words: "Not sent yet", tone: "hollow", detail: said("sending was unavailable") },
    ],
    [
      { state: "waiting", reason: "plan_limit", deliveryStatus: null },
      { words: "Not sent yet", tone: "hollow", detail: said("plan limit reached") },
    ],
    [
      { state: "sending", reason: null, deliveryStatus: null },
      { words: "Sending now", tone: "hollow", detail: null },
    ],
    [
      { state: "skipped", reason: "suppressed", deliveryStatus: null },
      { words: "Not sent", tone: "hollow", detail: said("address suppressed") },
    ],
    [
      { state: "failed", reason: "rejected", deliveryStatus: null },
      { words: "Not sent", tone: "danger", detail: said("it was rejected") },
    ],
    // core/src/ports.ts: unavailable is a definite refusal before the message was taken.
    [
      { state: "failed", reason: "unavailable", deliveryStatus: null },
      { words: "Not sent", tone: "danger", detail: said("sending was unavailable") },
    ],
    [
      { state: "failed", reason: "retries_exhausted", deliveryStatus: null },
      { words: "Not sent", tone: "danger", detail: said("no retries left") },
    ],
  ])("of %o is %o", (evidence, verdict) => {
    expect(messageVerdict(message(evidence))).toEqual(verdict);
  });

  // ADR 0012: an unknown outcome is never reported as not sent.
  it.each<[Evidence, Verdict]>([
    [
      { state: "unknown", reason: "unconfirmed", deliveryStatus: null },
      {
        words: "May have been sent",
        tone: "hollow",
        detail: said("the send got no clear answer"),
      },
    ],
    [
      { state: "failed", reason: "outcome_unknown", deliveryStatus: null },
      { words: "May have been sent", tone: "danger", detail: said("the outcome stayed unknown") },
    ],
  ])("never calls an unknown outcome not sent (%o)", (evidence, verdict) => {
    expect(messageVerdict(message(evidence))).toEqual(verdict);
  });

  // Only the reasons known to mean no send say "Not sent".
  it("never calls a failure it does not know not sent", () => {
    expect(
      messageVerdict(
        message({
          state: "failed",
          reason: "new_reason",
          deliveryStatus: null,
        } as unknown as Evidence),
      ),
    ).toEqual({ words: "Failed", tone: "danger", detail: { text: "new_reason", raw: true } });
  });

  it("shows a reason it does not know as the API gives it", () => {
    expect(
      messageVerdict(
        message({
          state: "skipped",
          reason: "new_reason",
          deliveryStatus: null,
        } as unknown as Evidence),
      ),
    ).toEqual({ words: "Not sent", tone: "hollow", detail: { text: "new_reason", raw: true } });
  });

  it("does not say a delivery result it does not know means sent", () => {
    const deferred = { state: "accepted", reason: null, deliveryStatus: "deferred" } as unknown;
    expect(messageVerdict(message(deferred as Evidence))).toEqual({
      words: "Delivery result",
      tone: "hollow",
      detail: { text: "deferred", raw: true },
    });
  });

  // The provider's events set the delivery result whatever the state is
  // (core/src/commands/provider-events.ts), so the result decides before the state.
  it.each<[Evidence, Verdict]>([
    [
      { state: "failed", reason: "outcome_unknown", deliveryStatus: "delivered" },
      { words: "Delivered", tone: "success", detail: null },
    ],
    [
      { state: "unknown", reason: "unconfirmed", deliveryStatus: "bounced" },
      { words: "Not delivered", tone: "danger", detail: said("bounced") },
    ],
  ])("lets a delivery result decide, whatever the state (%o)", (evidence, verdict) => {
    expect(messageVerdict(message(evidence))).toEqual(verdict);
  });

  it("says a send the provider confirmed late was sent", () => {
    const late = message({
      state: "failed",
      reason: "outcome_unknown",
      deliveryStatus: null,
      runLog: [{ stepId: SKIPPED.stepId, outcome: "accepted:late", at: 2 }],
    });
    expect(messageVerdict(late)).toEqual({
      words: "Sent",
      tone: "hollow",
      detail: said("the provider confirmed the send late"),
    });
  });

  it("does not take another step's late confirmation as this message's", () => {
    const other = message({
      state: "failed",
      reason: "outcome_unknown",
      deliveryStatus: null,
      runLog: [{ stepId: "another-send", outcome: "accepted:late", at: 2 }],
    });
    expect(messageVerdict(other).words).toBe("May have been sent");
  });
});
