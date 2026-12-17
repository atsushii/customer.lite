// SPDX-License-Identifier: AGPL-3.0-only
export {
  createDohDnsResolver,
  DEFAULT_DOH_URL,
  DOH_TIMEOUT_MS,
  type DohDnsResolverOptions,
} from "./doh";
export { fakeDnsRecordCheck } from "./fake";
export { dnsConfigFromEnv, DnsConfigurationError, type DnsConfig } from "./config";
