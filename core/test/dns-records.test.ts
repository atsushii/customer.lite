// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  checkDnsRecordsWith,
  DNS_LOOKUP_CONCURRENCY,
  PROXIED_RECORD_ADVICE,
  dkimRecords,
  dmarcRecord,
  dnsRecordState,
  mailFromRecords,
  ownershipRecord,
  type DnsLookup,
  type DnsResolver,
} from "../src/index";
import { createMemoryDnsResolver } from "../src/testing";

// The records a sending domain needs and what our DNS check sees of each (ADR 0039, "Records
// shown to the user"): present, missing, mismatch, or unchecked when the resolver gave no answer.

const found = (...values: string[]): DnsLookup => ({
  outcome: "found",
  values,
  throughCname: false,
});
const foundThroughCname = (...values: string[]): DnsLookup => ({
  outcome: "found",
  values,
  throughCname: true,
});
const none: DnsLookup = { outcome: "none" };
const unavailable: DnsLookup = { outcome: "unavailable" };

const ownership = ownershipRecord("example.test", "tok_0123abcd");
const [dkim] = dkimRecords("example.test", ["abc123"], "dkim.provider.test");
const dmarc = dmarcRecord("example.test");
const [mailFromMx, mailFromSpf] = mailFromRecords("example.test", "bounce", "us-east-1");

describe("the expected records", () => {
  it("asks for the workspace's ownership TXT at _customer-lite", () => {
    expect(ownership).toEqual({
      purpose: "ownership",
      type: "TXT",
      name: "_customer-lite.example.test",
      value: "customer-lite-domain-verification=tok_0123abcd",
    });
  });

  it("asks for one DKIM CNAME per token, pointing into the signing hosted zone", () => {
    expect(dkimRecords("example.test", ["t1", "t2", "t3"], "dkim.provider.test")).toEqual(
      ["t1", "t2", "t3"].map((token) => ({
        purpose: "dkim",
        type: "CNAME",
        name: `${token}._domainkey.example.test`,
        value: `${token}.dkim.provider.test`,
      })),
    );
  });

  it("recommends a DMARC TXT with p=none", () => {
    expect(dmarc).toEqual({
      purpose: "dmarc",
      type: "TXT",
      name: "_dmarc.example.test",
      value: "v=DMARC1; p=none;",
    });
  });

  it("asks for the custom MAIL FROM's MX to the Region's feedback endpoint and its SPF TXT", () => {
    expect(mailFromRecords("example.test", "bounce", "eu-west-1")).toEqual([
      {
        purpose: "mail_from_mx",
        type: "MX",
        name: "bounce.example.test",
        value: "10 feedback-smtp.eu-west-1.amazonses.com",
      },
      {
        purpose: "mail_from_spf",
        type: "TXT",
        name: "bounce.example.test",
        value: "v=spf1 include:amazonses.com ~all",
      },
    ]);
  });

  it("writes the label in lower case, the normal form of names", () => {
    expect(mailFromRecords("example.test", "Bounce", "us-east-1")[0]!.name).toBe(
      "bounce.example.test",
    );
  });

  it("refuses a MAIL FROM label that is not one DNS label", () => {
    for (const label of ["", "a.b", "-mail", "mail-", "ma il", "x".repeat(64)]) {
      expect(() => mailFromRecords("example.test", label, "us-east-1")).toThrow(RangeError);
    }
  });

  it("refuses a Region that is not a Region name", () => {
    for (const region of ["", "us-east-1.evil.test", "US-EAST-1", "us east 1"]) {
      expect(() => mailFromRecords("example.test", "bounce", region)).toThrow(RangeError);
    }
  });
});

