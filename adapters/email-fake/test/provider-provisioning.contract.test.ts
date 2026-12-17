// SPDX-License-Identifier: AGPL-3.0-only
import { ManualClock } from "@customer-lite/core/testing";
import { describeProviderProvisioning } from "@customer-lite/testing-contracts";
import { createFakeProviderProvisioning } from "../src/index";

describeProviderProvisioning("fake", () => {
  const fake = createFakeProviderProvisioning({
    clock: new ManualClock(1_000),
    allowedRegions: ["eu-west-1", "us-east-1"],
    tenantPageSize: 2,
  });
  return {
    provisioning: fake,
    regions: ["eu-west-1", "us-east-1"],
    disallowedRegion: "ap-south-1",
    inject: (operation, fault) => fake.failNext(operation, fault),
    verifyDomain: (region, domain) => fake.setDomainStatus(region, domain, "success"),
    addUnreadableDomain: (region, domain) =>
      fake.seedDomain(region, domain, { tags: {}, readable: false }),
    tenantPageSize: 2,
    providerCalls: () => fake.calls.length,
    secrets: [],
  };
});
