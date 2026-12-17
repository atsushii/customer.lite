// SPDX-License-Identifier: AGPL-3.0-only
import type { SystemMail, SystemMailer, SystemMailResult } from "@customer-lite/core";

/**
 * A fake system mailer for tests and local development. It never sends mail;
 * it records each attempt, so a test can read what a person was sent.
 *
 * Recipients steer the outcome: a local part starting with `reject+` is
 * rejected, and `unknown+` is a lost response.
 */
export interface RecordingSystemMailer extends SystemMailer {
  /** Every attempt, with the mail as the service would receive it and its outcome, in order. */
  readonly attempts: readonly {
    mail: SystemMail & { from: string };
    result: SystemMailResult;
  }[];
}

export function createRecordingSystemMailer(options: { from: string }): RecordingSystemMailer {
  const attempts: RecordingSystemMailer["attempts"][number][] = [];
  let accepted = 0;
  const outcome = (to: string): SystemMailResult => {
    const local = to.split("@")[0] ?? "";
    if (local.startsWith("reject+")) return { status: "rejected", providerReason: "fake_rejected" };
    if (local.startsWith("unknown+"))
      return { status: "unknown", providerReason: "fake_lost_response" };
    accepted += 1;
    return { status: "accepted", providerMessageId: `fake-system-${accepted}` };
  };
  return {
    attempts,
    async send(mail) {
      const result = outcome(mail.to);
      attempts.push({ mail: { ...mail, from: options.from }, result });
      return result;
    },
  };
}