describe("dnsRecordState", () => {
  it("is unchecked when the resolver gave no answer, whatever the record", () => {
    for (const record of [ownership, dkim!, dmarc]) {
      expect(dnsRecordState(record, unavailable)).toBe("unchecked");
    }
  });

  it("is missing when the name has no record of the type", () => {
    for (const record of [ownership, dkim!, dmarc]) {
      expect(dnsRecordState(record, none)).toBe("missing");
      expect(dnsRecordState(record, found())).toBe("missing");
    }
  });

  describe("the ownership TXT", () => {
    it("is present when one of several TXT values is this workspace's", () => {
      expect(
        dnsRecordState(
          ownership,
          found("customer-lite-domain-verification=tok_other", ownership.value, "v=spf1 -all"),
        ),
      ).toBe("present");
    });

    it("is a mismatch when the TXT values hold only another token", () => {
      expect(dnsRecordState(ownership, found("customer-lite-domain-verification=tok_other"))).toBe(
        "mismatch",
      );
    });

    it("compares the joined text of a record split into several strings", () => {
      // The resolver joins a record's strings (the DnsLookup contract); split anywhere, it matches.
      const [head, tail] = [ownership.value.slice(0, 20), ownership.value.slice(20)];
      expect(dnsRecordState(ownership, found(head + tail))).toBe("present");
      expect(dnsRecordState(ownership, found(`${head} ${tail}`))).toBe("mismatch");
    });

    it("never counts a TXT reached through a CNAME, a wildcard one included", () => {
      // Whoever controls the CNAME's target would otherwise prove control of this domain.
      expect(dnsRecordState(ownership, foundThroughCname(ownership.value))).toBe("mismatch");
    });

    it("compares the token exactly: another case is another token", () => {
      expect(dnsRecordState(ownership, found(ownership.value.toUpperCase()))).toBe("mismatch");
    });
  });

  describe("a DKIM CNAME", () => {
    it("is present for the expected target in any case, with or without a trailing dot", () => {
      for (const target of [
        "abc123.dkim.provider.test",
        "abc123.dkim.provider.test.",
        "ABC123.Dkim.Provider.Test.",
      ]) {
        expect(dnsRecordState(dkim!, found(target))).toBe("present");
      }
    });

    it("is a mismatch when the name points elsewhere", () => {
      expect(dnsRecordState(dkim!, found("abc123.dkim.other.test."))).toBe("mismatch");
    });
  });

  describe("the DMARC TXT", () => {
    it("is present for any one DMARC record, whatever its policy: we never change it", () => {
      expect(dnsRecordState(dmarc, found("v=DMARC1; p=reject; rua=mailto:r@example.test"))).toBe(
        "present",
      );
      expect(dnsRecordState(dmarc, found("V=DMARC1;p=none"))).toBe("present");
    });

    it("follows a CNAME, as receivers do for a delegated DMARC record", () => {
      expect(dnsRecordState(dmarc, foundThroughCname("v=DMARC1; p=none"))).toBe("present");
    });

    it("ignores TXT values that are not DMARC records (RFC 7489)", () => {
      expect(dnsRecordState(dmarc, found("v=spf1 -all"))).toBe("missing");
      expect(dnsRecordState(dmarc, found("v=DMARC10; p=none", "v=spf1 -all"))).toBe("missing");
      // `DMARC1` is case-sensitive in the record's grammar: receivers ignore `v=dmarc1`.
      expect(dnsRecordState(dmarc, found("v=dmarc1; p=none"))).toBe("missing");
      expect(dnsRecordState(dmarc, found("v=spf1 -all", "v=DMARC1; p=none"))).toBe("present");
    });

    it("is a mismatch when there are two DMARC records, which receivers treat as none", () => {
      expect(dnsRecordState(dmarc, found("v=DMARC1; p=none", "v=DMARC1; p=reject"))).toBe(
        "mismatch",
      );
    });
  });
});

describe("the MAIL FROM MX", () => {
  it("is present when the name's MX is the feedback endpoint, in any case and with a dot", () => {
    expect(dnsRecordState(mailFromMx!, found("Feedback-SMTP.us-east-1.amazonses.com."))).toBe(
      "present",
    );
  });

  it("is a mismatch when any MX points elsewhere, as bounces would go there", () => {
    expect(
      dnsRecordState(
        mailFromMx!,
        found("feedback-smtp.us-east-1.amazonses.com", "mx.elsewhere.test"),
      ),
    ).toBe("mismatch");
    expect(dnsRecordState(mailFromMx!, found("feedback-smtp.eu-west-1.amazonses.com"))).toBe(
      "mismatch",
    );
  });

  it("is a mismatch for a null MX, which refuses mail", () => {
    expect(dnsRecordState(mailFromMx!, found("."))).toBe("mismatch");
  });

  it("is missing when the name has no MX", () => {
    expect(dnsRecordState(mailFromMx!, none)).toBe("missing");
  });
});

