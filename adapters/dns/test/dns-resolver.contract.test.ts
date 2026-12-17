// SPDX-License-Identifier: AGPL-3.0-only
import { createMemoryDnsResolver } from "@customer-lite/core/testing";
import { CONTRACT_DNS_SCENARIOS, describeDnsResolver } from "@customer-lite/testing-contracts";
import { createDohDnsResolver } from "../src/index";
import { dnsJson, fixture, stubDohFetch, type DohFlavor } from "./doh-fetch-stub";

// The in-memory resolver is the reference harness: it answers what the scenario sets, so its run
// shows the scenarios are consistent; its own rules are tested in core/test/dns-records.test.ts.
describeDnsResolver("the in-memory resolver", (scenario) => {
  const resolver = createMemoryDnsResolver();
  const { name, type, answer } = CONTRACT_DNS_SCENARIOS[scenario];
  resolver.set(name, type, answer);
  return { resolver, queries: () => resolver.lookups.length };
});

for (const flavor of ["cloudflare", "google"] satisfies DohFlavor[]) {
  describeDnsResolver(`DoH over ${flavor}'s recorded JSON answers`, (scenario) => {
    const stub = stubDohFetch(() => dnsJson(fixture(flavor, scenario)));
    return {
      resolver: createDohDnsResolver({
        url: "https://doh.example.test/dns-query",
        fetch: stub.fetch,
      }),
      queries: () => stub.seen.length,
    };
  });
}
