// SPDX-License-Identifier: AGPL-3.0-only
import cloudflare_txt_records from "./fixtures/cloudflare/txt_records.json" with { type: "json" };
import cloudflare_txt_split from "./fixtures/cloudflare/txt_split.json" with { type: "json" };
import cloudflare_txt_via_cname from "./fixtures/cloudflare/txt_via_cname.json" with { type: "json" };
import cloudflare_cname from "./fixtures/cloudflare/cname.json" with { type: "json" };
import cloudflare_mx from "./fixtures/cloudflare/mx.json" with { type: "json" };
import cloudflare_a from "./fixtures/cloudflare/a.json" with { type: "json" };
import cloudflare_nodata from "./fixtures/cloudflare/nodata.json" with { type: "json" };
import cloudflare_nxdomain from "./fixtures/cloudflare/nxdomain.json" with { type: "json" };
import cloudflare_servfail from "./fixtures/cloudflare/servfail.json" with { type: "json" };
import google_txt_records from "./fixtures/google/txt_records.json" with { type: "json" };
import google_txt_split from "./fixtures/google/txt_split.json" with { type: "json" };
import google_txt_via_cname from "./fixtures/google/txt_via_cname.json" with { type: "json" };
import google_cname from "./fixtures/google/cname.json" with { type: "json" };
import google_mx from "./fixtures/google/mx.json" with { type: "json" };
import google_a from "./fixtures/google/a.json" with { type: "json" };
import google_nodata from "./fixtures/google/nodata.json" with { type: "json" };
import google_nxdomain from "./fixtures/google/nxdomain.json" with { type: "json" };
import google_servfail from "./fixtures/google/servfail.json" with { type: "json" };

// A stubbed `fetch` for the DoH adapter: CI never queries a real resolver (ADR 0039). The
// fixtures were recorded from Cloudflare's and Google's JSON APIs on 2026-11-28, with their
// names and values replaced by `.test` ones and their shapes kept: Cloudflare quotes each TXT
// string and writes question names without the root dot; Google joins a record's strings
// unquoted and writes the root dot. The MX fixtures keep the shape both wrote for a public MX on
// that date (`<preference> <exchange>.`), with the name replaced. The A fixtures (2026-11-29) are
// written in the same shapes, not recorded: a proxied name's addresses are the DNS host's, so a
// recording would hold an operator's; they use documentation addresses (RFC 5737).

export type DohFlavor = "cloudflare" | "google";

const FIXTURES = {
  cloudflare: {
    txt_records: cloudflare_txt_records,
    txt_split: cloudflare_txt_split,
    txt_via_cname: cloudflare_txt_via_cname,
    cname: cloudflare_cname,
    mx: cloudflare_mx,
    a: cloudflare_a,
    nodata: cloudflare_nodata,
    nxdomain: cloudflare_nxdomain,
    servfail: cloudflare_servfail,
  },
  google: {
    txt_records: google_txt_records,
    txt_split: google_txt_split,
    txt_via_cname: google_txt_via_cname,
    cname: google_cname,
    mx: google_mx,
    a: google_a,
    nodata: google_nodata,
    nxdomain: google_nxdomain,
    servfail: google_servfail,
  },
} satisfies Record<DohFlavor, Record<string, unknown>>;

/** The recorded answer of `flavor` to the lookup of a contract scenario, as its body. */
export function fixture(flavor: DohFlavor, scenario: keyof (typeof FIXTURES)[DohFlavor]): string {
  return JSON.stringify(FIXTURES[flavor][scenario]);
}

export interface SeenDohRequest {
  url: URL;
  accept: string | null;
  method: string;
  redirect: RequestRedirect | undefined;
}

export interface DohFetchStub {
  fetch: typeof fetch;
  seen: SeenDohRequest[];
}

/** A fetch that answers each request with `respond`, and records what it saw. */
export function stubDohFetch(
  respond: (request: SeenDohRequest, init: RequestInit | undefined) => Response | Promise<Response>,
): DohFetchStub {
  const seen: SeenDohRequest[] = [];
  const stubbed = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const s: SeenDohRequest = {
      url: new URL(request.url),
      accept: request.headers.get("accept"),
      method: request.method,
      redirect: init?.redirect,
    };
    seen.push(s);
    return respond(s, init);
  };
  return { fetch: stubbed as typeof fetch, seen };
}

export function dnsJson(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/dns-json" } });
}
