// SPDX-License-Identifier: AGPL-3.0-only
import { ManualClock } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import {
  createFakeProviderProvisioning,
  FAKE_DKIM_TOKENS,
  FAKE_SIGNING_HOSTED_ZONE,
} from "../src/index";

const REGION = "eu-west-1";
const TAGS = { "customer-lite:environment": "test", "customer-lite:workspace": "wsp_1" };

function setup() {
  const clock = new ManualClock(1_000);
  const fake = createFakeProviderProvisioning({ clock, allowedRegions: [REGION] });
  return { clock, fake };
}

describe("fake provider provisioning", () => {
  it("records every call with its operation, Region, time, and outcome, so tests can check pacing", async () => {
    const { clock, fake } = setup();
    await fake.createTenant(REGION, "t-wsp_1", TAGS);
    clock.advance(1_000);
    fake.failNext("createDomain", "throttled");
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    clock.advance(2_000);
    await fake.getDomain("ap-south-1", "mail.example.test");
    expect(fake.calls).toEqual([
      {
        operation: "createTenant",
        region: REGION,
        tenant: "t-wsp_1",
        domain: null,
        at: 1_000,
        status: "ok",
      },
      {
        operation: "createDomain",
        region: REGION,
        tenant: null,
        domain: "mail.example.test",
        at: 2_000,
        status: "throttled",
      },
    ]);
  });

  it("gives every domain the fixed DKIM tokens and signing zone", async () => {
    const { fake } = setup();
    expect(await fake.createDomain(REGION, "mail.example.test", TAGS)).toEqual({
      status: "ok",
      value: {
        verifiedForSending: false,
        dkim: {
          status: "pending",
          tokens: FAKE_DKIM_TOKENS,
          signingHostedZone: FAKE_SIGNING_HOSTED_ZONE,
        },
      },
    });
  });

  it("lets a test set the provider's verification, including a failure", async () => {
    const { fake } = setup();
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    fake.setDomainStatus(REGION, "mail.example.test", "failed");
    expect(await fake.getDomain(REGION, "mail.example.test")).toMatchObject({
      status: "ok",
      value: { verification: "failed", verifiedForSending: false, dkim: { status: "failed" } },
    });
  });

  it("refuses to delete a domain still associated with a tenant, as SES does", async () => {
    const { fake } = setup();
    await fake.createTenant(REGION, "t-wsp_1", TAGS);
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    await fake.associate(REGION, "t-wsp_1", { kind: "domain", domain: "mail.example.test" });
    expect(await fake.deleteDomain(REGION, "mail.example.test")).toEqual({
      status: "rejected",
      providerReason: "fake_resource_associated",
    });
    await fake.disassociate(REGION, "t-wsp_1", { kind: "domain", domain: "mail.example.test" });
    expect(await fake.deleteDomain(REGION, "mail.example.test")).toEqual({
      status: "ok",
      value: null,
    });
  });

  it("seeds a domain someone else created, with its own tags, tenants, and MAIL FROM", async () => {
    const { fake } = setup();
    fake.seedTenant(REGION, "other-wsp_9", { "customer-lite:workspace": "wsp_9" });
    fake.seedDomain(REGION, "mail.example.test", {
      tags: { "customer-lite:workspace": "wsp_9" },
      verification: "success",
      mailFrom: { domain: "bounce.mail.example.test", status: "success", rejectOnMxFailure: true },
      tenants: ["other-wsp_9"],
    });
    expect(await fake.createDomain(REGION, "mail.example.test", TAGS)).toEqual({
      status: "already_exists",
    });
    expect(await fake.getDomain(REGION, "mail.example.test")).toMatchObject({
      status: "ok",
      value: {
        verification: "success",
        tags: { "customer-lite:workspace": "wsp_9" },
        mailFrom: {
          domain: "bounce.mail.example.test",
          status: "success",
          rejectOnMxFailure: true,
        },
      },
    });
    expect(await fake.listTenantsOf(REGION, "mail.example.test")).toEqual({
      status: "ok",
      value: { tenants: ["other-wsp_9"], more: false },
    });
  });

  it("removes a domain out of band, as when someone deletes it at the provider", async () => {
    const { fake } = setup();
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    fake.removeDomain(REGION, "mail.example.test");
    expect(await fake.getDomain(REGION, "mail.example.test")).toEqual({ status: "not_found" });
  });

  it("queues injected faults per operation, in order", async () => {
    const { fake } = setup();
    fake.failNext("getTenant", "unavailable");
    fake.failNext("getTenant", "rejected");
    expect(await fake.getTenant(REGION, "t")).toMatchObject({ status: "unavailable" });
    expect(await fake.createTenant(REGION, "t", TAGS)).toEqual({ status: "ok", value: null });
    expect(await fake.getTenant(REGION, "t")).toMatchObject({ status: "rejected" });
    expect(await fake.getTenant(REGION, "t")).toMatchObject({ status: "ok" });
  });

  it("keeps a domain outside the credential's reach from every call: getDomain is access_denied, the rest unavailable", async () => {
    const { fake } = setup();
    await fake.createTenant(REGION, "t-wsp_1", TAGS);
    fake.seedDomain(REGION, "mail.example.test", { tags: {}, readable: false });
    const domain = { kind: "domain", domain: "mail.example.test" } as const;
    expect(await fake.getDomain(REGION, "mail.example.test")).toEqual({
      status: "access_denied",
      providerReason: "fake_access_denied",
    });
    for (const outcome of [
      await fake.associate(REGION, "t-wsp_1", domain),
      await fake.disassociate(REGION, "t-wsp_1", domain),
      await fake.listTenantsOf(REGION, "mail.example.test"),
      await fake.setMailFrom(REGION, "mail.example.test", "bounce.mail.example.test"),
      await fake.deleteDomain(REGION, "mail.example.test"),
    ]) {
      expect(outcome).toEqual({ status: "unavailable", providerReason: "fake_access_denied" });
    }
    expect(await fake.createDomain(REGION, "mail.example.test", TAGS)).toEqual({
      status: "already_exists",
    });
  });

  it("sets verification, DKIM, MAIL FROM, and tags apart, for the daily integrity read", async () => {
    const { fake } = setup();
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    fake.setDomainStatus(REGION, "mail.example.test", "success");
    fake.setDomainChecks(REGION, "mail.example.test", {
      dkim: "failed",
      mailFrom: { domain: "bounce.other.test", status: "pending", rejectOnMxFailure: false },
      tags: { "customer-lite:workspace": "wsp_2" },
    });
    expect(await fake.getDomain(REGION, "mail.example.test")).toMatchObject({
      status: "ok",
      value: {
        verification: "success",
        verifiedForSending: true,
        dkim: { status: "failed" },
        mailFrom: { domain: "bounce.other.test", status: "pending", rejectOnMxFailure: false },
        tags: { "customer-lite:workspace": "wsp_2" },
      },
    });
  });

  it("lists one page of a domain's tenants and says when there are more", async () => {
    const fake = createFakeProviderProvisioning({
      clock: new ManualClock(0),
      allowedRegions: [REGION],
      tenantPageSize: 1,
    });
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    for (const tenant of ["t-wsp_1", "t-wsp_2"]) {
      await fake.createTenant(REGION, tenant, TAGS);
      await fake.associate(REGION, tenant, { kind: "domain", domain: "mail.example.test" });
    }
    expect(await fake.listTenantsOf(REGION, "mail.example.test")).toEqual({
      status: "ok",
      value: { tenants: ["t-wsp_1"], more: true },
    });
  });

  it("answers not_found to associating a stream whose sending configuration is gone", async () => {
    const { fake } = setup();
    await fake.createTenant(REGION, "t-wsp_1", TAGS);
    fake.removeStreamConfiguration(REGION, "marketing");
    expect(
      await fake.associate(REGION, "t-wsp_1", { kind: "stream", stream: "marketing" }),
    ).toEqual({ status: "not_found" });
    expect(
      await fake.associate(REGION, "t-wsp_1", { kind: "stream", stream: "transactional" }),
    ).toEqual({ status: "ok", value: null });
  });

  it("verifies a pending domain on its first read when asked to, for pnpm dev", async () => {
    const fake = createFakeProviderProvisioning({
      clock: new ManualClock(0),
      allowedRegions: [REGION],
      verifyOnRead: true,
    });
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    await fake.setMailFrom(REGION, "mail.example.test", "bounce.mail.example.test");
    expect(await fake.getDomain(REGION, "mail.example.test")).toMatchObject({
      status: "ok",
      value: {
        verification: "success",
        verifiedForSending: true,
        dkim: { status: "success" },
        mailFrom: { status: "success" },
      },
    });
  });

  it("verifies a domain's MAIL FROM with the domain, as SES does after its DNS checks", async () => {
    const { fake } = setup();
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    await fake.setMailFrom(REGION, "mail.example.test", "bounce.mail.example.test");
    fake.setDomainStatus(REGION, "mail.example.test", "failed");
    expect(await fake.getDomain(REGION, "mail.example.test")).toMatchObject({
      status: "ok",
      value: { verification: "failed", mailFrom: { status: "failed" } },
    });
  });

  it("keeps a successful MAIL FROM's status when a repair sets the same name again", async () => {
    const { fake } = setup();
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    await fake.setMailFrom(REGION, "mail.example.test", "bounce.mail.example.test");
    fake.setDomainStatus(REGION, "mail.example.test", "success");
    fake.setDomainChecks(REGION, "mail.example.test", {
      mailFrom: { domain: "bounce.mail.example.test", status: "success", rejectOnMxFailure: false },
    });
    await fake.setMailFrom(REGION, "mail.example.test", "bounce.mail.example.test");
    expect(await fake.getDomain(REGION, "mail.example.test")).toMatchObject({
      status: "ok",
      value: {
        mailFrom: {
          domain: "bounce.mail.example.test",
          status: "success",
          rejectOnMxFailure: true,
        },
      },
    });
  });

  it("checks a failed MAIL FROM anew when the same name is set again", async () => {
    const { fake } = setup();
    await fake.createDomain(REGION, "mail.example.test", TAGS);
    await fake.setMailFrom(REGION, "mail.example.test", "bounce.mail.example.test");
    fake.setDomainStatus(REGION, "mail.example.test", "failed");
    await fake.setMailFrom(REGION, "mail.example.test", "bounce.mail.example.test");
    expect(await fake.getDomain(REGION, "mail.example.test")).toMatchObject({
      status: "ok",
      value: { mailFrom: { domain: "bounce.mail.example.test", status: "pending" } },
    });
  });
});
