// SPDX-License-Identifier: AGPL-3.0-only
import type { SystemMail } from "@customer-lite/core";
import {
  describeSystemMailer,
  type ContractSystemMailScenario,
} from "@customer-lite/testing-contracts";
import { afterAll, beforeAll } from "vitest";
import { createSmtpSystemMailer } from "../src/index";
import {
  makeTestCertificate,
  startTestSmtpServer,
  type TestServerBehaviour,
  type TestSmtpServer,
} from "./test-smtp-server";

// The service's refusals quote the recipient, subject, and body, as real ones may.
const behaviours = {
  accepted: () => ({ kind: "accept" }),
  rejected: (mail: SystemMail) => ({
    kind: "reject-data",
    code: 554,
    message: `mail to ${mail.to} refused (${mail.subject}: ${mail.text})`,
  }),
  unknown: () => ({ kind: "reset-after-data" }),
} satisfies Record<ContractSystemMailScenario, (mail: SystemMail) => TestServerBehaviour>;

const certificate = makeTestCertificate();
const credentials = { user: "contract-user", pass: "contract-pass" };
let server: TestSmtpServer;

beforeAll(async () => {
  server = await startTestSmtpServer({ certificate, tls: "implicit", credentials });
});
afterAll(() => server.close());

describeSystemMailer("SMTP (local test server)", () => {
  const from = "system@example.test";
  const transactionsBefore = server.transactions();
  const receivedBefore = server.received().length;
  return {
    mailer: createSmtpSystemMailer({
      server: { secure: true, host: "localhost", port: server.port, auth: credentials },
      from,
      ca: certificate.cert,
    }),
    from,
    arrange: (scenario, mail) => {
      server.arrange(behaviours[scenario](mail));
      return mail;
    },
    attempts: () => server.transactions() - transactionsBefore,
    lastReceived: () => {
      const last = server.received().slice(receivedBefore).at(-1);
      if (last === undefined) return null;
      const { envelopeFrom: _from, envelopeTo: _to, ...mail } = last;
      return mail;
    },
  };
});
