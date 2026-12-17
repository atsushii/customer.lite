// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ProviderProvisioning,
  ProvisioningOperation,
  ProvisioningResource,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The ProviderProvisioning contract (ADR 0039), run against every provisioning
// adapter: each operation is exactly one provider call with exactly one outcome,
// keyed by name so a repeat is safe, Regions apart, and nothing but codes leaves
// the adapter (no message text, ARN, account ID, or credential). Many cases need a
// provider with state behind the harness (an in-memory SESv2 stub for the SES adapter).

/** What the provider does with the next call of an operation instead of its normal answer. */
export const CONTRACT_PROVISIONING_FAULTS = [
  "throttled",
  "unavailable",
  "rejected",
  /** No response, and the call took no effect. */
  "unknown",
  /** The call took effect, then the response was lost. */
  "unknown_after_effect",
] as const;
export type ContractProvisioningFault = (typeof CONTRACT_PROVISIONING_FAULTS)[number];

export interface ProviderProvisioningHarness {
  provisioning: ProviderProvisioning;
  /** Two Regions the installation allows. */
  regions: readonly [string, string];
  /** A Region it does not allow. */
  disallowedRegion: string;
  /** The next call of `operation` meets `fault`. */
  inject(operation: ProvisioningOperation, fault: ContractProvisioningFault): void;
  /** The provider sees the domain's DNS records, its MAIL FROM records included, and verifies them. */
  verifyDomain(region: string, domain: string): void;
  /** A domain someone else created that the provisioning credential may not read. */
  addUnreadableDomain(region: string, domain: string): void;
  /** How many tenants the provider lists in one page, as the harness set it up; at least 2. */
  tenantPageSize: number;
  /** Calls that have reached the provider so far. */
  providerCalls(): number;
  /** Credentials and account IDs the adapter holds; none may appear in an outcome. */
  secrets: readonly string[];
}

const TENANT = "contract-wsp_1";
const OTHER_TENANT = "contract-wsp_2";
const DOMAIN = "mail.example.test";
const MAIL_FROM = "bounce.mail.example.test";
const TAGS = { "customer-lite:environment": "contract", "customer-lite:workspace": "wsp_1" };
const domainResource: ProvisioningResource = { kind: "domain", domain: DOMAIN };
const streamResource: ProvisioningResource = { kind: "stream", stream: "marketing" };

/** A provider reason: a code, never text. */
const REASON = expect.stringMatching(/^[a-z0-9_]+$/);

const FAILURE_STATUS = {
  throttled: "throttled",
  unavailable: "unavailable",
  rejected: "rejected",
  unknown: "unknown",
  unknown_after_effect: "unknown",
} as const satisfies Record<ContractProvisioningFault, string>;

/** Each operation called once with the contract's arguments, after `prepare` set up what it needs. */
const CALLS: Record<
  ProvisioningOperation,
  {
    prepare: (p: ProviderProvisioning, region: string) => Promise<unknown>;
    call: (p: ProviderProvisioning, region: string) => Promise<{ status: string }>;
  }
