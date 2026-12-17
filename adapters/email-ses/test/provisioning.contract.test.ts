// SPDX-License-Identifier: AGPL-3.0-only
import { describeProviderProvisioning } from "@customer-lite/testing-contracts";
import { PROVISIONING_CONFIG, sesProvisioningUnderTest } from "./provisioning-harness";

describeProviderProvisioning("Amazon SES (stubbed SESv2)", () => {
  const { stub, provisioning } = sesProvisioningUnderTest(2);
  return {
    provisioning,
    regions: ["eu-west-1", "us-east-1"],
    disallowedRegion: "ap-south-1",
    inject: (operation, fault) => stub.inject(operation, fault),
    verifyDomain: (region, domain) => stub.verify(region, domain),
    addUnreadableDomain: (region, domain) => stub.addUnreadable(region, domain),
    tenantPageSize: 2,
    providerCalls: () => stub.requests.length,
    secrets: [
      PROVISIONING_CONFIG.accessKeyId,
      PROVISIONING_CONFIG.secretAccessKey,
      PROVISIONING_CONFIG.accountId,
    ],
  };
});
