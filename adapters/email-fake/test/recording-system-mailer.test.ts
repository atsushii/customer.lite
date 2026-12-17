// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createRecordingSystemMailer } from "../src/index";

const mail = { to: "approver@example.test", subject: "Approve", text: "Open the link" };

describe("recording system mailer", () => {
  it("records every attempt with its outcome, in order", async () => {
    const mailer = createRecordingSystemMailer({ from: "system@example.test" });
    const accepted = await mailer.send(mail);
    const rejected = await mailer.send({ ...mail, to: "reject+b@example.test" });
    const unknown = await mailer.send({ ...mail, to: "unknown+c@example.test" });
    expect([accepted, rejected, unknown]).toEqual([
      { status: "accepted", providerMessageId: "fake-system-1" },
      { status: "rejected", providerReason: "fake_rejected" },
      { status: "unknown", providerReason: "fake_lost_response" },
    ]);
    expect(mailer.attempts.map((a) => [a.mail.to, a.result.status])).toEqual([
      ["approver@example.test", "accepted"],
      ["reject+b@example.test", "rejected"],
      ["unknown+c@example.test", "unknown"],
    ]);
    expect(mailer.attempts[0]!.mail).toEqual({ ...mail, from: "system@example.test" });
  });
});
