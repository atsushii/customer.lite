// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDohDnsResolver } from "../src/index";
import { dnsJson, fixture, stubDohFetch } from "./doh-fetch-stub";

// The DoH adapter beyond the contract: the request it makes, and every way an answer can fail
// to be one, each `unavailable` after a single request and never a throw (ADR 0039).

const RESOLVER_URL = "https://doh.example.test/dns-query";

function answering(body: string, status = 200) {
  const stub = stubDohFetch(() => dnsJson(body, status));
  return { stub, resolver: createDohDnsResolver({ url: RESOLVER_URL, fetch: stub.fetch }) };
}

const txtAnswer = (...data: string[]) =>
  JSON.stringify({
    Status: 0,
    Question: [{ name: "example.test", type: 16 }],
    Answer: data.map((d) => ({ name: "example.test", type: 16, TTL: 60, data: d })),
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the DoH request", () => {
  it("is one GET of the JSON API for the name and type, with redirects not followed", async () => {
    const { stub, resolver } = answering(fixture("cloudflare", "cname"));
    await resolver.lookup("t1._domainkey.example.test", "CNAME");
    expect(stub.seen).toHaveLength(1);
    const [seen] = stub.seen;
    expect(seen!.method).toBe("GET");
    expect(seen!.redirect).toBe("manual");
    expect(seen!.accept).toBe("application/dns-json");
    expect(`${seen!.url.origin}${seen!.url.pathname}`).toBe(RESOLVER_URL);
    expect(Object.fromEntries(seen!.url.searchParams)).toEqual({
      name: "t1._domainkey.example.test",
      type: "CNAME",
    });
  });

  it("keeps the query of a configured URL and sets its own name and type", async () => {
    const stub = stubDohFetch(() => dnsJson(fixture("google", "txt_records")));
    const resolver = createDohDnsResolver({
      url: `${RESOLVER_URL}?ct=x&name=other`,
      fetch: stub.fetch,
    });
    await resolver.lookup("_customer-lite.example.test", "TXT");
    expect(Object.fromEntries(stub.seen[0]!.url.searchParams)).toEqual({
      ct: "x",
      name: "_customer-lite.example.test",
      type: "TXT",
    });
  });

  it("refuses a URL that does not parse, or is not https, when it is built", () => {
    expect(() => createDohDnsResolver({ url: "not a url" })).toThrow();
    expect(() => createDohDnsResolver({ url: "http://doh.example.test/dns-query" })).toThrow();
  });
});

describe("TXT data", () => {
  it("reads quoted strings with escapes, as Cloudflare writes them", async () => {
    const { resolver } = answering(txtAnswer(String.raw`"a \"b\" c\\d" "\065\066C"`));
    expect(await resolver.lookup("example.test", "TXT")).toEqual({
      outcome: "found",
      throughCname: false,
      values: ['a "b" c\\dABC'],
    });
  });

  it("takes unquoted data as the record's text, as Google writes it", async () => {
    const { resolver } = answering(txtAnswer("v=spf1 -all"));
    expect(await resolver.lookup("example.test", "TXT")).toEqual({
      outcome: "found",
      throughCname: false,
      values: ["v=spf1 -all"],
    });
  });

  it("takes data that is not well-formed quoted strings as written", async () => {
    for (const data of [
      String.raw`"open`,
      String.raw`"a" b`,
      String.raw`"\12"`,
      String.raw`"a"x"b"`,
    ]) {
      const { resolver } = answering(txtAnswer(data));
      expect(await resolver.lookup("example.test", "TXT")).toEqual({
        outcome: "found",
        throughCname: false,
        values: [data],
      });
    }
  });

  it("keeps the other records when one of them is malformed", async () => {
    const { resolver } = answering(txtAnswer(String.raw`"open`, '"v=spf1 -all"'));
    expect(await resolver.lookup("example.test", "TXT")).toEqual({
      outcome: "found",
      throughCname: false,
      values: [String.raw`"open`, "v=spf1 -all"],
    });
  });

  it("keeps a character outside the BMP after a backslash whole", async () => {
    const { resolver } = answering(txtAnswer(String.raw`"a\😀b"`));
    expect(await resolver.lookup("example.test", "TXT")).toEqual({
      outcome: "found",
      throughCname: false,
      values: ["a😀b"],
    });
  });
});

