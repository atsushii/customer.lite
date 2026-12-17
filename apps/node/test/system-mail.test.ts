// SPDX-License-Identifier: AGPL-3.0-only
import { ConfigurationError } from "@customer-lite/composition";
import type { SystemMailer } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import type { Environment } from "../src/environment";
import { createBackgroundWork, nodePortsFor } from "../src/ports";
import { apiWithoutDatabase, noDatabase } from "./without-database";

// System mail's settings on Node (ADR 0079, decision 21), parsed once per environment, which on
// Node lasts the process: not once per mail.

const mail = { to: "ada@example.test", subject: "Hi", text: "Hello", html: "<p>Hello</p>" };

function portsWith(transport: (env: Environment) => SystemMailer) {
  return nodePortsFor(
    {
      clock: { now: () => 0 },
      pools: { control: noDatabase, executor: noDatabase, purge: noDatabase, queues: noDatabase },
      dashboardDirectory: null,
      systemMailTransport: transport,
    },
    createBackgroundWork(),
  );
}

const env: Environment = Object.freeze({
  APP_ORIGIN: "https://app.example.test",
  SYSTEM_MAIL_FROM: "system@example.test",
});

describe("system mail on Node", () => {
  it("builds its transport once per environment, however many mails go out", async () => {
    let built = 0;
    const portsOf = portsWith(() => {
      built += 1;
      return { send: async () => ({ status: "accepted", providerMessageId: "m" }) };
    });
    const ports = portsOf(env);
    await ports.deferredSystemMailer.send(mail);
    await ports.deferredSystemMailer.send(mail);
    await ports.systemMailerNow().send(mail);
    ports.invitationDelivery();
    expect(built).toBe(1);
  });

  it("refuses each mail naming the setting, after reading the settings once", async () => {
    let built = 0;
    const ports = portsWith(() => {
      built += 1;
      throw new ConfigurationError("SMTP_URL", "is not set");
    })(env);
    for (let i = 0; i < 2; i++) {
      expect(await ports.deferredSystemMailer.send(mail)).toEqual({
        status: "rejected",
        providerReason: "SMTP_URL_not_configured",
      });
    }
    expect(() => ports.systemMailerNow()).toThrow(/SMTP_URL is not set/);
    expect(built).toBe(1);
  });
});

describe("the request side's settings on Node", () => {
  it("are read once per environment, not on every request", async () => {
    const reads = { count: 0 };
    const settings: Environment = Object.freeze({
      APP_ORIGIN: "https://app.example.test",
      // Approvals answered in the response: the wiring needs no system mail.
      SEND_APPROVAL_DELIVERY: "response",
    });
    const env: Environment = new Proxy(settings, {
      get(target, name: string) {
        if (name === "EMAIL_PROVIDER") reads.count += 1;
        return target[name];
      },
    });
    const api = apiWithoutDatabase(() => env);
    const unauthorized = () =>
      api(new Request("https://app.example.test/api/customers/ada"), "203.0.113.7");
    expect((await unauthorized()).status).toBe(401);
    const afterFirst = reads.count;
    expect(afterFirst).toBeGreaterThan(0);
    expect((await unauthorized()).status).toBe(401);
    expect(reads.count).toBe(afterFirst);
  });
});