describe("the MAIL FROM SPF TXT", () => {
  it("is present for one SPF record that includes the provider, whatever its other terms", () => {
    expect(dnsRecordState(mailFromSpf!, found("v=spf1 include:amazonses.com ~all"))).toBe(
      "present",
    );
    expect(
      dnsRecordState(mailFromSpf!, found("other=1", "V=SPF1 +Include:AmazonSES.com -all")),
    ).toBe("present");
  });

  it("is a mismatch when the SPF record does not include the provider", () => {
    expect(dnsRecordState(mailFromSpf!, found("v=spf1 include:elsewhere.test ~all"))).toBe(
      "mismatch",
    );
    expect(dnsRecordState(mailFromSpf!, found("v=spf1 include:amazonses.com.evil.test"))).toBe(
      "mismatch",
    );
  });

  it("is a mismatch when the include comes after all, where it is never tested (RFC 7208)", () => {
    expect(dnsRecordState(mailFromSpf!, found("v=spf1 -all include:amazonses.com"))).toBe(
      "mismatch",
    );
    expect(dnsRecordState(mailFromSpf!, found("v=spf1 a ?all +include:amazonses.com ~all"))).toBe(
      "mismatch",
    );
  });

  it("is a mismatch for two SPF records, a permanent error (RFC 7208)", () => {
    expect(
      dnsRecordState(mailFromSpf!, found("v=spf1 include:amazonses.com ~all", "v=spf1 -all")),
    ).toBe("mismatch");
  });

  it("is missing when no TXT at the name is an SPF record", () => {
    expect(dnsRecordState(mailFromSpf!, found("v=spf10 x", "site=1"))).toBe("missing");
  });
});