> = {
  createTenant: {
    prepare: async () => undefined,
    call: (p, r) => p.createTenant(r, TENANT, TAGS),
  },
  getTenant: {
    prepare: (p, r) => p.createTenant(r, TENANT, TAGS),
    call: (p, r) => p.getTenant(r, TENANT),
  },
  associate: {
    prepare: async (p, r) => {
      await p.createTenant(r, TENANT, TAGS);
      await p.createDomain(r, DOMAIN, TAGS);
    },
    call: (p, r) => p.associate(r, TENANT, domainResource),
  },
  disassociate: {
    prepare: async (p, r) => {
      await p.createTenant(r, TENANT, TAGS);
      await p.createDomain(r, DOMAIN, TAGS);
      await p.associate(r, TENANT, domainResource);
    },
    call: (p, r) => p.disassociate(r, TENANT, domainResource),
  },
  listTenantsOf: {
    prepare: (p, r) => p.createDomain(r, DOMAIN, TAGS),
    call: (p, r) => p.listTenantsOf(r, DOMAIN),
  },
  createDomain: {
    prepare: async () => undefined,
    call: (p, r) => p.createDomain(r, DOMAIN, TAGS),
  },
  getDomain: {
    prepare: (p, r) => p.createDomain(r, DOMAIN, TAGS),
    call: (p, r) => p.getDomain(r, DOMAIN),
  },
  setMailFrom: {
    prepare: (p, r) => p.createDomain(r, DOMAIN, TAGS),
    call: (p, r) => p.setMailFrom(r, DOMAIN, MAIL_FROM),
  },
  deleteDomain: {
    prepare: (p, r) => p.createDomain(r, DOMAIN, TAGS),
    call: (p, r) => p.deleteDomain(r, DOMAIN),
  },
};
const OPERATIONS = Object.keys(CALLS) as ProvisioningOperation[];

/** The answer of repeating a call whose response was lost after it took effect. */
const REPEAT_AFTER_EFFECT: Record<ProvisioningOperation, string> = {
  createTenant: "already_exists",
  getTenant: "ok",
  associate: "already_exists",
  disassociate: "not_found",
  listTenantsOf: "ok",
  createDomain: "already_exists",
  getDomain: "ok",
  setMailFrom: "ok",
  deleteDomain: "not_found",
};

