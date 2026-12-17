// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import { SMTPServer, type SMTPServerAuthentication } from "smtp-server";

// A local SMTP server for the adapter's tests: it listens on a loopback port,
// does with each mail what the test arranges, and records what reached it. No
// mail leaves the machine.

/** A certificate for `localhost` and the key it was made with, signed by itself. */
export interface TestCertificate {
  cert: string;
  key: string;
}

/** Makes a short-lived self-signed certificate for `localhost` with the openssl CLI. */
export function makeTestCertificate(): TestCertificate {
  const dir = mkdtempSync(join(tmpdir(), "smtp-test-cert-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost",
      ],
      { stdio: "ignore" },
    );
    return {
      cert: readFileSync(join(dir, "cert.pem"), "utf8"),
      key: readFileSync(join(dir, "key.pem"), "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * What the server does with the next mail:
 * - `accept`: answers 250 to the end of DATA;
 * - `reject-data`: answers `code` to the end of DATA;
 * - `reject-sender`: answers `code` to MAIL FROM;
 * - `reject-recipient`: answers `code` to RCPT TO;
 * - `silent-at-recipient`: never answers RCPT TO;
 * - `reset-at-recipient`: drops the connection at RCPT TO, before DATA;
 * - `reset-after-data`: reads the mail, then drops the connection without a reply;
 * - `silent-after-data`: reads the mail and never replies.
 */
export type TestServerBehaviour =
  | { kind: "accept" }
  | { kind: "reject-data"; code: number; message: string }
  | { kind: "reject-sender"; code: number; message: string }
  | { kind: "reject-recipient"; code: number; message: string }
  | { kind: "silent-at-recipient" }
  | { kind: "reset-at-recipient" }
  | { kind: "reset-after-data" }
  | { kind: "silent-after-data" };

export interface ReceivedMail {
  envelopeFrom: string;
  envelopeTo: string[];
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface TestSmtpServerOptions {
  certificate: TestCertificate;
  /** `implicit`: TLS from the first byte; `starttls`: plaintext that offers STARTTLS; `none`: plaintext only. */
  tls: "implicit" | "starttls" | "none";
  /** Credentials the server accepts; without them it takes mail without AUTH. */
  credentials?: { user: string; pass: string };
  /** The address to listen on; 127.0.0.1 by default. */
  listenHost?: string;
}

export interface TestSmtpServer {
  port: number;
  arrange(behaviour: TestServerBehaviour): void;
  /** Mail transactions begun (MAIL FROM received). */
  transactions(): number;
  /** AUTH attempts, with whether each arrived over TLS. */
  authAttempts(): readonly { user: string; secure: boolean }[];
  received(): readonly ReceivedMail[];
  close(): Promise<void>;
}

const refusal = (code: number, message: string) =>
  Object.assign(new Error(message), { responseCode: code });

export async function startTestSmtpServer(options: TestSmtpServerOptions): Promise<TestSmtpServer> {
  let behaviour: TestServerBehaviour = { kind: "accept" };
  let transactions = 0;
  const authAttempts: { user: string; secure: boolean }[] = [];
  const received: ReceivedMail[] = [];
  const sockets = new Set<Socket>();

  const server = new SMTPServer({
    secure: options.tls === "implicit",
    key: options.certificate.key,
    cert: options.certificate.cert,
    ...(options.tls === "none" ? { disabledCommands: ["STARTTLS"] } : {}),
    authOptional: options.credentials === undefined,
    allowInsecureAuth: true,
    logger: false,
    onAuth(auth: SMTPServerAuthentication, session, callback) {
      authAttempts.push({ user: auth.username ?? "", secure: session.secure });
      const ok =
        options.credentials !== undefined &&
        auth.username === options.credentials.user &&
        auth.password === options.credentials.pass;
      if (!ok) return callback(refusal(535, `bad credentials for ${auth.username}`));
      callback(null, { user: auth.username });
    },
    onMailFrom(_address, _session, callback) {
      transactions += 1;
      if (behaviour.kind === "reject-sender")
        return callback(refusal(behaviour.code, behaviour.message));
      callback();
    },
    onRcptTo(address, _session, callback) {
      if (behaviour.kind === "reject-recipient")
        return callback(refusal(behaviour.code, behaviour.message));
      if (behaviour.kind === "silent-at-recipient") return;
      if (behaviour.kind === "reset-at-recipient") {
        for (const socket of sockets) socket.destroy();
        return;
      }
      callback();
    },
    onData(stream, session, callback) {
      const current = behaviour;
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        switch (current.kind) {
          case "accept":
            void simpleParser(Buffer.concat(chunks)).then((parsed) => {
              const address = (field: typeof parsed.to) =>
                (Array.isArray(field) ? field[0] : field)?.value[0]?.address ?? "";
              received.push({
                envelopeFrom: session.envelope.mailFrom ? session.envelope.mailFrom.address : "",
                envelopeTo: session.envelope.rcptTo.map((r) => r.address),
                from: address(parsed.from),
                to: address(parsed.to),
                subject: parsed.subject ?? "",
                // The parser keeps the line break that ends the body's last line.
                text: (parsed.text ?? "").replace(/\n$/, ""),
                ...(parsed.html === false ? {} : { html: parsed.html }),
              });
              callback(null, "Queued as test-1");
            });
            return;
          case "reject-data":
          case "reject-recipient":
            return callback(refusal(current.code, current.message));
          case "reset-after-data":
            for (const socket of sockets) socket.destroy();
            return;
          // These end the transaction before DATA, so never come here.
          case "silent-after-data":
          case "reject-sender":
          case "silent-at-recipient":
          case "reset-at-recipient":
            return;
        }
      });
    },
  });
  // The raw TCP sockets, so a test can drop a connection mid-transaction.
  server.server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("error", () => {});

  await new Promise<void>((resolve) =>
    server.listen(0, options.listenHost ?? "127.0.0.1", resolve),
  );
  const address = server.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");

  return {
    port: address.port,
    arrange: (next) => (behaviour = next),
    transactions: () => transactions,
    authAttempts: () => authAttempts,
    received: () => received,
    close: async () => {
      // Ended, not destroyed: Node 24.12 crashes (SIGSEGV) when the raw socket
      // under a TLS socket whose handshake failed is destroyed.
      for (const socket of sockets) socket.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
