// SPDX-License-Identifier: AGPL-3.0-only
import type {
  Clock,
  ProviderCheckStatus,
  ProviderDomain,
  ProviderMailFrom,
  ProviderProvisioning,
  ProvisioningAnswer,
  ProvisioningFailure,
  ProvisioningOperation,
  ProvisioningResource,
  ProvisioningTags,
  SendStream,
} from "@customer-lite/core";

/**
 * An in-memory `ProviderProvisioning` for tests and `pnpm dev` (ADR 0039). It
 * keeps tenants, domains, and associations per Region like SES, gives every
 * domain the same DKIM tokens, and leaves verification to the test. A test can
 * make the next call of an operation fail, including a call that takes effect
 * and then loses its response, and reads every call with the time it was made.
 */
export interface FakeProviderProvisioningOptions {
  /** The clock each call's time is read from. */
  clock: Clock;
  /** The Regions the installation allows; a call for any other makes no call. */
  allowedRegions: readonly string[];
  /** How many tenants `listTenantsOf` lists at most: the provider's page size. 100 by default. */
  tenantPageSize?: number;
  /**
   * Verify a pending domain when `getDomain` reads it, as if its DNS records were
   * published at once (its MAIL FROM too), so `pnpm dev` walks a domain to verified without DNS.
   * Off by default: tests set verification themselves.
   */
  verifyOnRead?: boolean;
}

/** What the fake does with the next call of an operation instead of its normal answer. */
export type FakeProvisioningFault =
  | "throttled"
  | "unavailable"
  | "rejected"
  /** No response, and no effect. */
  | "unknown"
  /** The call takes effect, then the response is lost. */
  | "unknown_after_effect";

/** Every status a provisioning outcome can have. */
export type FakeOutcomeStatus = "ok" | ProvisioningAnswer | ProvisioningFailure["status"];

/** One call that reached the fake provider. */
export interface FakeProvisioningCall {
  operation: ProvisioningOperation;
  region: string;
  /** The tenant the call named, if any. */
  tenant: string | null;
  /** The domain the call named, if any. */
  domain: string | null;
  /** The clock's time when the call was made. */
  at: number;
  /** The outcome's status. */
  status: FakeOutcomeStatus;
}

/** The provider's checks of a domain, which a test sets apart from one another. */
export interface FakeDomainChecks {
  verification: ProviderCheckStatus;
  dkim: ProviderCheckStatus;
  /** A custom MAIL FROM domain, its status, and its behaviour on MX failure; null when none is set. */
  mailFrom: ProviderMailFrom | null;
  tags: ProvisioningTags;
}

export interface SeededDomain extends Partial<FakeDomainChecks> {
  tags: ProvisioningTags;
  /** Tenants it is associated with; they must exist. */
  tenants?: readonly string[];
  /**
   * False for a domain outside the provisioning credential's reach: `getDomain`
   * answers `access_denied`, and every other call naming it `unavailable`.
   */
  readable?: boolean;
}

export interface FakeProviderProvisioning extends ProviderProvisioning {
  /** Every call that reached the provider, in order. A disallowed Region is not a call. */
  readonly calls: readonly FakeProvisioningCall[];
  /** The next call of `operation`, in any Region, meets `fault`; several queue in order. */
  failNext(operation: ProvisioningOperation, fault: FakeProvisioningFault): void;
  /** Sets a domain's verification, DKIM, and MAIL FROM status (when one is set), as SES does after its DNS checks. */
  setDomainStatus(region: string, domain: string, status: ProviderCheckStatus): void;
  /** Changes some of the provider's facts about a domain, leaving the others. */
  setDomainChecks(region: string, domain: string, checks: Partial<FakeDomainChecks>): void;
  /** Creates a tenant outside this installation's calls. */
  seedTenant(region: string, tenant: string, tags: ProvisioningTags): void;
  /** Creates a domain outside this installation's calls. */
  seedDomain(region: string, domain: string, seed: SeededDomain): void;
  /** Deletes a domain outside this installation's calls, as an administrator at the provider might. */
  removeDomain(region: string, domain: string): void;
  /** Deletes a stream's sending configuration in a Region; every stream has one until then. */
  removeStreamConfiguration(region: string, stream: SendStream): void;
}

export const FAKE_PROVISIONING_NAME = "fake";
/** The DKIM tokens of every fake domain. */
export const FAKE_DKIM_TOKENS: readonly string[] = Object.freeze([
  "fakedkimone",
  "fakedkimtwo",
  "fakedkimthree",
]);
/** The signing zone of every fake domain's DKIM CNAME targets. */
export const FAKE_SIGNING_HOSTED_ZONE = "dkim.fake-provider.test";

interface FakeDomain extends FakeDomainChecks {
  readable: boolean;
}

interface RegionState {
  tenants: Map<string, { tags: ProvisioningTags; resources: Set<string> }>;
  domains: Map<string, FakeDomain>;
  missingStreams: Set<SendStream>;
}