describe("checkDnsRecordsWith", () => {
  it("looks each record up by its type and gives its observed state", async () => {
    const resolver = createMemoryDnsResolver();
    resolver.set(ownership.name, "TXT", found(ownership.value));
    resolver.set(dkim!.name, "CNAME", found("elsewhere.test."));
    resolver.set(dmarc.name, "TXT", unavailable);
    resolver.set(mailFromMx!.name, "MX", found("feedback-smtp.us-east-1.amazonses.com."));
    const check = checkDnsRecordsWith(resolver);

    expect(await check([ownership, dkim!, dmarc, mailFromMx!, mailFromSpf!])).toEqual([
      { ...ownership, state: "present" },
      { ...dkim!, state: "mismatch" },
      { ...dmarc, state: "unchecked" },
      { ...mailFromMx!, state: "present" },
      { ...mailFromSpf!, state: "missing" },
    ]);
    expect(resolver.lookups).toEqual([
      { name: ownership.name, type: "TXT" },
      { name: dkim!.name, type: "CNAME" },
      { name: dmarc.name, type: "TXT" },
      { name: mailFromMx!.name, type: "MX" },
      // Only a missing DKIM CNAME's name is asked for its addresses: a TXT or MX is never proxied.
      { name: mailFromSpf!.name, type: "TXT" },
    ]);
  });

  describe("a record proxied by the DNS host (Cloudflare's orange cloud)", () => {
    const addresses = found("192.0.2.10", "192.0.2.11");

    it("is proxied when a DKIM name answers addresses in place of its CNAME", async () => {
      const resolver = createMemoryDnsResolver();
      resolver.set(dkim!.name, "A", addresses);
      expect(await checkDnsRecordsWith(resolver)([dkim!])).toEqual([
        { ...dkim!, state: "proxied" },
      ]);
      expect(resolver.lookups).toEqual([
        { name: dkim!.name, type: "CNAME" },
        { name: dkim!.name, type: "A" },
      ]);
    });

    it("stays missing for a TXT or MX whose name answers addresses: a DNS host proxies neither, so a wildcard or host record answers there, and the advice is to publish the record", async () => {
      const resolver = createMemoryDnsResolver();
      for (const record of [ownership, mailFromMx!, mailFromSpf!])
        resolver.set(record.name, "A", addresses);
      expect(await checkDnsRecordsWith(resolver)([ownership, mailFromMx!, mailFromSpf!])).toEqual([
        { ...ownership, state: "missing" },
        { ...mailFromMx!, state: "missing" },
        { ...mailFromSpf!, state: "missing" },
      ]);
      expect(resolver.lookups.some((lookup) => lookup.type === "A")).toBe(false);
    });

    it("stays missing when the name has no addresses either, or they cannot be read", async () => {
      const resolver = createMemoryDnsResolver();
      resolver.set(ownership.name, "A", unavailable);
      expect(await checkDnsRecordsWith(resolver)([ownership, dkim!])).toEqual([
        { ...ownership, state: "missing" },
        { ...dkim!, state: "missing" },
      ]);
    });

    it("never asks for DMARC's addresses: a proxied name there changes nothing we require", async () => {
      const resolver = createMemoryDnsResolver();
      resolver.set(dmarc.name, "A", addresses);
      expect(await checkDnsRecordsWith(resolver)([dmarc])).toEqual([
        { ...dmarc, state: "missing" },
      ]);
      expect(resolver.lookups).toEqual([{ name: dmarc.name, type: "TXT" }]);
    });

    it("asks only for a record that is missing, so a present or mismatched one costs one lookup", async () => {
      const resolver = createMemoryDnsResolver();
      resolver.set(dkim!.name, "CNAME", found("elsewhere.test."));
      resolver.set(dkim!.name, "A", addresses);
      expect(await checkDnsRecordsWith(resolver)([dkim!])).toEqual([
        { ...dkim!, state: "mismatch" },
      ]);
      expect(resolver.lookups).toHaveLength(1);
    });

    it("advises setting the record to DNS only", () => {
      expect(PROXIED_RECORD_ADVICE).toBe("Set this record to DNS only");
    });
  });

  it("runs at most DNS_LOOKUP_CONCURRENCY lookups at once", async () => {
    let running = 0;
    let most = 0;
    const slow: DnsResolver = {
      async lookup() {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running -= 1;
        return found("x");
      },
    };
    const many = Array.from({ length: 10 }, (_, i) => ({ ...dmarc, name: `_dmarc.d${i}.test` }));
    const observed = await checkDnsRecordsWith(slow)(many);
    expect(observed.map((r) => r.name)).toEqual(many.map((r) => r.name));
    expect(most).toBe(DNS_LOOKUP_CONCURRENCY);
  });

  it("matches names in any case and with a trailing dot to the same answer", async () => {
    const resolver = createMemoryDnsResolver();
    resolver.set("_Customer-Lite.EXAMPLE.test.", "TXT", found(ownership.value));
    expect(await checkDnsRecordsWith(resolver)([ownership])).toEqual([
      { ...ownership, state: "present" },
    ]);
  });

  it("is unchecked, never a throw, when a resolver breaks its contract", async () => {
    const throwing: DnsResolver = {
      lookup: () => Promise.reject(new Error("resolver bug for example.test")),
    };
    expect(await checkDnsRecordsWith(throwing)([ownership])).toEqual([
      { ...ownership, state: "unchecked" },
    ]);
  });
});

describe("createMemoryDnsResolver", () => {
  it("answers none for a name never set, and by type", async () => {
    const resolver = createMemoryDnsResolver();
    resolver.set("example.test", "TXT", found("v=spf1 -all"));
    expect(await resolver.lookup("other.test", "TXT")).toEqual(none);
    expect(await resolver.lookup("example.test", "CNAME")).toEqual(none);
  });

  it("answers a name in any case, with or without a trailing dot", async () => {
    const resolver = createMemoryDnsResolver();
    resolver.set("Example.TEST.", "TXT", found("v=spf1 -all"));
    for (const name of ["example.test", "EXAMPLE.test."]) {
      expect(await resolver.lookup(name, "TXT")).toEqual(found("v=spf1 -all"));
    }
  });
});