describe("the records that answer the name", () => {
  const answer = (...records: { name: string; type: number; data: string }[]) =>
    JSON.stringify({ Status: 0, Answer: records.map((r) => ({ ...r, TTL: 60 })) });

  it("ignores records owned by another name", async () => {
    const { resolver } = answering(
      answer({ name: "other.test", type: 16, data: '"customer-lite-domain-verification=tok_b"' }),
    );
    expect(await resolver.lookup("_customer-lite.example.test", "TXT")).toEqual({
      outcome: "none",
    });
  });

  it("follows the CNAME chain the answer gives, matching names in any case, and says so", async () => {
    const { resolver } = answering(
      answer(
        { name: "WWW.example.test.", type: 5, data: "edge.example.test." },
        { name: "edge.example.test.", type: 5, data: "host.cdn.test." },
        { name: "host.cdn.test.", type: 16, data: '"site=1"' },
        { name: "unrelated.test.", type: 16, data: '"site=2"' },
      ),
    );
    expect(await resolver.lookup("www.example.test", "TXT")).toEqual({
      outcome: "found",
      throughCname: true,
      values: ["site=1"],
    });
  });

  it("ends on a CNAME loop in the answer", async () => {
    const { resolver } = answering(
      answer(
        { name: "a.example.test", type: 5, data: "b.example.test." },
        { name: "b.example.test", type: 5, data: "a.example.test." },
      ),
    );
    expect(await resolver.lookup("a.example.test", "TXT")).toEqual({ outcome: "none" });
  });

  it("says a TXT was reached through a CNAME even when a loop ends back on the name", async () => {
    for (const records of [
      [
        { name: "a.example.test", type: 5, data: "a.example.test." },
        { name: "a.example.test", type: 16, data: '"tok"' },
      ],
      [
        { name: "a.example.test", type: 5, data: "b.example.test." },
        { name: "b.example.test", type: 5, data: "a.example.test." },
        { name: "a.example.test", type: 16, data: '"tok"' },
        { name: "b.example.test", type: 16, data: '"x"' },
      ],
    ]) {
      const { resolver } = answering(answer(...records));
      const lookup = await resolver.lookup("a.example.test", "TXT");
      expect(lookup).toMatchObject({ outcome: "found", throughCname: true });
    }
  });

  it("is none for a TXT lookup whose answer holds only the CNAME it followed", async () => {
    const { resolver } = answering(
      answer({ name: "www.example.test", type: 5, data: "example.test." }),
    );
    expect(await resolver.lookup("www.example.test", "TXT")).toEqual({ outcome: "none" });
  });

  it("gives only the CNAME of the name itself, not one further along a chain", async () => {
    const { resolver } = answering(
      answer(
        { name: "t1._domainkey.example.test", type: 5, data: "t1.dkim.provider.test." },
        { name: "t1.dkim.provider.test", type: 5, data: "elsewhere.test." },
      ),
    );
    expect(await resolver.lookup("t1._domainkey.example.test", "CNAME")).toEqual({
      outcome: "found",
      throughCname: false,
      values: ["t1.dkim.provider.test."],
    });
  });
});

describe("MX data", () => {
  const mxAnswer = (...data: string[]) =>
    JSON.stringify({
      Status: 0,
      Answer: data.map((d) => ({ name: "mail.example.test", type: 15, TTL: 60, data: d })),
    });

  it("gives each exchange without its preference, in the answer's order", async () => {
    const { resolver } = answering(mxAnswer("20 b.mx.test.", "10 A.mx.test"));
    expect(await resolver.lookup("mail.example.test", "MX")).toEqual({
      outcome: "found",
      throughCname: false,
      values: ["b.mx.test.", "A.mx.test"],
    });
  });

  it("is unavailable when any MX data is not a preference and an exchange", async () => {
    for (const data of ["mx.test.", "ten mx.test.", "10", "10 mx.test. extra", "70000 mx.test."]) {
      const { resolver } = answering(mxAnswer("10 ok.mx.test.", data));
      expect(await resolver.lookup("mail.example.test", "MX")).toEqual({
        outcome: "unavailable",
      });
    }
  });

  it("gives a null MX's root exchange as written", async () => {
    const { resolver } = answering(mxAnswer("0 ."));
    expect(await resolver.lookup("mail.example.test", "MX")).toEqual({
      outcome: "found",
      throughCname: false,
      values: ["."],
    });
  });

  it("does not follow a CNAME for MX: a MAIL FROM name must hold its own MX", async () => {
    const { resolver } = answering(
      JSON.stringify({
        Status: 0,
        Answer: [
          { name: "mail.example.test", type: 5, TTL: 60, data: "elsewhere.test." },
          { name: "elsewhere.test", type: 15, TTL: 60, data: "10 mx.elsewhere.test." },
        ],
      }),
    );
    expect(await resolver.lookup("mail.example.test", "MX")).toEqual({ outcome: "none" });
  });
});

