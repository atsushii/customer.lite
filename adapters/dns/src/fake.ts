// SPDX-License-Identifier: AGPL-3.0-only
import type { DnsRecordCheck } from "@customer-lite/core";

/**
 * `DNS_RESOLVER=fake` (ADR 0039, "DNS checks in development and tests"): every record the
 * control plane expects is `present`, so `pnpm dev` walks a domain from `add` to `verified`
 * without DNS. It is a check, not a resolver, because only the check is given the expected
 * values. Accepted only with the provisioning fake (`dnsConfigFromEnv`).
 */
export const fakeDnsRecordCheck: DnsRecordCheck = (expected) =>
  Promise.resolve(expected.map((record) => ({ ...record, state: "present" })));