export function describeProviderProvisioning(
  name: string,
  makeHarness: () => ProviderProvisioningHarness,
) {
  describe(`ProviderProvisioning contract: ${name}`, () => {
    const expectClean = (h: ProviderProvisioningHarness, outcome: unknown) => {
      const text = JSON.stringify(outcome);
      expect(text).not.toMatch(/arn:/i);
      for (const secret of h.secrets) expect(text).not.toContain(secret);
      const reason = (outcome as { providerReason?: unknown }).providerReason;
      if (reason !== undefined) expect(reason).toMatch(/^[a-z0-9_]+$/);
    };

    it("creates a tenant once, keyed by its name, and reads it with its tags", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      expect(await p.getTenant(region, TENANT)).toEqual({ status: "not_found" });
      expect(await p.createTenant(region, TENANT, TAGS)).toEqual({ status: "ok", value: null });
      expect(await p.createTenant(region, TENANT, TAGS)).toEqual({ status: "already_exists" });
      const read = await p.getTenant(region, TENANT);
      expect(read).toEqual({ status: "ok", value: { tags: TAGS } });
      expectClean(h, read);
    });

    it("creates a domain with pending Easy DKIM, reads it, and reports the provider's verification", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      expect(await p.getDomain(region, DOMAIN)).toEqual({ status: "not_found" });
      const created = await p.createDomain(region, DOMAIN, TAGS);
      expectClean(h, created);
      if (created.status !== "ok") throw new Error(`createDomain answered ${created.status}`);
      expect(created.value.verifiedForSending).toBe(false);
      expect(created.value.dkim.status).toBe("pending");
      expect(created.value.dkim.tokens).toHaveLength(3);
      expect(created.value.dkim.signingHostedZone).toMatch(/^[a-z0-9.-]+$/);
      expect(await p.createDomain(region, DOMAIN, TAGS)).toEqual({ status: "already_exists" });

      const pending = await p.getDomain(region, DOMAIN);
      expectClean(h, pending);
      expect(pending).toEqual({
        status: "ok",
        value: {
          verification: "pending",
          verifiedForSending: false,
          dkim: created.value.dkim,
          mailFrom: null,
          tags: TAGS,
        },
      });

      h.verifyDomain(region, DOMAIN);
      expect(await p.getDomain(region, DOMAIN)).toMatchObject({
        status: "ok",
        value: {
          verification: "success",
          verifiedForSending: true,
          dkim: { status: "success", tokens: created.value.dkim.tokens },
        },
      });
    });

    it("sets a domain's MAIL FROM, rejecting mail when its MX fails, and repeats it as the same state", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createDomain(region, DOMAIN, TAGS);
      const set = await p.setMailFrom(region, DOMAIN, MAIL_FROM);
      expectClean(h, set);
      expect(set).toEqual({ status: "ok", value: null });
      expect(await p.setMailFrom(region, DOMAIN, MAIL_FROM)).toEqual({ status: "ok", value: null });
      const pending = { domain: MAIL_FROM, status: "pending", rejectOnMxFailure: true };
      expect(await p.getDomain(region, DOMAIN)).toMatchObject({
        status: "ok",
        value: { mailFrom: pending },
      });

      h.verifyDomain(region, DOMAIN);
      expect(await p.getDomain(region, DOMAIN)).toMatchObject({
        status: "ok",
        value: { mailFrom: { ...pending, status: "success" } },
      });
    });

    it("replaces a domain's MAIL FROM with another name, which the provider checks anew", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createDomain(region, DOMAIN, TAGS);
      await p.setMailFrom(region, DOMAIN, MAIL_FROM);
      h.verifyDomain(region, DOMAIN);
      const other = "mailfrom.mail.example.test";
      expect(await p.setMailFrom(region, DOMAIN, other)).toEqual({ status: "ok", value: null });
      expect(await p.getDomain(region, DOMAIN)).toMatchObject({
        status: "ok",
        value: { mailFrom: { domain: other, status: "pending", rejectOnMxFailure: true } },
      });
    });

    it("answers not_found to setting the MAIL FROM of a missing domain", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const outcome = await h.provisioning.setMailFrom(region, DOMAIN, MAIL_FROM);
      expect(outcome).toEqual({ status: "not_found" });
      expect(await h.provisioning.getDomain(region, DOMAIN)).toEqual({ status: "not_found" });
    });

    it("deletes a domain once; a delete or read of a missing one is not_found", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      expect(await p.deleteDomain(region, DOMAIN)).toEqual({ status: "not_found" });
      await p.createDomain(region, DOMAIN, TAGS);
      expect(await p.deleteDomain(region, DOMAIN)).toEqual({ status: "ok", value: null });
      expect(await p.deleteDomain(region, DOMAIN)).toEqual({ status: "not_found" });
      expect(await p.getDomain(region, DOMAIN)).toEqual({ status: "not_found" });
      expect(await p.listTenantsOf(region, DOMAIN)).toEqual({ status: "not_found" });
    });

    it("associates a domain with a tenant once, lists it, and disassociates it once", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createTenant(region, TENANT, TAGS);
      await p.createDomain(region, DOMAIN, TAGS);
      expect(await p.listTenantsOf(region, DOMAIN)).toEqual({
        status: "ok",
        value: { tenants: [], more: false },
      });
      expect(await p.associate(region, TENANT, domainResource)).toEqual({
        status: "ok",
        value: null,
      });
      expect(await p.associate(region, TENANT, domainResource)).toEqual({
        status: "already_exists",
      });
      const listed = await p.listTenantsOf(region, DOMAIN);
      expectClean(h, listed);
      expect(listed).toEqual({ status: "ok", value: { tenants: [TENANT], more: false } });
      expect(await p.disassociate(region, TENANT, domainResource)).toEqual({
        status: "ok",
        value: null,
      });
      expect(await p.disassociate(region, TENANT, domainResource)).toEqual({
        status: "not_found",
      });
      expect(await p.listTenantsOf(region, DOMAIN)).toEqual({
        status: "ok",
        value: { tenants: [], more: false },
      });
    });

    it("lists every tenant a domain is associated with, so a foreign one shows", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createTenant(region, TENANT, TAGS);
      await p.createTenant(region, OTHER_TENANT, TAGS);
      await p.createDomain(region, DOMAIN, TAGS);
      await p.associate(region, TENANT, domainResource);
      await p.associate(region, OTHER_TENANT, domainResource);
      const listed = await p.listTenantsOf(region, DOMAIN);
      if (listed.status !== "ok") throw new Error(`listTenantsOf answered ${listed.status}`);
      expect([...listed.value.tenants].sort()).toEqual([TENANT, OTHER_TENANT].sort());
    });

    it("lists one page of tenants and says when there are more, so a tenant past the page is not missed", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createDomain(region, DOMAIN, TAGS);
      for (let i = 0; i <= h.tenantPageSize; i += 1) {
        await p.createTenant(region, `contract-wsp_${i + 10}`, TAGS);
        await p.associate(region, `contract-wsp_${i + 10}`, domainResource);
      }
      const before = h.providerCalls();
      const listed = await p.listTenantsOf(region, DOMAIN);
      expect(h.providerCalls()).toBe(before + 1);
      if (listed.status !== "ok") throw new Error(`listTenantsOf answered ${listed.status}`);
      expect(listed.value.more).toBe(true);
      expect(listed.value.tenants.length).toBeLessThanOrEqual(h.tenantPageSize);
      expect(listed.value.tenants.length).toBeGreaterThan(0);
    });

    it("refuses to delete a domain a tenant still uses, and deletes it once disassociated", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createTenant(region, TENANT, TAGS);
      await p.createDomain(region, DOMAIN, TAGS);
      await p.associate(region, TENANT, domainResource);
      expect(await p.deleteDomain(region, DOMAIN)).toEqual({
        status: "rejected",
        providerReason: REASON,
      });
      expect(await p.getDomain(region, DOMAIN)).toMatchObject({ status: "ok" });
      await p.disassociate(region, TENANT, domainResource);
      expect(await p.deleteDomain(region, DOMAIN)).toEqual({ status: "ok", value: null });
    });

    it("associates a stream's sending configuration with a tenant once, and disassociates it", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createTenant(region, TENANT, TAGS);
      for (const stream of ["transactional", "marketing"] as const) {
        const resource: ProvisioningResource = { kind: "stream", stream };
        expect(await p.associate(region, TENANT, resource)).toEqual({ status: "ok", value: null });
        expect(await p.associate(region, TENANT, resource)).toEqual({ status: "already_exists" });
      }
      expect(await p.disassociate(region, TENANT, streamResource)).toEqual({
        status: "ok",
        value: null,
      });
      expect(await p.disassociate(region, TENANT, streamResource)).toEqual({
        status: "not_found",
      });
    });

    it("answers not_found when associating with a missing tenant or a missing domain", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createDomain(region, DOMAIN, TAGS);
      expect(await p.associate(region, TENANT, domainResource)).toEqual({ status: "not_found" });
      expect(await p.associate(region, TENANT, streamResource)).toEqual({ status: "not_found" });
      await p.createTenant(region, TENANT, TAGS);
      const missing: ProvisioningResource = { kind: "domain", domain: "other.example.test" };
      expect(await p.associate(region, TENANT, missing)).toEqual({ status: "not_found" });
    });

    it("keeps Regions apart: a tenant or domain created in one is not found in another", async () => {
      const h = makeHarness();
      const [one, two] = h.regions;
      const p = h.provisioning;
      await p.createTenant(one, TENANT, TAGS);
      await p.createDomain(one, DOMAIN, TAGS);
      expect(await p.getTenant(two, TENANT)).toEqual({ status: "not_found" });
      expect(await p.getDomain(two, DOMAIN)).toEqual({ status: "not_found" });
      expect(await p.createDomain(two, DOMAIN, TAGS)).toMatchObject({ status: "ok" });
    });

    it("reports a domain the credential may not read as access_denied, apart from not_found", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      h.addUnreadableDomain(region, DOMAIN);
      const read = await h.provisioning.getDomain(region, DOMAIN);
      expect(read).toEqual({ status: "access_denied", providerReason: REASON });
      expectClean(h, read);
    });

    it("answers unavailable to every other call naming a domain the credential may not reach", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createTenant(region, TENANT, TAGS);
      h.addUnreadableDomain(region, DOMAIN);
      for (const outcome of [
        await p.associate(region, TENANT, domainResource),
        await p.disassociate(region, TENANT, domainResource),
        await p.listTenantsOf(region, DOMAIN),
        await p.setMailFrom(region, DOMAIN, MAIL_FROM),
        await p.deleteDomain(region, DOMAIN),
      ]) {
        expect(outcome).toEqual({ status: "unavailable", providerReason: REASON });
      }
    });

    it("answers already_exists to creating a domain that exists, and leaves its tags as they were", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      const p = h.provisioning;
      await p.createDomain(region, DOMAIN, TAGS);
      const other = { ...TAGS, "customer-lite:workspace": "wsp_2" };
      expect(await p.createDomain(region, DOMAIN, other)).toEqual({ status: "already_exists" });
      expect(await p.getDomain(region, DOMAIN)).toMatchObject({
        status: "ok",
        value: { tags: TAGS },
      });
    });

    it("answers not_found to disassociating from a tenant that does not exist", async () => {
      const h = makeHarness();
      const [region] = h.regions;
      await h.provisioning.createDomain(region, DOMAIN, TAGS);
      expect(await h.provisioning.disassociate(region, TENANT, domainResource)).toEqual({
        status: "not_found",
      });
    });

    for (const operation of OPERATIONS) {
      it(`${operation}: its normal course is exactly one provider call`, async () => {
        const h = makeHarness();
        const [region] = h.regions;
        await CALLS[operation].prepare(h.provisioning, region);
        const before = h.providerCalls();
        expect(await CALLS[operation].call(h.provisioning, region)).toMatchObject({ status: "ok" });
        expect(h.providerCalls()).toBe(before + 1);
      });

      it(`${operation}: a Region the installation does not allow makes no call and is unavailable`, async () => {
        const h = makeHarness();
        const outcome = await CALLS[operation].call(h.provisioning, h.disallowedRegion);
        expect(outcome).toEqual({ status: "unavailable", providerReason: REASON });
        expect(h.providerCalls()).toBe(0);
      });

      for (const fault of CONTRACT_PROVISIONING_FAULTS) {
        it(`${operation}: ${fault} is one ${FAILURE_STATUS[fault]} outcome after exactly one call`, async () => {
          const h = makeHarness();
          const [region] = h.regions;
          await CALLS[operation].prepare(h.provisioning, region);
          const before = h.providerCalls();
          h.inject(operation, fault);
          const outcome = await CALLS[operation].call(h.provisioning, region);
          // Exactly the status and a code: no message text, name, or account ID beside them.
          expect(outcome).toEqual({ status: FAILURE_STATUS[fault], providerReason: REASON });
          expect(h.providerCalls()).toBe(before + 1);
          expectClean(h, outcome);
          if (fault !== "unknown_after_effect") {
            // A failure that took no effect leaves the call to be made again as if it never ran.
            expect(await CALLS[operation].call(h.provisioning, region)).toMatchObject({
              status: "ok",
            });
          }
        });
      }

      it(`${operation}: repeating a call whose response was lost after it took effect is safe`, async () => {
        const h = makeHarness();
        const [region] = h.regions;
        await CALLS[operation].prepare(h.provisioning, region);
        h.inject(operation, "unknown_after_effect");
        expect(await CALLS[operation].call(h.provisioning, region)).toMatchObject({
          status: "unknown",
        });
        const before = h.providerCalls();
        expect(await CALLS[operation].call(h.provisioning, region)).toMatchObject({
          status: REPEAT_AFTER_EFFECT[operation],
        });
        expect(h.providerCalls()).toBe(before + 1);
      });
    }
  });
}
