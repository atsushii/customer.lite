// SPDX-License-Identifier: AGPL-3.0-only
import type { SystemMail } from "@customer-lite/core";
import { createServer, type Server } from "node:net";
import { networkInterfaces } from "node:os";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSmtpSystemMailer, type SmtpServerSettings } from "../src/index";
import { makeTestCertificate, startTestSmtpServer, type TestSmtpServer } from "./test-smtp-server";

// Outcomes, TLS, and logging of the SMTP system mailer beyond the port contract
// (ADR 0079 decision 21), each against a local test server.

const certificate = makeTestCertificate();
const credentials = { user: "smtp-user-7f3a", pass: "smtp-pass-9c1e" };
const from = "system@example.test";
const mail: SystemMail = {
  to: "person@example.test",
  subject: "Your sign-in code",
  text: "Your code is 482913.",
};

// An address of this machine that is not a loopback address, to show that the
// certificate is verified there; absent on a machine with no network interface.
const externalAddress = Object.values(networkInterfaces())
  .flat()
  .find((i) => i !== undefined && !i.internal && i.family === "IPv4")?.address;

let implicit: TestSmtpServer;
let starttls: TestSmtpServer;
let plaintext: TestSmtpServer;

beforeAll(async () => {
  [implicit, starttls, plaintext] = await Promise.all([
    startTestSmtpServer({ certificate, tls: "implicit", credentials }),
    startTestSmtpServer({ certificate, tls: "starttls", credentials }),
    startTestSmtpServer({ certificate, tls: "none", credentials }),
  ]);
});
afterAll(() => Promise.all([implicit, starttls, plaintext].map((s) => s.close())));

/** Every console call, from any method, so a library's own logging shows up too. */
function captureConsole(): unknown[][] {
  const calls: unknown[][] = [];
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const)
    vi.spyOn(console, method).mockImplementation((...data) => void calls.push(data));
  return calls;
}
afterEach(() => vi.restoreAllMocks());

function mailer(server: TestSmtpServer, settings: Partial<SmtpServerSettings> = {}, ca?: string) {
  return createSmtpSystemMailer({
    server: {
      secure: server === implicit,
      host: "localhost",
      port: server.port,
      auth: credentials,
      ...settings,
    },
    from,
    // Undefined: trust the test certificate; "": trust only Node's bundle.
    ...(ca === undefined ? { ca: certificate.cert } : ca === "" ? {} : { ca }),
    timeoutMs: 1_000,
  });
}

