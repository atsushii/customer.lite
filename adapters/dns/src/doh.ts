// SPDX-License-Identifier: AGPL-3.0-only
import {
  dnsNameKey,
  type DnsLookup,
  type DnsRecordType,
  type DnsResolver,
} from "@customer-lite/core";
import { z } from "zod";

// DnsResolver over DNS over HTTPS, JSON API (ADR 0039): one GET per lookup with
// `accept: application/dns-json`, as Cloudflare's and Google's resolvers answer it. Never
// retried, redirects not followed, and every answer that is not a well-formed NOERROR or
// NXDOMAIN is `unavailable`. It logs nothing: the name is personal data (ADR 0032).

/** A public resolver, used when `DOH_URL` is not set. */
export const DEFAULT_DOH_URL = "https://cloudflare-dns.com/dns-query";

/** How long the resolver has to answer one lookup, body included. */
export const DOH_TIMEOUT_MS = 5_000;

/** A DNS JSON answer is a few kilobytes; a longer body is not one, and is not read past this. */
const MAX_RESPONSE_BYTES = 64 * 1024;

const RR_TYPE: Record<DnsRecordType, number> = { TXT: 16, CNAME: 5, MX: 15, A: 1 };
/** MX data as both resolvers write it: a 16-bit preference, one space, the exchange. */
const MX_DATA = /^(\d{1,5}) (\S+)$/;
const NOERROR = 0;
const NXDOMAIN = 3;

const answerRecord = z.object({ name: z.string(), type: z.number().int(), data: z.string() });
type AnswerRecord = z.infer<typeof answerRecord>;

// One malformed entry makes the answer unreadable (`unavailable`): leaving it out could turn
// two DMARC records into one, or a record the user published into `missing`.
const dnsJsonAnswer = z.object({
  Status: z.number().int(),
  TC: z.boolean().optional(),
  Answer: z.array(answerRecord).optional(),
});

export interface DohDnsResolverOptions {
  /** The resolver's JSON API endpoint (`DOH_URL`); one that does not parse or is not `https:` throws here. */
  url: string;
  /** The platform's fetch when unset; a stand-in in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const UNAVAILABLE: DnsLookup = { outcome: "unavailable" };

export function createDohDnsResolver(options: DohDnsResolverOptions): DnsResolver {
  const endpoint = new URL(options.url);
  if (endpoint.protocol !== "https:") throw new TypeError("The DoH URL must be https");
  const network = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DOH_TIMEOUT_MS;
  return {
    async lookup(name, type) {
      const url = new URL(endpoint);
      url.searchParams.set("name", name);
      url.searchParams.set("type", type);
      let body: string | null;
      try {
        const signal = AbortSignal.timeout(timeoutMs);
        const response = await network(url, {
          method: "GET",
          headers: { accept: "application/dns-json" },
          redirect: "manual",
          signal,
        });
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => {});
          return UNAVAILABLE;
        }
        body = await readBounded(response, signal);
      } catch {
        // A timeout or a network error. Its text can hold the name, so it goes nowhere.
        return UNAVAILABLE;
      }
      return body === null ? UNAVAILABLE : readAnswer(body, name, type);
    },
  };
}

/**
 * The body as text, or null when it is longer than `MAX_RESPONSE_BYTES`. The timeout covers the
 * read too: on abort the read is cancelled and rejects, whatever the runtime does with the body.
 */
async function readBounded(response: Response, signal: AbortSignal): Promise<string | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => {
      reader.cancel().catch(() => {});
      reject(new Error("timeout"));
    };
  });
  aborted.catch(() => {});
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function readAnswer(body: string, name: string, type: DnsRecordType): DnsLookup {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return UNAVAILABLE;
  }
  const parsed = dnsJsonAnswer.safeParse(json);
  if (!parsed.success || parsed.data.TC === true) return UNAVAILABLE;
  const { Status, Answer = [] } = parsed.data;
  if (Status === NXDOMAIN) return { outcome: "none" };
  if (Status !== NOERROR) return UNAVAILABLE;
  const { data, throughCname } = recordsAt(Answer, name, type);
  if (data.length === 0) return { outcome: "none" };
  if (type === "MX") {
    const exchanges = data.map(mxExchange);
    if (exchanges.some((e) => e === null)) return UNAVAILABLE;
    return { outcome: "found", values: exchanges as string[], throughCname };
  }
  return {
    outcome: "found",
    values: type === "TXT" ? data.map(txtText) : data,
    throughCname,
  };
}

/**
 * The data of the records of `type` that answer `name`: owned by `name` itself, or for TXT by
 * the end of the CNAME chain the answer gives from it. Records owned by any other name are not
 * part of the answer and are ignored. `throughCname` says a CNAME was followed.
 */
function recordsAt(
  answer: readonly AnswerRecord[],
  name: string,
  type: DnsRecordType,
): { data: string[]; throughCname: boolean } {
  let owner = dnsNameKey(name);
  // Set once any CNAME is followed: a loop can end back on `name`, which still owns no TXT.
  let throughCname = false;
  // TXT only: an SPF or DMARC record may be delegated by a CNAME. MX never is: a MAIL FROM name
  // must hold its own MX, so a CNAME there leaves the MX `missing` (ADR 0039). A is asked for only
  // to find a proxied name, whose addresses the name itself owns.
  if (type === "TXT") {
    // Each step follows one CNAME; a chain is never longer than the answer.
    for (let step = 0; step < answer.length; step += 1) {
      const alias = answer.find((r) => r.type === RR_TYPE.CNAME && dnsNameKey(r.name) === owner);
      if (alias === undefined) break;
      owner = dnsNameKey(alias.data);
      throughCname = true;
    }
  }
  const data = answer
    .filter((r) => r.type === RR_TYPE[type] && dnsNameKey(r.name) === owner)
    .map((r) => r.data);
  return { data, throughCname };
}

/** The exchange of MX data, or null when it is not a preference and an exchange. */
function mxExchange(data: string): string | null {
  const match = MX_DATA.exec(data);
  if (match === null || Number(match[1]) > 0xffff) return null;
  return match[2]!;
}

/**
 * The text of a TXT record: its character strings joined. Cloudflare writes each string in
 * quotes, with `\"`, `\\`, and `\DDD` escapes, separated by spaces; Google writes the joined
 * text unquoted. The dialect is inferred from the data: data that is a well-formed sequence of
 * quoted strings is read as one, anything else is the text as written.
 */
function txtText(data: string): string {
  return data.startsWith('"') ? (quotedStrings(data) ?? data) : data;
}

function quotedStrings(data: string): string | null {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  let i = 0;
  while (i < data.length) {
    if (data[i] !== '"') return null;
    i += 1;
    for (;;) {
      if (i >= data.length) return null;
      if (data[i] === '"') break;
      if (data[i] === "\\") {
        i += 1;
        const digits = data.slice(i, i + 3);
        if (/^[0-9]{3}$/.test(digits) && Number(digits) <= 255) {
          bytes.push(Number(digits));
          i += 3;
          continue;
        }
        if (i >= data.length || /^[0-9]/.test(digits)) return null;
      }
      const char = String.fromCodePoint(data.codePointAt(i)!);
      bytes.push(...encoder.encode(char));
      i += char.length;
    }
    i += 1; // the closing quote
    if (i < data.length) {
      if (data[i] !== " ") return null;
      while (data[i] === " ") i += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
