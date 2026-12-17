// SPDX-License-Identifier: AGPL-3.0-only
import {
  describeSystemMailer,
  type ContractSystemMailScenario,
} from "@customer-lite/testing-contracts";
import type { SystemMail } from "@customer-lite/core";
import { createCloudflareSystemMailer } from "../src/index";
import { bindingError, stubSendEmail, type SendEmailBehaviour } from "./send-email-stub";

// The service's errors quote the recipient, subject, and body, as real ones may.
const behaviours = {
  accepted: () => async () => ({ messageId: "<contract-1@example.test>" }),
  rejected: (mail: SystemMail) => async () => {
    throw bindingError(
      "E_RECIPIENT_SUPPRESSED",
      `recipient ${mail.to} is suppressed (${mail.subject}: ${mail.text})`,
    );
  },
  unknown: (mail: SystemMail) => async () => {
    throw bindingError(
      "E_INTERNAL_SERVER_ERROR",
      `could not send ${mail.subject} to ${mail.to}: ${mail.text}`,
    );
  },
} satisfies Record<ContractSystemMailScenario, (mail: SystemMail) => SendEmailBehaviour>;

describeSystemMailer("Cloudflare Email Service (stubbed binding)", () => {
  const from = "system@example.test";
  const stub = stubSendEmail(behaviours.accepted());
  return {
    mailer: createCloudflareSystemMailer({ binding: stub.binding, from }),
    from,
    arrange: (scenario, mail) => {
      stub.arrange(behaviours[scenario](mail));
      return mail;
    },
    attempts: () => stub.received.length,
    lastReceived: () => {
      const last = stub.received.at(-1);
      if (last === undefined) return null;
      return {
        from: last.from as string,
        to: last.to as string,
        subject: last.subject,
        text: last.text!,
        ...(last.html === undefined ? {} : { html: last.html }),
      };
    },
  };
});