describe("A data", () => {
  it("gives only the addresses the name owns: a DNS-only CNAME's target is not a proxied name", async () => {
    const { resolver } = answering(
      JSON.stringify({
        Status: 0,
        Answer: [
          { name: "mail.example.test", type: 5, TTL: 60, data: "elsewhere.test." },
          { name: "elsewhere.test", type: 1, TTL: 60, data: "192.0.2.1" },
        ],
      }),
    );
    expect(await resolver.lookup("mail.example.test", "A")).toEqual({ outcome: "none" });
  });
});

describe("an answer that is not one", () => {
  const unavailable = { outcome: "unavailable" };

  it.each([
    ["an HTTP error", fixture("cloudflare", "txt_records"), 500],
    ["a redirect", "", 302],
    ["a body that is not JSON", "<html>blocked</html>", 200],
    ["JSON without a Status", JSON.stringify({ Answer: [] }), 200],
    ["a refused query", JSON.stringify({ Status: 5 }), 200],
    ["a truncated answer", JSON.stringify({ Status: 0, TC: true, Answer: [] }), 200],
    ["an Answer that is not a list", JSON.stringify({ Status: 0, Answer: {} }), 200],
    [
      "one malformed record among good ones",
      JSON.stringify({
        Status: 0,
        Answer: [{ type: 16 }, { name: "example.test", type: 16, TTL: 60, data: '"v=spf1 -all"' }],
      }),
      200,
    ],
  ])("is unavailable for %s, after one request", async (_, body, status) => {
    const { stub, resolver } = answering(body, status);
    expect(await resolver.lookup("example.test", "TXT")).toEqual(unavailable);
    expect(stub.seen).toHaveLength(1);
  });

  it("is unavailable for a body over the size limit, read no further than the limit", async () => {
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(32));
      },
      cancel() {
        cancelled = true;
      },
    });
    const stub = stubDohFetch(() => new Response(endless, { status: 200 }));
    const resolver = createDohDnsResolver({ url: RESOLVER_URL, fetch: stub.fetch });
    expect(await resolver.lookup("example.test", "TXT")).toEqual(unavailable);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(70);
  });

  it("is unavailable, without reading, for a declared length over the limit", async () => {
    const stub = stubDohFetch(
      () =>
        new Response(txtAnswer('"a"'), {
          status: 200,
          headers: { "content-length": String(1024 * 1024) },
        }),
    );
    const resolver = createDohDnsResolver({ url: RESOLVER_URL, fetch: stub.fetch });
    expect(await resolver.lookup("example.test", "TXT")).toEqual(unavailable);
  });

  it("is unavailable when the network fails, and never throws", async () => {
    const stub = stubDohFetch(() => {
      throw new TypeError("network error for _customer-lite.example.test");
    });
    const resolver = createDohDnsResolver({ url: RESOLVER_URL, fetch: stub.fetch });
    expect(await resolver.lookup("_customer-lite.example.test", "TXT")).toEqual(unavailable);
    expect(stub.seen).toHaveLength(1);
  });

  it("gives up after the timeout", async () => {
    const stub = stubDohFetch(
      (_, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
        }),
    );
    const resolver = createDohDnsResolver({ url: RESOLVER_URL, fetch: stub.fetch, timeoutMs: 20 });
    expect(await resolver.lookup("example.test", "TXT")).toEqual(unavailable);
  });

  it("gives up when the body stalls after the headers", async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"Status":0,'));
      },
    });
    const stub = stubDohFetch(() => new Response(stalled, { status: 200 }));
    const resolver = createDohDnsResolver({ url: RESOLVER_URL, fetch: stub.fetch, timeoutMs: 20 });
    expect(await resolver.lookup("example.test", "TXT")).toEqual(unavailable);
  });

  it("never logs, so no name reaches a log (ADR 0032)", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const stub = stubDohFetch(() => {
      throw new TypeError("network error for _customer-lite.example.test");
    });
    await createDohDnsResolver({ url: RESOLVER_URL, fetch: stub.fetch }).lookup(
      "example.test",
      "TXT",
    );
    await answering("not json").resolver.lookup("example.test", "TXT");
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
