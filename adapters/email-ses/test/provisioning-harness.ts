// SPDX-License-Identifier: AGPL-3.0-only
import type { SesProvisioningConfig } from "../src/index";
import { createSesProviderProvisioning } from "../src/index";
import { configurationSetName } from "../src/config";
import { stubSesProvisioning } from "./ses-provisioning-stub";

// The SES provisioning adapter over the in-memory SESv2 stub, as the contract
// suite sets it up; the adapter's own tests share its configuration. Placeholder credentials and the
// AWS documentation account ID only.

export const PROVISIONING_CONFIG: SesProvisioningConfig = {
  regions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1", "us-east-1"] },
  accessKeyId: "AKIAPROVISIONINGEXAMPLE",
  secretAccessKey: "provisioning/secret+key",
  accountId: "123456789012",
  configurationSets: {
    transactional: "cl-transactional-{region}",
    marketing: "cl-marketing-{region}",
  },
};

export function sesProvisioningUnderTest(pageSize: number) {
  const config = PROVISIONING_CONFIG;
  const stub = stubSesProvisioning({
    accountId: config.accountId,
    accessKeyId: config.accessKeyId,
    configurationSets: (region) => [
      configurationSetName(config.configurationSets, "transactional", region),
      configurationSetName(config.configurationSets, "marketing", region),
    ],
    pageSize,
  });
  const provisioning = createSesProviderProvisioning({ config, fetch: stub.fetch });
  return { stub, provisioning };
}
