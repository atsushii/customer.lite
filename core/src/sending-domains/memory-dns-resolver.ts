// SPDX-License-Identifier: AGPL-3.0-only
import type { DnsLookup, DnsRecordType, DnsResolver } from "../ports";
import { dnsNameKey } from "./dns-records";

/** An in-memory `DnsResolver` whose answers the test sets, and the lookups it was asked for. */
export interface MemoryDnsResolver extends DnsResolver {
  /** Answers `name` and `type` with `lookup` from now on; a name never set answers `none`. */
  set(name: string, type: DnsRecordType, lookup: DnsLookup): void;
  readonly lookups: readonly { name: string; type: DnsRecordType }[];
}

export function createMemoryDnsResolver(): MemoryDnsResolver {
  const answers = new Map<string, DnsLookup>();
  const lookups: { name: string; type: DnsRecordType }[] = [];
  const key = (name: string, type: DnsRecordType) => `${type} ${dnsNameKey(name)}`;
  return {
    lookups,
    set(name, type, lookup) {
      answers.set(key(name, type), lookup);
    },
    lookup(name, type) {
      lookups.push({ name, type });
      return Promise.resolve(answers.get(key(name, type)) ?? { outcome: "none" });
    },
  };
}
