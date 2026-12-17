// SPDX-License-Identifier: AGPL-3.0-only
import {
  describeSystemMailer,
  type ContractSystemMailScenario,
} from "@customer-lite/testing-contracts";
import { createRecordingSystemMailer } from "../src/index";

const recipientPrefix = {
  accepted: "",
  rejected: "reject+",
  unknown: "unknown+",
} satisfies Record<ContractSystemMailScenario, string>;

describeSystemMailer("recording fake", () => {
  const from = "system@example.test";
  const mailer = createRecordingSystemMailer({ from });
  return {
    mailer,
    from,
    arrange: (scenario, mail) => ({ ...mail, to: `${recipientPrefix[scenario]}${mail.to}` }),
    attempts: () => mailer.attempts.length,
    lastReceived: () => {
      const last = mailer.attempts.at(-1)?.mail;
      if (last === undefined) return null;
      // The steering prefix is the fake's, not the mail's.
      return { ...last, to: last.to.replace(/^(reject|unknown)\+/, "") };
    },
  };
});
