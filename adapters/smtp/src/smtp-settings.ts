// SPDX-License-Identifier: AGPL-3.0-only
import { isIPv4 } from "node:net";

// The SMTP settings of a container installation (ADR 0079 decision 21). We parse
// SMTP_URL ourselves rather than handing it to nodemailer, which would read
// options such as `tls.rejectUnauthorized` or a proxy from its query.

/** A missing or malformed setting. The message names the variable, never its value (ADR 0032). */
export class SmtpSystemMailConfigurationError extends Error {
  override readonly name = "SmtpSystemMailConfigurationError";
  constructor(
    readonly variable: string,
    readonly problem: string,
  ) {
    super(`${variable} ${problem}`);
  }
}

/** Where system mail goes, and how the mailer signs in there. */
export interface SmtpServerSettings {
  /** `true`: TLS from the first byte (`smtps`); `false`: STARTTLS, which is required (`smtp`). */
  secure: boolean;
  host: string;
  port: number;
  auth?: { user: string; pass: string };
}

const DEFAULT_PORT = { "smtps:": 465, "smtp:": 587 } as const;

/**
 * Parses `smtps://user:pass@host[:port]` or `smtp://user:pass@host[:port]`.
 * A query, fragment, or path is refused, as are credentials with one half missing.
 */
export function parseSmtpUrl(value: string): SmtpServerSettings {
  const refuse = (problem: string) => new SmtpSystemMailConfigurationError("SMTP_URL", problem);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // The URL parser's error carries the input, so it is not kept as a cause.
    throw refuse("is not a URL");
  }
  if (url.protocol !== "smtps:" && url.protocol !== "smtp:")
    throw refuse("must start with smtps:// or smtp://");
  // `URL.search` is empty for a bare `?`, so the raw value is checked as well.
  if (url.search !== "" || value.includes("?")) throw refuse("must not have a query");
  if (url.hash !== "" || value.includes("#")) throw refuse("must not have a fragment");
  if (url.pathname !== "" && url.pathname !== "/") throw refuse("must not have a path");
  if (url.hostname === "") throw refuse("has no host");
  if (url.port === "0") throw refuse("must not have port 0");
  if ((url.username === "") !== (url.password === ""))
    throw refuse("must have both a user and a password, or neither");

  let auth: SmtpServerSettings["auth"];
  if (url.username !== "") {
    try {
      auth = { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) };
    } catch {
      throw refuse("has malformed percent-encoding in its credentials");
    }
  }
  return {
    secure: url.protocol === "smtps:",
    host: url.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: url.port === "" ? DEFAULT_PORT[url.protocol] : Number(url.port),
    ...(auth === undefined ? {} : { auth }),
  };
}

/**
 * The loopback address to dial for `host`, or undefined when `host` is not a
 * loopback host: `localhost` (dialled as 127.0.0.1, never looked up), an address
 * in 127.0.0.0/8, or `::1`. A loopback server's certificate is not verified
 * (ADR 0079 decision 21): no one else is on that path, and a local relay rarely
 * holds a certificate a public authority signed.
 */
export function loopbackAddress(host: string): string | undefined {
  const name = host.toLowerCase();
  if (name === "localhost") return "127.0.0.1";
  if (name === "::1" || (isIPv4(name) && name.startsWith("127."))) return name;
  return undefined;
}