const FAULTS: Record<FakeProvisioningFault, ProvisioningFailure> = {
  throttled: { status: "throttled", providerReason: "fake_throttled" },
  unavailable: { status: "unavailable", providerReason: "fake_unavailable" },
  rejected: { status: "rejected", providerReason: "fake_rejected" },
  unknown: { status: "unknown", providerReason: "fake_timeout" },
  unknown_after_effect: { status: "unknown", providerReason: "fake_connection_reset" },
};
/** Any call but `getDomain` that names a domain outside the credential's reach. */
const OUT_OF_REACH: ProvisioningFailure = {
  status: "unavailable",
  providerReason: "fake_access_denied",
};

const resourceKey = (resource: ProvisioningResource): string =>
  resource.kind === "domain" ? `domain:${resource.domain}` : `stream:${resource.stream}`;

export function createFakeProviderProvisioning(
  options: FakeProviderProvisioningOptions,
): FakeProviderProvisioning {
  const pageSize = options.tenantPageSize ?? 100;
  const regions = new Map<string, RegionState>();
  const calls: FakeProvisioningCall[] = [];
  const faults = new Map<ProvisioningOperation, FakeProvisioningFault[]>();

  const stateOf = (region: string): RegionState => {
    let state = regions.get(region);
    if (state === undefined) {
      state = { tenants: new Map(), domains: new Map(), missingStreams: new Set() };
      regions.set(region, state);
    }
    return state;
  };

  const domainOf = (region: string, domain: string): FakeDomain => {
    const found = stateOf(region).domains.get(domain);
    if (found === undefined) throw new Error("no such fake domain");
    return found;
  };

  /**
   * One call: a disallowed Region makes none; otherwise it is recorded with the
   * time it started, and an injected fault answers in place of `apply`, which
   * runs anyway for a fault that takes effect.
   */
  async function call<O extends { status: FakeOutcomeStatus }>(
    operation: ProvisioningOperation,
    region: string,
    names: { tenant?: string; domain?: string },
    apply: (state: RegionState) => O,
  ): Promise<O | ProvisioningFailure> {
    if (!options.allowedRegions.includes(region)) {
      return { status: "unavailable", providerReason: "provider_configuration" };
    }
    const record: FakeProvisioningCall = {
      operation,
      region,
      tenant: names.tenant ?? null,
      domain: names.domain ?? null,
      at: options.clock.now(),
      status: "unknown",
    };
    calls.push(record);
    const fault = faults.get(operation)?.shift();
    let outcome: O | ProvisioningFailure;
    if (fault === undefined) {
      outcome = apply(stateOf(region));
    } else {
      if (fault === "unknown_after_effect") apply(stateOf(region));
      outcome = FAULTS[fault];
    }
    record.status = outcome.status;
    return outcome;
  }

  const ok = <T>(value: T) => ({ status: "ok" as const, value });
  const notFound = { status: "not_found" as const };
  const alreadyExists = { status: "already_exists" as const };

  const outOfReach = (state: RegionState, domain: string): boolean =>
    state.domains.get(domain)?.readable === false;

  const resourceExists = (state: RegionState, resource: ProvisioningResource): boolean =>
    resource.kind === "stream"
      ? !state.missingStreams.has(resource.stream)
      : state.domains.has(resource.domain);

  const domainView = (domain: FakeDomain): ProviderDomain => ({
    verification: domain.verification,
    verifiedForSending: domain.verification === "success",
    dkim: {
      status: domain.dkim,
      tokens: FAKE_DKIM_TOKENS,
      signingHostedZone: FAKE_SIGNING_HOSTED_ZONE,
    },
    mailFrom: domain.mailFrom === null ? null : { ...domain.mailFrom },
    tags: { ...domain.tags },
  });

  const tenantsOf = (state: RegionState, domain: string): string[] =>
    [...state.tenants]
      .filter(([, tenant]) => tenant.resources.has(`domain:${domain}`))
      .map(([name]) => name);

  const domainName = (resource: ProvisioningResource) =>
    resource.kind === "domain" ? { domain: resource.domain } : {};

  return {
    name: FAKE_PROVISIONING_NAME,
    calls,

    failNext(operation, fault) {
      const queued = faults.get(operation) ?? [];
      queued.push(fault);
      faults.set(operation, queued);
    },

    setDomainStatus(region, domain, status) {
      const found = domainOf(region, domain);
      Object.assign(found, { verification: status, dkim: status });
      if (found.mailFrom !== null) found.mailFrom.status = status;
    },

    setDomainChecks(region, domain, checks) {
      const { tags, mailFrom, ...statuses } = checks;
      Object.assign(domainOf(region, domain), statuses);
      if (tags !== undefined) domainOf(region, domain).tags = { ...tags };
      if (mailFrom !== undefined)
        domainOf(region, domain).mailFrom = mailFrom === null ? null : { ...mailFrom };
    },

    seedTenant(region, tenant, tags) {
      const tenants = stateOf(region).tenants;
      tenants.set(tenant, {
        tags: { ...tags },
        resources: tenants.get(tenant)?.resources ?? new Set(),
      });
    },

    seedDomain(region, domain, seed) {
      const state = stateOf(region);
      const tenants = (seed.tenants ?? []).map((name) => {
        const found = state.tenants.get(name);
        if (found === undefined) throw new Error("seed the tenant first");
        return found;
      });
      const verification = seed.verification ?? "pending";
      state.domains.set(domain, {
        tags: { ...seed.tags },
        verification,
        dkim: seed.dkim ?? verification,
        mailFrom: seed.mailFrom ? { ...seed.mailFrom } : null,
        readable: seed.readable ?? true,
      });
      for (const tenant of tenants) tenant.resources.add(`domain:${domain}`);
    },

    removeDomain(region, domain) {
      const state = stateOf(region);
      state.domains.delete(domain);
      for (const tenant of state.tenants.values()) tenant.resources.delete(`domain:${domain}`);
    },

    removeStreamConfiguration(region, stream) {
      const state = stateOf(region);
      state.missingStreams.add(stream);
      for (const tenant of state.tenants.values()) tenant.resources.delete(`stream:${stream}`);
    },

    createTenant: (region, tenant, tags) =>
      call("createTenant", region, { tenant }, (state) => {
        if (state.tenants.has(tenant)) return alreadyExists;
        state.tenants.set(tenant, { tags: { ...tags }, resources: new Set() });
        return ok(null);
      }),

    getTenant: (region, tenant) =>
      call("getTenant", region, { tenant }, (state) => {
        const found = state.tenants.get(tenant);
        return found === undefined ? notFound : ok({ tags: { ...found.tags } });
      }),

    associate: (region, tenant, resource) =>
      call("associate", region, { tenant, ...domainName(resource) }, (state) => {
        if (resource.kind === "domain" && outOfReach(state, resource.domain)) return OUT_OF_REACH;
        const found = state.tenants.get(tenant);
        if (found === undefined || !resourceExists(state, resource)) return notFound;
        const key = resourceKey(resource);
        if (found.resources.has(key)) return alreadyExists;
        found.resources.add(key);
        return ok(null);
      }),

    disassociate: (region, tenant, resource) =>
      call("disassociate", region, { tenant, ...domainName(resource) }, (state) => {
        if (resource.kind === "domain" && outOfReach(state, resource.domain)) return OUT_OF_REACH;
        const found = state.tenants.get(tenant);
        if (found === undefined || !found.resources.delete(resourceKey(resource))) return notFound;
        return ok(null);
      }),

    listTenantsOf: (region, domain) =>
      call("listTenantsOf", region, { domain }, (state) => {
        if (outOfReach(state, domain)) return OUT_OF_REACH;
        if (!state.domains.has(domain)) return notFound;
        const tenants = tenantsOf(state, domain);
        return ok({ tenants: tenants.slice(0, pageSize), more: tenants.length > pageSize });
      }),

    createDomain: (region, domain, tags) =>
      call("createDomain", region, { domain }, (state) => {
        if (state.domains.has(domain)) return alreadyExists;
        const created: FakeDomain = {
          tags: { ...tags },
          verification: "pending",
          dkim: "pending",
          mailFrom: null,
          readable: true,
        };
        state.domains.set(domain, created);
        const { verifiedForSending, dkim } = domainView(created);
        return ok({ verifiedForSending, dkim });
      }),

    getDomain: (region, domain) =>
      call("getDomain", region, { domain }, (state) => {
        const found = state.domains.get(domain);
        if (found === undefined) return notFound;
        if (!found.readable) {
          return { status: "access_denied" as const, providerReason: "fake_access_denied" };
        }
        if (options.verifyOnRead && found.verification === "pending") {
          Object.assign(found, { verification: "success", dkim: "success" });
        }
        if (options.verifyOnRead && found.mailFrom?.status === "pending") {
          found.mailFrom.status = "success";
        }
        return ok(domainView(found));
      }),

    setMailFrom: (region, domain, mailFromDomain) =>
      call("setMailFrom", region, { domain }, (state) => {
        if (outOfReach(state, domain)) return OUT_OF_REACH;
        const found = state.domains.get(domain);
        if (found === undefined) return notFound;
        // A new name is checked anew. The same name keeps its status, except that a
        // failed check starts again, as ADR 0039's repair relies on. Whether SES does
        // exactly this is checked by the staging recording (ADR 0039 step 9).
        const status =
          found.mailFrom?.domain === mailFromDomain && found.mailFrom.status !== "failed"
            ? found.mailFrom.status
            : "pending";
        found.mailFrom = { domain: mailFromDomain, status, rejectOnMxFailure: true };
        return ok(null);
      }),

    deleteDomain: (region, domain) =>
      call("deleteDomain", region, { domain }, (state) => {
        if (outOfReach(state, domain)) return OUT_OF_REACH;
        if (!state.domains.has(domain)) return notFound;
        // SES refuses to delete an identity that a tenant still uses (ADR 0039).
        if (tenantsOf(state, domain).length > 0) {
          return { status: "rejected" as const, providerReason: "fake_resource_associated" };
        }
        state.domains.delete(domain);
        return ok(null);
      }),
  };
}