describe("SMTP system mailer", () => {
  it("sends over STARTTLS, authenticating only once the connection is encrypted", async () => {
    starttls.arrange({ kind: "accept" });
    const before = starttls.received().length;
    const result = await mailer(starttls).send(mail);
    expect(result.status).toBe("accepted");
    expect(starttls.received().slice(before)).toEqual([
      expect.objectContaining({ envelopeFrom: from, envelopeTo: [mail.to], to: mail.to }),
    ]);
    expect(starttls.authAttempts().every((a) => a.secure)).toBe(true);
  });

  it("refuses a server that does not offer STARTTLS, before any credential or mail is sent", async () => {
    const auths = plaintext.authAttempts().length;
    const transactions = plaintext.transactions();
    const result = await mailer(plaintext).send(mail);
    expect(result).toEqual({ status: "rejected", providerReason: "tls_failed" });
    expect(plaintext.authAttempts().length).toBe(auths);
    expect(plaintext.transactions()).toBe(transactions);
  });

  it("skips certificate verification to a loopback host only", async () => {
    // The test certificate is signed by itself and trusted by no one: only a loopback host takes it.
    for (const host of ["localhost", "127.0.0.1"]) {
      implicit.arrange({ kind: "accept" });
      expect((await mailer(implicit, { host }, "").send(mail)).status).toBe("accepted");
    }
  });

  it.skipIf(externalAddress === undefined)(
    "verifies the certificate of a host that is not a loopback host",
    async () => {
      const external = await startTestSmtpServer({
        certificate,
        tls: "implicit",
        credentials,
        listenHost: externalAddress,
      });
      try {
        for (const ca of ["", certificate.cert]) {
          const result = await mailer(external, { secure: true, host: externalAddress }, ca).send(
            mail,
          );
          expect(result.status).toBe("rejected");
        }
        expect(external.authAttempts()).toEqual([]);
        expect(external.transactions()).toBe(0);
      } finally {
        await external.close();
      }
    },
  );

  it("is rejected with the reply code when the server refuses the recipient", async () => {
    implicit.arrange({ kind: "reject-recipient", code: 550, message: `no such user ${mail.to}` });
    expect(await mailer(implicit).send(mail)).toEqual({
      status: "rejected",
      providerReason: "smtp_550",
    });
  });

  it("is rejected when the server defers the mail at the end of DATA", async () => {
    implicit.arrange({ kind: "reject-data", code: 451, message: "try again later" });
    expect(await mailer(implicit).send(mail)).toEqual({
      status: "rejected",
      providerReason: "smtp_451",
    });
  });

  it("is unknown when the server never answers the end of DATA", async () => {
    implicit.arrange({ kind: "silent-after-data" });
    expect(await mailer(implicit).send(mail)).toEqual({
      status: "unknown",
      providerReason: "timeout",
    });
  });

  it("is unknown when the connection drops after DATA", async () => {
    implicit.arrange({ kind: "reset-after-data" });
    expect(await mailer(implicit).send(mail)).toEqual({
      status: "unknown",
      providerReason: "connection_lost",
    });
  });

  it("is rejected when the connection drops before the mail is sent", async () => {
    implicit.arrange({ kind: "reset-at-recipient" });
    expect(await mailer(implicit).send(mail)).toEqual({
      status: "rejected",
      providerReason: "connection_lost",
    });
  });

  it("is rejected with the reply code when the server refuses the sender", async () => {
    implicit.arrange({ kind: "reject-sender", code: 553, message: "sender refused" });
    expect(await mailer(implicit).send(mail)).toEqual({
      status: "rejected",
      providerReason: "smtp_553",
    });
  });

  it("is rejected when the server falls silent before the mail is sent", async () => {
    implicit.arrange({ kind: "silent-at-recipient" });
    expect(await mailer(implicit).send(mail)).toEqual({
      status: "rejected",
      providerReason: "timeout",
    });
  });

  it("ends an attempt at its deadline, however the server keeps it alive", async () => {
    // The server's silence is shorter than the idle timeouts, so only the deadline ends it.
    for (const [kind, status] of [
      ["silent-at-recipient", "rejected"],
      ["silent-after-data", "unknown"],
    ] as const) {
      implicit.arrange({ kind });
      const slow = createSmtpSystemMailer({
        server: { secure: true, host: "localhost", port: implicit.port, auth: credentials },
        from,
        ca: certificate.cert,
        timeoutMs: 60_000,
        deadlineMs: 300,
      });
      expect(await slow.send(mail)).toEqual({ status, providerReason: "timeout" });
    }
  });

  it("is rejected when the server cannot be reached", async () => {
    const closed: Server = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const address = closed.address();
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    if (address === null || typeof address === "string") throw new Error("no port");
    expect(await mailer(implicit, { port: address.port }).send(mail)).toEqual({
      status: "rejected",
      providerReason: "connection_failed",
    });
  });

  it("is rejected when the credentials are refused, and logs neither of them", async () => {
    const logged = captureConsole();
    const result = await mailer(implicit, {
      auth: { user: credentials.user, pass: "wrong-pass-x" },
    }).send(mail);
    expect(result).toEqual({ status: "rejected", providerReason: "auth_failed" });
    const shown = JSON.stringify(logged);
    for (const secret of [credentials.user, credentials.pass, "wrong-pass-x"])
      expect(shown).not.toContain(secret);
  });

  it("sends a recipient that is not a single address nowhere", async () => {
    const transactions = implicit.transactions();
    for (const to of ["a@example.test, b@example.test", "a@example.test\r\nBcc: b@example.test"]) {
      expect(await mailer(implicit).send({ ...mail, to })).toEqual({
        status: "rejected",
        providerReason: "invalid_recipient",
      });
    }
    expect(implicit.transactions()).toBe(transactions);
  });

  it("logs nothing of its own on success, and a failure only by outcome and code", async () => {
    const logged = captureConsole();
    implicit.arrange({ kind: "accept" });
    await mailer(implicit).send(mail);
    expect(logged).toEqual([]);
    implicit.arrange({ kind: "reject-data", code: 554, message: `refused ${mail.to}` });
    await mailer(implicit).send(mail);
    expect(logged).toEqual([["system mail not sent: rejected smtp_554"]]);
  });

  it("refuses a sender that is not a single address", () => {
    expect(() =>
      createSmtpSystemMailer({
        server: { secure: true, host: "localhost", port: 465 },
        from: "Customer.lite <system@example.test>",
      }),
    ).toThrow("SYSTEM_MAIL_FROM is not a single email address");
  });
});
