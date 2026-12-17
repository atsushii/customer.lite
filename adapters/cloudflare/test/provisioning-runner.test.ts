// SPDX-License-Identifier: AGPL-3.0-only
import {
  createFakeProviderProvisioning,
  type FakeProviderProvisioning,
} from "@customer-lite/adapter-email-fake";
import {
  DEFAULT_SENDING_DOMAIN_LIMITS,
  createProvisioningRunner,
  startSendingDomainRemoval,
  type DnsRecordCheck,
  type DnsRecordState,
  type ExpectedDnsRecord,
  type IdGenerator,
  type ProvisioningAlertOccurrence,
  type ProvisioningPacing,
  type ProvisioningRunnerDeps,
  type SystemMail,
} from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1ProvisioningStore, createD1SenderSetupStore } from "../src/index";

// The provisioning runner (ADR 0039 and its amendment of 2026-11-29) on the D1 control plane, the
// fake provider, and a DNS check the test answers: the domain lifecycle end to end, and the
// invariants that bind it (ADR 0007): one workspace's runner work never touches another's rows; a
// call whose outcome is unknown is never repeated unconditionally, a create is read first; and no
// log carries a domain name.

const db = env.CONTROL_DB;
const INTERVAL = 1_000;
const START = 1_800_000_000_000;
const hex = () => crypto.randomUUID().replaceAll("-", "");

/** Every lookup the test has not answered otherwise is published as expected. */
function testDns() {
  const states = new Map<string, DnsRecordState>();
  const check: DnsRecordCheck = (expected: readonly ExpectedDnsRecord[]) =>
    Promise.resolve(expected.map((r) => ({ ...r, state: states.get(r.name) ?? "present" })));
  return { check, set: (name: string, state: DnsRecordState) => states.set(name, state), states };
}

function sequentialIds(): IdGenerator {
  let n = 0;
  return {
    next: (prefix) => `${prefix}_${hex().slice(0, 8)}${(n += 1)}`,
    secret: () => hex(),
  };
}

interface Harness {
  /** A Region of this test's own: the D1 control plane is shared by the file's tests. */
  region: string;
  clock: ManualClock;
  provider: FakeProviderProvisioning;
  dns: ReturnType<typeof testDns>;
  raised: ProvisioningAlertOccurrence[];
  mails: SystemMail[];
  pacingWrites: ProvisioningPacing[];
  deps: ProvisioningRunnerDeps;
  runner: ReturnType<typeof createProvisioningRunner>;
  /** Ticks, moving the clock to each wake, until `until` holds or nothing is due (at most `max` ticks). */
  drive(until?: () => Promise<boolean>, max?: number): Promise<void>;
}

function harness(overrides: Partial<ProvisioningRunnerDeps> = {}): Harness {
  // Letters only, as a Region name has them.
  const region = `xx-${[...hex().slice(0, 10)].map((c) => String.fromCharCode(97 + (parseInt(c, 16) % 26))).join("")}-1`;
  const clock = new ManualClock(START);
  const provider = createFakeProviderProvisioning({ clock, allowedRegions: [region] });
  const dns = testDns();
  const raised: ProvisioningAlertOccurrence[] = [];
  const mails: SystemMail[] = [];
  const pacingWrites: ProvisioningPacing[] = [];
  let pacing: ProvisioningPacing | null = null;
  const deps: ProvisioningRunnerDeps = {
    region,
    store: createD1ProvisioningStore(db),
    provider,
    checkDns: dns.check,
    replication: {
      senderSetup: createD1SenderSetupStore(db),
      executor: { execute: () => Promise.resolve({ applied: true }) as never },
      providerRegions: null,
    },
    alerts: {
      raise: () => Promise.resolve(),
      forgetWorkspace: () => Promise.resolve(),
      forgetProjects: () => Promise.resolve(),
      raiseProvisioning: (occurrences) => {
        raised.push(...occurrences);
        return Promise.resolve();
      },
    },
    pacing: {
      read: () => Promise.resolve(pacing),
      write: (p) => {
        pacing = p;
        pacingWrites.push(p);
        return Promise.resolve();
      },
    },
    clock,
    ids: sequentialIds(),
    settings: {
      intervalMs: INTERVAL,
      tenantPrefix: null,
      environment: "test",
      callLimits: [],
      probeDomains: new Map(),
      limits: DEFAULT_SENDING_DOMAIN_LIMITS,
    },
    hasPlan: null,
    adminMail: {
      controlStore: { adminAddressesOf: () => Promise.resolve(["admin@example.test"]) },
      mailer: {
        send: (mail) => {
          mails.push(mail);
          return Promise.resolve({ status: "accepted", providerMessageId: "m" });
        },
      },
    },
    ...overrides,
  };
  const runner = createProvisioningRunner(deps);
  return {
    region,
    clock,
    provider,
    dns,
    raised,
    mails,
    pacingWrites,
    deps,
    runner,
    async drive(until, max = 200) {
      for (let i = 0; i < max; i += 1) {
        if (until !== undefined && (await until())) return;
        const { nextWakeAt } = await runner.tick();
        if (nextWakeAt === null) {
          if (until === undefined || (await until())) return;
          throw new Error("nothing is due, and the condition does not hold");
        }
        clock.set(Math.max(clock.now(), nextWakeAt));
      }
      throw new Error("the runner did not get there");
    },
  };
}

async function seedWorkspace(h: Harness, providerTenant: string | null = null): Promise<string> {
  const id = `wsp_${hex()}`;
  await db
    .prepare(
      "INSERT INTO workspaces (id, created_at, provider_region, provider_tenant) VALUES (?, 0, ?, ?)",
    )
    .bind(id, h.region, providerTenant)
    .run();
  return id;
}

/** A domain as `sendingDomains.add` writes it: pending_ownership, 72 hours, a check_ownership job due now. */
async function addDomain(workspaceId: string, domain: string, at = START): Promise<string> {
  const id = `sdm_${hex()}`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO sending_domains
           (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain, expires_at)
         VALUES (?, ?, ?, 'pending_ownership', 'runtime', ?, ?, ?)`,
      )
      .bind(id, workspaceId, domain, hex(), `bounce.${domain}`, at + 72 * 3_600_000),
    db
      .prepare(
        `INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)
         VALUES (?, ?, ?, 'check_ownership', ?)`,
      )
      .bind(`pjb_${hex()}`, workspaceId, id, at),
  ]);
  return id;
}

const statusOf = async (domainId: string) =>
  (
    await db
      .prepare("SELECT status FROM sending_domains WHERE id = ?")
      .bind(domainId)
      .first<{ status: string }>()
  )?.status ?? null;

const rowOf = (domainId: string) =>
  db
    .prepare(
      `SELECT status, failure_reason AS failureReason, dns_warning_since AS dnsWarningSince,
              record_states AS recordStates, dkim_missing_checks AS dkimMissingChecks
       FROM sending_domains WHERE id = ?`,
    )
    .bind(domainId)
    .first<{
      status: string;
      failureReason: string | null;
      dnsWarningSince: number | null;
      recordStates: string | null;
      dkimMissingChecks: number;
    }>();

const workspaceRow = (workspaceId: string) =>
  db
    .prepare(
      `SELECT provider_tenant AS providerTenant, sender_version AS senderVersion,
              replicated_sender_version AS replicatedSenderVersion
       FROM workspaces WHERE id = ?`,
    )
    .bind(workspaceId)
    .first<{
      providerTenant: string | null;
      senderVersion: number;
      replicatedSenderVersion: number;
    }>();

const domainName = () => `${hex().slice(0, 10)}.example.test`;

/** Waits for verification as SES would once the records are published. */
async function verifyWhenAssociated(h: Harness, domain: string, domainId: string): Promise<void> {
  await h.drive(async () => (await statusOf(domainId)) === "pending_dns");
  h.provider.setDomainStatus(h.region, domain, "success");
  await h.drive(async () => (await statusOf(domainId)) === "verified");
}

const lastCheckedAtOf = async (domainId: string) =>
  (
    await db
      .prepare("SELECT last_checked_at AS at FROM sending_domains WHERE id = ?")
      .bind(domainId)
      .first<{ at: number | null }>()
  )?.at ?? null;

/** Moves to the domain's next daily check and runs it. */
async function nextDailyCheck(h: Harness, domainId: string): Promise<void> {
  const job = await db
    .prepare("SELECT kind, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
    .bind(domainId)
    .first<{ kind: string; nextAt: number }>();
  expect(job?.kind).toBe("check_integrity");
  h.clock.set(Math.max(h.clock.now(), job!.nextAt));
  const before = await lastCheckedAtOf(domainId);
  await h.drive(async () => {
    const at = await lastCheckedAtOf(domainId);
    return (at !== null && at !== before) || (await statusOf(domainId)) !== "verified";
  }, 10);
}

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  // No log line carries a domain name or an address (ADR 0032): only IDs and outcomes.
  for (const line of logged) expect(line).not.toMatch(/example\.test/);
});

describe("provisioning runner (ADR 0039)", () => {
  it("walks a domain from ownership to verified: tenant first, then identity, MAIL FROM, association, versioned once", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);

    expect(h.provider.calls.map((c) => c.operation)).toEqual([
      "createTenant",
      "associate",
      "associate",
      "createDomain",
      "setMailFrom",
      "associate",
      "getDomain",
    ]);
    // Paced: never two calls of the Region closer than the interval, the pacing written before each.
    const times = h.provider.calls.map((c) => c.at);
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(INTERVAL);
    }
    expect(h.pacingWrites.map((p) => p.lastCallAt)).toEqual(times);
    const row = await workspaceRow(ws);
    expect(row?.providerTenant).toBe(ws);
    // The tenant and the verification each wrote a version; replication caught up.
    await h.drive(async () => (await workspaceRow(ws))!.replicatedSenderVersion === 2);
    expect((await workspaceRow(ws))!.senderVersion).toBe(2);
  });

  it("keeps lastCheckedAt for our DNS check of the records shown: cleared at the claim, set by the identity's records' check, not by the provider's reads", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    // A check before the TXT record is published, as the user would see it.
    await db
      .prepare("UPDATE sending_domains SET last_checked_at = ?, record_states = ? WHERE id = ?")
      .bind(
        START - 1,
        JSON.stringify([{ purpose: "ownership", name: "x", state: "missing" }]),
        domainId,
      )
      .run();
    await h.drive(async () => (await statusOf(domainId)) === "provisioning");
    // The ownership check's time and states belong to the TXT record, no longer shown.
    expect(await lastCheckedAtOf(domainId)).toBeNull();
    expect((await rowOf(domainId))?.recordStates).toBeNull();
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns");
    await h.drive(async () => (await lastCheckedAtOf(domainId)) !== null);
    const dnsCheckAt = (await lastCheckedAtOf(domainId))!;
    const reads = () => h.provider.calls.filter((c) => c.operation === "getDomain");
    await h.drive(async () => reads().length >= 2);
    expect(reads().at(-1)!.at).toBeGreaterThan(dnsCheckAt);
    expect(await lastCheckedAtOf(domainId)).toBe(dnsCheckAt);
  });

  it("after a create whose outcome is unknown, makes no second identity: the repeat answers already_exists, the read adopts it", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    h.provider.seedTenant(h.region, (await workspaceRow(ws))!.providerTenant!, {
      "customer-lite:environment": "test",
      "customer-lite:workspace": ws,
    });
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    h.provider.failNext("createDomain", "unknown_after_effect");
    await verifyWhenAssociated(h, domain, domainId);
    expect(h.provider.calls.slice(0, 5).map((c) => [c.operation, c.status])).toEqual([
      ["createDomain", "unknown"],
      ["createDomain", "already_exists"],
      ["getDomain", "ok"],
      // The runner's first call naming a resource by ARN follows a tenant answer.
      ["getTenant", "ok"],
      ["listTenantsOf", "ok"],
    ]);
    // Adopted only after the read found it tagged for this workspace, its tenants this one's alone.
    expect(
      (
        await db
          .prepare("SELECT identity_created_at AS at FROM sending_domains WHERE id = ?")
          .bind(domainId)
          .first<{ at: number }>()
      )?.at,
    ).not.toBeNull();
  });

  it("a create with no effect is created once the read finds nothing", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    h.provider.seedTenant(h.region, (await workspaceRow(ws))!.providerTenant!, {
      "customer-lite:environment": "test",
      "customer-lite:workspace": ws,
    });
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    h.provider.failNext("createDomain", "unknown");
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns");
    expect(h.provider.calls.slice(0, 3).map((c) => [c.operation, c.status])).toEqual([
      ["createDomain", "unknown"],
      ["createDomain", "ok"],
      ["setMailFrom", "ok"],
    ]);
    // Retried after backoff, not at once.
    expect(h.provider.calls[1]!.at - h.provider.calls[0]!.at).toBeGreaterThan(INTERVAL);
  });

  it("fails a domain whose provider keeps answering that the identity exists and then that it does not, rather than creating again forever", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    h.provider.seedTenant(h.region, (await workspaceRow(ws))!.providerTenant!, {
      "customer-lite:environment": "test",
      "customer-lite:workspace": ws,
    });
    const fake = h.provider;
    h.deps.provider = {
      ...fake,
      createDomain: () => Promise.resolve({ status: "already_exists", providerReason: "exists" }),
      getDomain: () => Promise.resolve({ status: "not_found", providerReason: "none" }),
    } as typeof fake;
    const domainId = await addDomain(ws, domainName());
    await h.drive(async () => {
      const status = await statusOf(domainId);
      return status === "failed" || status === null;
    }, 200);
    expect(await rowOf(domainId)).toMatchObject({ status: "failed" });
  });

  it("never adopts an existing identity tagged for another workspace: domain_in_use, with nothing set on it", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    h.provider.seedTenant(h.region, (await workspaceRow(ws))!.providerTenant!, {
      "customer-lite:environment": "test",
      "customer-lite:workspace": ws,
    });
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, {
      tags: { "customer-lite:environment": "test", "customer-lite:workspace": "wsp_someone" },
    });
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await rowOf(domainId))?.status === "failed");
    expect(await rowOf(domainId)).toMatchObject({ failureReason: "domain_in_use" });
    // After the create found it: only reads, nothing set, associated, or deleted.
    const after = h.provider.calls
      .slice(h.provider.calls.findIndex((c) => c.operation === "createDomain") + 1)
      .map((c) => c.operation);
    expect(after.every((operation) => operation === "getDomain")).toBe(true);
  });

  it("gives a domain to one workspace only: the second claimant fails domain_in_use and its rows alone change", async () => {
    const h = harness();
    const a = await seedWorkspace(h);
    const b = await seedWorkspace(h);
    const domain = domainName();
    const inA = await addDomain(a, domain);
    const inB = await addDomain(b, domain, START + 1);
    const untouched = await addDomain(b, domainName(), START + 10 * 86_400_000);
    await h.drive(async () => (await statusOf(inB)) === "failed");
    expect(await rowOf(inB)).toMatchObject({ failureReason: "domain_in_use" });
    expect(await statusOf(inA)).toBe("provisioning");
    expect(await statusOf(untouched)).toBe("pending_ownership");
    expect(h.raised.filter((r) => r.workspaceId === b).map((r) => r.incident.condition)).toEqual([
      "provisioning:check_ownership:domain_in_use",
    ]);
    // No call names b's tenant.
    expect(h.provider.calls.some((c) => c.tenant === b)).toBe(false);
  });

  it("removes a verified domain: out of the sender setup at once, the identity deleted after the replicas, then the row", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const before = h.provider.calls.length;
    expect(
      await startSendingDomainRemoval(
        { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
        ws,
        domainId,
      ),
    ).toBe("removing");
    expect(await statusOf(domainId)).toBe("removing");
    await h.drive(async () => (await statusOf(domainId)) === null);
    expect(h.provider.calls.slice(before).map((c) => c.operation)).toEqual([
      "getDomain",
      "disassociate",
      "deleteDomain",
    ]);
    // The identity was deleted only after every store took the version without it.
    const deletedAt = h.provider.calls.at(-1)!.at;
    expect((await workspaceRow(ws))!.replicatedSenderVersion).toBe(3);
    expect(deletedAt).toBeGreaterThan(START);
  });

  it("never deletes an identity of the name that is not this workspace's", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns");
    h.provider.setDomainChecks(h.region, domain, {
      tags: { "customer-lite:environment": "test", "customer-lite:workspace": "wsp_someone" },
    });
    await startSendingDomainRemoval(
      { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
      ws,
      domainId,
    );
    await h.drive(
      async () =>
        (await rowOf(domainId))?.status === "failed" || (await statusOf(domainId)) === null,
    );
    expect(h.provider.calls.some((c) => c.operation === "deleteDomain")).toBe(false);
  });

  it("keeps sending through a DNS warning: proxied records are shown, the admins mailed once, and it clears", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const tokens = await db
      .prepare("SELECT dkim_tokens AS tokens FROM sending_domains WHERE id = ?")
      .bind(domainId)
      .first<{ tokens: string }>();
    const [token] = JSON.parse(tokens!.tokens) as string[];
    h.dns.set(`${token}._domainkey.${domain}`, "proxied");
    await nextDailyCheck(h, domainId);
    await nextDailyCheck(h, domainId);
    const warned = (await rowOf(domainId))!;
    expect(warned.status).toBe("verified");
    expect(warned.dnsWarningSince).not.toBeNull();
    expect(JSON.parse(warned.recordStates!)).toContainEqual(
      expect.objectContaining({ purpose: "dkim", state: "proxied" }),
    );
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.text).toContain("Set this record to DNS only");
    h.dns.states.clear();
    await nextDailyCheck(h, domainId);
    expect(await rowOf(domainId)).toMatchObject({ status: "verified", dnsWarningSince: null });
    expect(h.mails).toHaveLength(1);
  });

  it("mails a DNS warning again only after a definite rejection, never after an unknown outcome", async () => {
    const answers: ("unknown" | "rejected")[] = [];
    const sent: SystemMail[] = [];
    const h = harness();
    h.deps.adminMail = {
      controlStore: { adminAddressesOf: () => Promise.resolve(["admin@example.test"]) },
      mailer: {
        send: (mail) => {
          sent.push(mail);
          const status = answers.shift() ?? "unknown";
          return Promise.resolve({ status, providerReason: "test" });
        },
      },
    };
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    h.dns.set(`bounce.${domain}`, "missing");
    answers.push("rejected");
    await nextDailyCheck(h, domainId);
    // Rejected: nobody got it, so the next day tries again; then unknown: it may have arrived.
    await nextDailyCheck(h, domainId);
    await nextDailyCheck(h, domainId);
    expect(sent).toHaveLength(2);
  });

  it("keeps a DNS warning's mail unclaimed when the admins could not be read, so the next day mails it", async () => {
    const sent: SystemMail[] = [];
    let readable = false;
    const h = harness();
    h.deps.adminMail = {
      controlStore: {
        adminAddressesOf: () =>
          readable ? Promise.resolve(["admin@example.test"]) : Promise.reject(new Error("down")),
      },
      mailer: {
        send: (mail) => {
          sent.push(mail);
          return Promise.resolve({ status: "accepted", providerMessageId: "m-1" });
        },
      },
    };
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    h.dns.set(`bounce.${domain}`, "missing");
    await nextDailyCheck(h, domainId);
    expect(sent).toHaveLength(0);
    readable = true;
    await nextDailyCheck(h, domainId);
    expect(sent).toHaveLength(1);
  });

  it("revokes a verified domain only on the provider's DKIM failure, never on our DNS check alone", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    for (const record of ["fakedkimone", "fakedkimtwo", "fakedkimthree"]) {
      h.dns.set(`${record}._domainkey.${domain}`, "missing");
    }
    for (let day = 1; day <= 3; day += 1) {
      await nextDailyCheck(h, domainId);
      expect((await rowOf(domainId))!.dkimMissingChecks).toBe(day);
    }
    expect(await statusOf(domainId)).toBe("verified");
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:check_integrity:dkim_missing",
    );
    h.provider.setDomainChecks(h.region, domain, { dkim: "failed" });
    await nextDailyCheck(h, domainId);
    expect(await rowOf(domainId)).toMatchObject({ status: "removing" });
  });

  it("returns a verified domain to pending_dns on a MAIL FROM failure, out of the sender setup, its claim kept", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const version = (await workspaceRow(ws))!.senderVersion;
    h.provider.setDomainChecks(h.region, domain, {
      mailFrom: { domain: `bounce.${domain}`, status: "failed", rejectOnMxFailure: true },
    });
    await nextDailyCheck(h, domainId);
    expect(await statusOf(domainId)).toBe("pending_dns");
    expect((await workspaceRow(ws))!.senderVersion).toBe(version + 1);
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:check_integrity:mail_from_failed",
    );
    // The MAIL FROM is set again, and the domain verifies again once SES sees it.
    h.provider.setDomainStatus(h.region, domain, "success");
    await h.drive(async () => (await statusOf(domainId)) === "verified");
    expect(h.provider.calls.filter((c) => c.operation === "setMailFrom")).toHaveLength(2);
  });

  it("deletes a domain SES never verified once its window ends, and releases the claim", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await statusOf(domainId)) === "expired", 400);
    const ops = h.provider.calls.map((c) => c.operation);
    expect(ops.slice(-3)).toEqual(["getDomain", "disassociate", "deleteDomain"]);
    // The last read before deletion came no later than the window's end.
    const created = h.provider.calls.find((c) => c.operation === "createDomain")!.at;
    const deleted = h.provider.calls.at(-1)!.at;
    expect(deleted - created).toBeLessThanOrEqual(72 * 3_600_000 + 10 * 60_000);
  });

  it("reads a refused read of the identity as gone only once the credential answers for the tenant", async () => {
    const h = harness();
    const tenant = `tn-${hex().slice(0, 8)}`;
    const ws = await seedWorkspace(h, tenant);
    h.provider.seedTenant(h.region, tenant, {
      "customer-lite:environment": "test",
      "customer-lite:workspace": ws,
    });
    const domain = domainName();
    // An identity the credential cannot read: missing, untagged, or another installation's.
    h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
    const domainId = await addDomain(ws, domain);
    await db.batch([
      db
        .prepare(
          `UPDATE sending_domains SET status = 'removing', removal_reason = 'removed', claimed_at = 1,
             expires_at = NULL, identity_created_at = 1 WHERE id = ?`,
        )
        .bind(domainId),
      db
        .prepare("UPDATE provisioning_jobs SET kind = 'remove_domain' WHERE domain_id = ?")
        .bind(domainId),
    ]);
    // A credential refused outright: the probe fails too, and nothing is concluded.
    h.provider.failNext("getTenant", "unavailable");
    await h.drive(async () => h.provider.calls.length === 2);
    expect(h.provider.calls.map((c) => [c.operation, c.status])).toEqual([
      ["getDomain", "access_denied"],
      ["getTenant", "unavailable"],
    ]);
    expect(await statusOf(domainId)).toBe("removing");
    // Once the tenant answers, the identity is outside this installation's reach: released, never deleted.
    await h.drive(async () => (await statusOf(domainId)) === null);
    expect(h.provider.calls.some((c) => c.operation === "deleteDomain")).toBe(false);
    // The probe that settled it came straight after a refused read, never after an old one.
    expect(h.provider.calls.slice(2, 4).map((c) => [c.operation, c.status])).toEqual([
      ["getDomain", "access_denied"],
      ["getTenant", "ok"],
    ]);
  });

  it("reads the identity again after a probe that settled nothing, so a credential back in reach deletes its own identity", async () => {
    const h = harness();
    const tenant = `tn-${hex().slice(0, 8)}`;
    const ws = await seedWorkspace(h, tenant);
    h.provider.seedTenant(h.region, tenant, {
      "customer-lite:environment": "test",
      "customer-lite:workspace": ws,
    });
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
    const domainId = await addDomain(ws, domain);
    await db.batch([
      db
        .prepare(
          `UPDATE sending_domains SET status = 'removing', removal_reason = 'removed', claimed_at = 1,
             expires_at = NULL, identity_created_at = 1 WHERE id = ?`,
        )
        .bind(domainId),
      db
        .prepare("UPDATE provisioning_jobs SET kind = 'remove_domain' WHERE domain_id = ?")
        .bind(domainId),
    ]);
    h.provider.failNext("getTenant", "unavailable");
    await h.drive(async () => h.provider.calls.length === 2);
    // The credential was refused outright, and is back: the identity, ours, reads again.
    h.provider.seedDomain(h.region, domain, {
      tags: { "customer-lite:environment": "test", "customer-lite:workspace": ws },
    });
    await h.drive(async () => (await statusOf(domainId)) === null, 50);
    expect(h.provider.calls.some((c) => c.operation === "deleteDomain")).toBe(true);
  });

  it("revokes a verified domain whose identity is gone only when it is gone again an hour later", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    h.provider.removeDomain(h.region, domain);
    const stepOf = async () =>
      (await db
        .prepare("SELECT step, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
        .bind(domainId)
        .first<{ step: string | null; nextAt: number }>())!;
    h.clock.set((await stepOf()).nextAt);
    await h.drive(async () => (await stepOf()).step === "confirm", 10);
    expect(await statusOf(domainId)).toBe("verified");
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:check_integrity:failed",
    );
    await h.drive(async () => (await statusOf(domainId)) !== "verified", 10);
    expect(await rowOf(domainId)).toMatchObject({ status: "removing" });
    const reads = h.provider.calls.filter((c) => c.operation === "getDomain").slice(-2);
    expect(reads[1]!.at - reads[0]!.at).toBeGreaterThanOrEqual(3_600_000);
  });

  it("keeps a verified domain whose identity the MAIL FROM repair finds gone until the integrity read finds it gone an hour later", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const jobOf = async () =>
      (await db
        .prepare("SELECT kind, step, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
        .bind(domainId)
        .first<{ kind: string; step: string | null; nextAt: number }>())!;
    h.provider.setDomainChecks(h.region, domain, {
      mailFrom: { domain: `elsewhere.${domain}`, status: "success", rejectOnMxFailure: true },
    });
    h.clock.set((await jobOf()).nextAt);
    await h.drive(async () => (await jobOf()).kind === "set_mail_from", 10);
    h.provider.removeDomain(h.region, domain);
    const confirmAt = h.clock.now();
    await h.drive(async () => (await jobOf()).step === "confirm", 10);
    expect(await statusOf(domainId)).toBe("verified");
    expect((await jobOf()).nextAt).toBeGreaterThanOrEqual(confirmAt + 3_600_000);
    expect(h.raised.map((r) => r.incident.condition)).not.toContain(
      "provisioning:check_integrity:revoked",
    );
  });

  it("only alerts when setting a changed MAIL FROM back fails: a verified domain keeps sending", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const jobOf = async () =>
      (await db
        .prepare("SELECT kind, step, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
        .bind(domainId)
        .first<{ kind: string; step: string | null; nextAt: number }>())!;
    h.provider.setDomainChecks(h.region, domain, {
      mailFrom: { domain: `elsewhere.${domain}`, status: "success", rejectOnMxFailure: true },
    });
    h.clock.set((await jobOf()).nextAt);
    await h.drive(async () => (await jobOf()).kind === "set_mail_from", 10);
    h.provider.failNext("setMailFrom", "rejected");
    await h.drive(async () => (await jobOf()).kind === "check_integrity", 10);
    expect(await statusOf(domainId)).toBe("verified");
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:set_mail_from:failed",
    );
  });

  it("keeps a verified domain sending when its read and the credential probe are both refused, alerting only", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const tenant = (await workspaceRow(ws))!.providerTenant!;
    h.provider.seedDomain(h.region, domain, {
      tags: { "customer-lite:environment": "test", "customer-lite:workspace": ws },
      verification: "success",
      tenants: [tenant],
      readable: false,
    });
    h.provider.failNext("getTenant", "rejected");
    const job = await db
      .prepare("SELECT next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
      .bind(domainId)
      .first<{ nextAt: number }>();
    h.clock.set(job!.nextAt);
    await h.drive(
      async () =>
        h.raised.some((r) => r.incident.condition === "provisioning:check_integrity:failed"),
      10,
    );
    expect(h.provider.calls.slice(-2).map((c) => [c.operation, c.status])).toEqual([
      ["getDomain", "access_denied"],
      ["getTenant", "rejected"],
    ]);
    expect(await statusOf(domainId)).toBe("verified");
    // Nothing concluded: the next read is the next day's.
    const next = await db
      .prepare("SELECT step, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
      .bind(domainId)
      .first<{ step: string | null; nextAt: number }>();
    expect(next).toMatchObject({ step: null });
    const probedAt = h.provider.calls.at(-1)!.at;
    expect(next!.nextAt).toBeGreaterThan(probedAt + 3_600_000);
  });

  it("keeps a verified domain whose confirm read finds the identity back, and reads it again the next day", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const jobOf = async () =>
      (await db
        .prepare("SELECT kind, step, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
        .bind(domainId)
        .first<{ kind: string; step: string | null; nextAt: number }>())!;
    // Gone for one read only: the provider's odd answer.
    h.clock.set((await jobOf()).nextAt);
    const tenant = (await workspaceRow(ws))!.providerTenant!;
    h.provider.removeDomain(h.region, domain);
    await h.drive(async () => (await jobOf()).step === "confirm", 10);
    h.provider.seedDomain(h.region, domain, {
      tags: { "customer-lite:environment": "test", "customer-lite:workspace": ws },
      verification: "success",
      mailFrom: { domain: `bounce.${domain}`, status: "success", rejectOnMxFailure: true },
      tenants: [tenant],
    });
    const back = (await jobOf()).nextAt;
    await h.drive(async () => (await jobOf()).step === null, 10);
    expect(await statusOf(domainId)).toBe("verified");
    expect((await jobOf()).nextAt).toBeGreaterThanOrEqual(back + 86_400_000 - 60_000);
  });

  it("deletes a domain the user removes while its revocation is finishing, never leaving it failed", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    h.provider.setDomainChecks(h.region, domain, { dkim: "failed" });
    await nextDailyCheck(h, domainId);
    expect(await rowOf(domainId)).toMatchObject({ status: "removing" });
    // The user's removal lands while the last step's call is in flight.
    const provider = h.provider;
    let removed = false;
    h.deps.provider = {
      ...provider,
      deleteDomain: async (region, name) => {
        const outcome = await provider.deleteDomain(region, name);
        if (!removed) {
          removed = true;
          await startSendingDomainRemoval(
            { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
            ws,
            domainId,
          );
        }
        return outcome;
      },
    } as typeof provider;
    await h.drive(async () => (await statusOf(domainId)) !== "removing", 200);
    expect(removed).toBe(true);
    expect(await statusOf(domainId)).toBeNull();
  });

  it("keeps a removed domain's identity until every store took the version without it, however long replication lags within the bound", async () => {
    const behind = { value: false };
    const h = harness();
    h.deps.replication = {
      ...h.deps.replication,
      executor: {
        execute: () =>
          behind.value
            ? Promise.reject(new Error("store unavailable"))
            : Promise.resolve({ applied: true } as never),
      },
    };
    const ws = await seedWorkspace(h);
    await db
      .prepare("INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)")
      .bind(`prj_${hex()}`, ws)
      .run();
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    await h.drive(
      async () =>
        (await workspaceRow(ws))!.replicatedSenderVersion ===
        (await workspaceRow(ws))!.senderVersion,
    );
    behind.value = true;
    const removedAt = h.clock.now();
    await startSendingDomainRemoval(
      { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
      ws,
      domainId,
    );
    // Twenty minutes behind: nothing is disassociated or deleted.
    await h.drive(async () => h.clock.now() >= removedAt + 20 * 60_000, 100);
    expect(
      h.provider.calls.some(
        (c) => c.operation === "disassociate" || c.operation === "deleteDomain",
      ),
    ).toBe(false);
    behind.value = false;
    const caughtUpFrom = h.clock.now();
    await h.drive(async () => (await statusOf(domainId)) === null, 100);
    const disassociated = h.provider.calls.find((c) => c.operation === "disassociate")!;
    expect(disassociated.at).toBeLessThan(removedAt + 3_600_000);
    // One delivery lease after the replicas took it, so a message claimed just before can finish.
    expect(disassociated.at).toBeGreaterThanOrEqual(caughtUpFrom + 5 * 60_000);
    expect(h.raised.map((r) => r.incident.condition)).not.toContain(
      "provisioning:remove_domain:replication_late",
    );
  });

  it("goes on with an alert once replication is still behind at the bound", async () => {
    const h = harness();
    h.deps.replication = {
      ...h.deps.replication,
      executor: { execute: () => Promise.reject(new Error("store unavailable")) },
    };
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    await db
      .prepare("INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)")
      .bind(`prj_${hex()}`, ws)
      .run();
    const removedAt = h.clock.now();
    await startSendingDomainRemoval(
      { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
      ws,
      domainId,
    );
    await h.drive(async () => (await statusOf(domainId)) === null, 300);
    const disassociated = h.provider.calls.find((c) => c.operation === "disassociate")!;
    expect(disassociated.at).toBeGreaterThanOrEqual(removedAt + 3_600_000);
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:remove_domain:replication_late",
    );
  });

  it("logs a thrown error by its kind only, never its message, which can name the domain", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    const domain = domainName();
    await addDomain(ws, domain);
    h.provider.createDomain = () => Promise.reject(new Error(`identity ${domain} exploded`));
    await h.drive(async () => logged.length > 0, 20);
    expect(logged.join("\n")).not.toContain(domain);
  });

  it("never runs a step at once after its lease ran out again and again: it backs off, the tenth alerts, and none counts toward failing the domain", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    const domainId = await addDomain(ws, domainName());
    await db.batch([
      db
        .prepare(
          `UPDATE sending_domains SET status = 'provisioning', claimed_at = 1, expires_at = NULL WHERE id = ?`,
        )
        .bind(domainId),
      db
        .prepare(
          `UPDATE provisioning_jobs SET kind = 'create_domain', unsettled_attempts = 9, first_attempted_at = 1,
             lease_owner = 'lse_gone', lease_expires_at = ? WHERE domain_id = ?`,
        )
        .bind(START - 1, domainId),
    ]);
    await h.runner.tick();
    expect(h.provider.calls).toEqual([]);
    const jobOf = async () =>
      (await db
        .prepare(
          `SELECT attempts, unsettled_attempts AS unsettled, next_at AS nextAt
           FROM provisioning_jobs WHERE domain_id = ?`,
        )
        .bind(domainId)
        .first<{ attempts: number; unsettled: number; nextAt: number }>())!;
    const job = await jobOf();
    expect(job).toMatchObject({ attempts: 0, unsettled: 10 });
    expect(job.nextAt).toBeGreaterThan(START);
    expect(h.raised.map((r) => r.incident.condition)).toEqual(["provisioning:runner:error"]);
    // The provider's own unknown answer after them is its first: the domain stays.
    h.provider.failNext("createDomain", "unknown");
    h.clock.set(job.nextAt);
    await h.runner.tick();
    expect(await statusOf(domainId)).toBe("provisioning");
    expect(await jobOf()).toMatchObject({ attempts: 1, unsettled: 0 });
  });

  it("starts no provider's unavailable window with a store incident: a day of thrown steps, then one unavailable, keeps the domain", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    const domainId = await addDomain(ws, domainName());
    await db.batch([
      db
        .prepare(
          `UPDATE sending_domains SET status = 'provisioning', claimed_at = 1, expires_at = NULL WHERE id = ?`,
        )
        .bind(domainId),
      db
        .prepare(
          `UPDATE provisioning_jobs SET kind = 'create_domain', first_attempted_at = NULL,
             lease_owner = 'lse_gone', lease_expires_at = ? WHERE domain_id = ?`,
        )
        .bind(START - 1, domainId),
    ]);
    await h.runner.tick();
    const first = await db
      .prepare(
        "SELECT first_attempted_at AS f, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?",
      )
      .bind(domainId)
      .first<{ f: number | null; nextAt: number }>();
    expect(first!.f).toBeNull();
    h.clock.set(first!.nextAt + 25 * 3_600_000);
    h.provider.failNext("createDomain", "unavailable");
    await h.runner.tick();
    expect(await statusOf(domainId)).toBe("provisioning");
  });

  it("fails a domain whose identity reads as this workspace's but whose tenants keep reading as gone, rather than creating again forever", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    h.provider.seedTenant(h.region, (await workspaceRow(ws))!.providerTenant!, {
      "customer-lite:environment": "test",
      "customer-lite:workspace": ws,
    });
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, {
      tags: { "customer-lite:environment": "test", "customer-lite:workspace": ws },
    });
    const fake = h.provider;
    h.deps.provider = {
      ...fake,
      listTenantsOf: () => Promise.resolve({ status: "not_found", providerReason: "none" }),
    } as typeof fake;
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await statusOf(domainId)) === "failed", 200);
    expect(await statusOf(domainId)).toBe("failed");
  });

  it("takes a job whose lease ran out as an unknown outcome: no call, a counted retry later", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await db
      .prepare(
        `UPDATE sending_domains SET status = 'provisioning', claimed_at = ?, expires_at = NULL WHERE id = ?`,
      )
      .bind(START, domainId)
      .run();
    await db
      .prepare(
        `UPDATE provisioning_jobs SET kind = 'create_domain', lease_owner = 'lse_gone', lease_expires_at = ?
         WHERE domain_id = ?`,
      )
      .bind(START - 1, domainId)
      .run();
    await h.runner.tick();
    expect(h.provider.calls).toEqual([]);
    const job = await db
      .prepare(
        `SELECT attempts, unsettled_attempts AS unsettled, provider_reason AS reason, next_at AS nextAt
         FROM provisioning_jobs WHERE domain_id = ?`,
      )
      .bind(domainId)
      .first<{ attempts: number; unsettled: number; reason: string; nextAt: number }>();
    expect(job).toMatchObject({ attempts: 0, unsettled: 1, reason: "lease_expired" });
    expect(job!.nextAt).toBeGreaterThan(START);
    const row = await db
      .prepare("SELECT last_unknown_create_at AS at FROM sending_domains WHERE id = ?")
      .bind(domainId)
      .first<{ at: number | null }>();
    expect(row?.at).toBe(START);
  });

  it("in cloud mode keeps a domain without a plan waiting, its claim not taken, until the plan comes", async () => {
    let plan = false;
    const h = harness({ hasPlan: () => Promise.resolve(plan) });
    const ws = await seedWorkspace(h);
    const domainId = await addDomain(ws, domainName());
    await h.runner.tick();
    expect(
      await db
        .prepare("SELECT status, waiting_reason AS waiting FROM sending_domains WHERE id = ?")
        .bind(domainId)
        .first(),
    ).toEqual({ status: "pending_ownership", waiting: "no_plan" });
    expect(h.provider.calls).toEqual([]);
    plan = true;
    await h.drive(async () => (await statusOf(domainId)) === "provisioning");
  });

  describe("a workspace's proven domains past its claim limits", () => {
    /** Two domains whose TXT records are seen at the same tick, with room for one unverified. */
    async function twoAtTheLimit() {
      const h = harness();
      h.deps.settings = {
        ...h.deps.settings,
        limits: { maxClaimHolding: 10, maxUnverified: 1, maxAddsPerDay: 10 },
      };
      const ws = await seedWorkspace(h);
      const names = [domainName(), domainName()];
      const ids = [await addDomain(ws, names[0]!), await addDomain(ws, names[1]!)];
      const rows = async () =>
        (
          await db
            .prepare(
              `SELECT id, status, waiting_reason AS waiting, last_checked_at AS checkedAt
               FROM sending_domains WHERE workspace_id = ?`,
            )
            .bind(ws)
            .all<{ id: string; status: string; waiting: string | null; checkedAt: number | null }>()
        ).results;
      await h.drive(async () => (await rows()).some((d) => d.waiting === "domain_limit"));
      const waiting = (await rows()).find((d) => d.status === "pending_ownership")!;
      const first = ids.indexOf(waiting.id) === 0 ? 1 : 0;
      const rowOfWaiting = async () => (await rows()).find((d) => d.id === waiting.id)!;
      return { h, names, ids, first, second: 1 - first, rowOfWaiting };
    }

    it("claims only as many as the limits allow; the rest wait, checked again, until one is verified", async () => {
      const { h, names, ids, first, second, rowOfWaiting } = await twoAtTheLimit();
      expect(await statusOf(ids[first]!)).toBe("provisioning");
      // Each later check finds the limits still reached while the first is unverified.
      const checkedAt = (await rowOfWaiting()).checkedAt!;
      await h.drive(async () => (await rowOfWaiting()).checkedAt! > checkedAt);
      expect(await rowOfWaiting()).toMatchObject({
        status: "pending_ownership",
        waiting: "domain_limit",
      });
      // Without its TXT record, it waits for the record instead, and for the limits once it is back.
      const txt = `_customer-lite.${names[second]!}`;
      h.dns.set(txt, "missing");
      await h.drive(async () => (await rowOfWaiting()).waiting === null);
      h.dns.set(txt, "present");
      await h.drive(async () => (await rowOfWaiting()).waiting === "domain_limit");
      // Once the first is verified, a later check takes the claim of the second.
      await verifyWhenAssociated(h, names[first]!, ids[first]!);
      await verifyWhenAssociated(h, names[second]!, ids[second]!);
    });

    it("expires a domain still waiting for the limits when its ownership window ends", async () => {
      const { h, rowOfWaiting } = await twoAtTheLimit();
      // A check every 15 minutes for 72 hours, beside the first domain's own jobs.
      await h.drive(async () => (await rowOfWaiting()).status === "expired", 1000);
      expect((await rowOfWaiting()).waiting).toBeNull();
      expect(h.clock.now()).toBeGreaterThanOrEqual(START + 72 * 3_600_000);
    });
  });

  it("waits on throttling, doubling the Region's interval, without counting an attempt", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    await addDomain(ws, domainName());
    h.provider.failNext("createTenant", "throttled");
    await h.drive(async () => h.provider.calls.length === 2);
    const [first, second] = h.provider.calls;
    expect([first!.status, second!.operation, second!.status]).toEqual([
      "throttled",
      "createTenant",
      "ok",
    ]);
    expect(h.pacingWrites.some((p) => p.intervalMs === 2 * INTERVAL)).toBe(true);
    expect(h.pacingWrites.at(-1)!.intervalMs).toBe(INTERVAL);
  });

  it("keeps a step that throws retrying with backoff, never failing its domain, and alerts on the tenth", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, "tn-x");
    const domainId = await addDomain(ws, domainName());
    // A pending_dns domain without its DKIM: the step cannot run.
    await db.batch([
      db
        .prepare("UPDATE sending_domains SET status = 'pending_dns', claimed_at = 1 WHERE id = ?")
        .bind(domainId),
      db
        .prepare("UPDATE provisioning_jobs SET kind = 'check_verification' WHERE domain_id = ?")
        .bind(domainId),
    ]);
    for (let i = 0; i < 10; i += 1) {
      const { nextWakeAt } = await h.runner.tick();
      h.clock.set(nextWakeAt!);
    }
    expect(await statusOf(domainId)).toBe("pending_dns");
    expect(h.raised.map((r) => r.incident.condition)).toEqual(["provisioning:runner:error"]);
    expect(logged.some((line) => line.includes(domainId) || line.includes("pjb_"))).toBe(true);
  });

  it("answers every tick asked for while one runs with one tick after it, so no two calls overlap", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    await addDomain(ws, domainName());
    let inFlight = 0;
    let most = 0;
    const store = h.deps.store;
    h.deps.store = {
      ...store,
      claimNextJob: async (claim) => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        try {
          return await store.claimNextJob(claim);
        } finally {
          inFlight -= 1;
        }
      },
    };
    const [first, second, third] = [h.runner.tick(), h.runner.tick(), h.runner.tick()];
    expect(second).not.toBe(first);
    expect(third).toBe(second);
    await second;
    expect(most).toBe(1);
  });

  it("keeps the unsettled count while a call waits for the pacing", async () => {
    const h = harness();
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    const domainId = await addDomain(ws, domainName());
    await db.batch([
      db
        .prepare(
          `UPDATE sending_domains SET status = 'provisioning', claimed_at = 1, expires_at = NULL WHERE id = ?`,
        )
        .bind(domainId),
      db
        .prepare(
          "UPDATE provisioning_jobs SET kind = 'create_domain', unsettled_attempts = 3 WHERE domain_id = ?",
        )
        .bind(domainId),
    ]);
    await h.deps.pacing.write({ lastCallAt: h.clock.now(), intervalMs: INTERVAL, recentCalls: [] });
    await h.runner.tick();
    expect(h.provider.calls).toEqual([]);
    const job = await db
      .prepare("SELECT unsettled_attempts AS unsettled FROM provisioning_jobs WHERE domain_id = ?")
      .bind(domainId)
      .first<{ unsettled: number }>();
    expect(job).toEqual({ unsettled: 3 });
  });

  it("runs once more for a tick asked for while one runs, so a job written meanwhile gets its wake", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = h.deps.store;
    h.deps.store = {
      ...store,
      // The running tick has read the next due time, and waits before answering it.
      nextJobAt: async (region) => {
        const due = await store.nextJobAt(region);
        await gate;
        return due;
      },
    };
    const first = h.runner.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await addDomain(ws, domainName(), h.clock.now() + 60_000);
    const second = h.runner.tick();
    release();
    expect((await second).nextWakeAt).toBe(h.clock.now() + 60_000);
    await first;
  });

  it("keeps the wake for an alert left unraised after the last drain, through a drain too early to read it", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const job = await db
      .prepare("SELECT next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
      .bind(domainId)
      .first<{ nextAt: number }>();
    const at = job!.nextAt;
    // A drain 30 seconds before the job, with nothing to raise.
    h.clock.set(at - 30_000);
    await h.runner.tick();
    const sink = h.deps.alerts;
    let failing = true;
    h.deps.alerts = {
      ...sink,
      raiseProvisioning: (occurrences) =>
        failing ? Promise.reject(new Error("sink down")) : sink.raiseProvisioning(occurrences),
    };
    h.clock.set(at);
    h.provider.failNext("getDomain", "rejected");
    await h.runner.tick();
    failing = false;
    // The next drain runs, but the row is not yet a minute old.
    h.clock.set(at + 31_000);
    const { nextWakeAt } = await h.runner.tick();
    expect(h.raised).toEqual([]);
    // The next drain's time, a minute after this one, not the next day's job.
    expect(nextWakeAt!).toBe(at + 31_000 + 60_000);
    h.clock.set(nextWakeAt!);
    await h.runner.tick();
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:check_integrity:failed",
    );
  });

  it("wakes again within a minute when an alert could not be raised, to raise it from the outbox", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const sink = h.deps.alerts;
    let failing = true;
    h.deps.alerts = {
      ...sink,
      raiseProvisioning: (occurrences) =>
        failing ? Promise.reject(new Error("sink down")) : sink.raiseProvisioning(occurrences),
    };
    const job = await db
      .prepare("SELECT next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
      .bind(domainId)
      .first<{ nextAt: number }>();
    h.clock.set(job!.nextAt);
    h.provider.failNext("getDomain", "rejected");
    const { nextWakeAt } = await h.runner.tick();
    expect(nextWakeAt).not.toBeNull();
    expect(nextWakeAt!).toBeLessThanOrEqual(h.clock.now() + 60_001);
    // A tick within the minute, with nothing to raise of its own, keeps that wake.
    h.clock.set(h.clock.now() + 1_000);
    expect((await h.runner.tick()).nextWakeAt).toBe(nextWakeAt);
    failing = false;
    h.clock.set(nextWakeAt!);
    await h.runner.tick();
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:check_integrity:failed",
    );
    // Raised: the next wake is the job's again.
    expect((await h.runner.tick()).nextWakeAt!).toBeGreaterThan(h.clock.now() + 3_600_000);
  });
});

describe('provisioning runner: provider gaps (ADR 0039, amendment "Tenant calls first, and a refused identity read")', () => {
  const tagsFor = (ws: string) => ({
    "customer-lite:environment": "test",
    "customer-lite:workspace": ws,
  });
  /** A workspace whose tenant the operator recorded, so the runner makes no tenant job's call. */
  async function recordedTenant(h: Harness): Promise<string> {
    const tenant = `tn-${hex().slice(0, 8)}`;
    const ws = await seedWorkspace(h, tenant);
    h.provider.seedTenant(h.region, tenant, tagsFor(ws));
    return ws;
  }
  const ARN_NAMED = new Set(["associate", "disassociate", "listTenantsOf"]);
  const jobOf = async (domainId: string) =>
    (await db
      .prepare(
        `SELECT kind, step, next_at AS nextAt, provider_reason AS providerReason
         FROM provisioning_jobs WHERE domain_id = ?`,
      )
      .bind(domainId)
      .first<{
        kind: string;
        step: string | null;
        nextAt: number;
        providerReason: string | null;
      }>())!;
  /** Every identity read answers `access_denied`, as under a misdeployed policy, while `refused` holds. */
  function refuseIdentityReads(h: Harness) {
    const fake = h.provider;
    const state = { refused: true, reads: [] as { name: string; at: number }[] };
    h.deps.provider = {
      ...fake,
      getDomain: (region: string, name: string) => {
        state.reads.push({ name, at: h.clock.now() });
        return state.refused
          ? Promise.resolve({ status: "access_denied" as const, providerReason: "access_denied" })
          : fake.getDomain(region, name);
      },
    } as typeof fake;
    return state;
  }
  /**
   * The installation's own identity in the Region (`PROVISIONING_PROBE_DOMAIN`), tagged so the
   * credential reads it unless `readable` is false (deleted or untagged at SES, which answers
   * `AccessDenied` for both under the tag policy; the fake would answer `not_found` for an identity
   * never seeded): the identity the probe reads after a refused identity read. The runner reads its
   * settings at each call, so setting them here is seen; the tests that pin which identity is read
   * assert the probe's reads.
   */
  function installationIdentity(h: Harness, readable = true): string {
    const probe = domainName();
    h.provider.seedDomain(h.region, probe, {
      tags: { "customer-lite:environment": "test" },
      readable,
    });
    h.deps.settings = { ...h.deps.settings, probeDomains: new Map([[h.region, probe]]) };
    return probe;
  }
  /** A domain another workspace verified at runtime in the Region: never the probe's (ADR 0007). */
  async function verifiedElsewhere(h: Harness) {
    const other = await seedWorkspace(h);
    const known = domainName();
    const knownId = await addDomain(other, known);
    await verifyWhenAssociated(h, known, knownId);
    return known;
  }
  const conditions = (h: Harness) => h.raised.map((r) => r.incident.condition);
  const domainReads = (h: Harness) =>
    h.provider.calls.filter((c) => c.operation === "getDomain").map((c) => c.domain);

  it("reads the recorded tenant before its first call naming a resource by ARN, so a wrong account shows on a tenant call", async () => {
    const h = harness();
    const ws = await recordedTenant(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    expect(h.provider.calls.map((c) => c.operation)).toEqual([
      "createDomain",
      "setMailFrom",
      "getTenant",
      "associate",
      "getDomain",
    ]);
  });

  it("makes no call naming a resource by ARN while the tenant read answers that the account is another", async () => {
    const h = harness();
    const ws = await recordedTenant(h);
    const fake = h.provider;
    const made: string[] = [];
    const record =
      <A extends unknown[], R>(operation: string, f: (...args: A) => Promise<R>) =>
      (...args: A) => {
        made.push(operation);
        return f(...args);
      };
    h.deps.provider = {
      ...fake,
      createDomain: record("createDomain", fake.createDomain),
      setMailFrom: record("setMailFrom", fake.setMailFrom),
      associate: record("associate", fake.associate),
      // As the SES adapter answers a tenant whose ARN names another account than SES_ACCOUNT_ID.
      getTenant: record("getTenant", () =>
        Promise.resolve({
          status: "unavailable" as const,
          providerReason: "provider_configuration",
        }),
      ),
    } as typeof fake;
    const domainId = await addDomain(ws, domainName());
    // Three reads: the `associate` step retries its tenant read as `unavailable`, ten minutes apart.
    await h.drive(async () => made.filter((o) => o === "getTenant").length === 3, 50);
    expect(made.some((o) => ARN_NAMED.has(o))).toBe(false);
    expect(await statusOf(domainId)).toBe("provisioning");
    expect(await jobOf(domainId)).toMatchObject({
      kind: "associate",
      providerReason: "provider_configuration",
    });
  });

  it("deletes a removed domain's identity when the recorded tenant is gone, as there is nothing to disassociate", async () => {
    const h = harness();
    const ws = await recordedTenant(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    // The tenant is deleted at the provider, and its associations with it; a new runner (a
    // restart) reads it before disassociating.
    const fake = h.provider;
    const tenant = (await workspaceRow(ws))!.providerTenant!;
    await fake.disassociate(h.region, tenant, { kind: "domain", domain });
    const disassociated = fake.calls.filter((c) => c.operation === "disassociate").length;
    const runner = createProvisioningRunner({
      ...h.deps,
      provider: {
        ...fake,
        getTenant: () => Promise.resolve({ status: "not_found" as const }),
      } as typeof fake,
    });
    await startSendingDomainRemoval(
      { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
      ws,
      domainId,
    );
    for (let i = 0; i < 50 && (await statusOf(domainId)) !== null; i += 1) {
      const { nextWakeAt } = await runner.tick();
      if (nextWakeAt !== null) h.clock.set(Math.max(h.clock.now(), nextWakeAt));
    }
    expect(await statusOf(domainId)).toBeNull();
    const operations = h.provider.calls.map((c) => c.operation);
    expect(operations).toContain("deleteDomain");
    expect(operations.filter((o) => o === "disassociate")).toHaveLength(disassociated);
  });

  it("raises a configuration alert, not domain_in_use, when an identity the installation owns is refused too", async () => {
    const h = harness();
    const known = installationIdentity(h);
    // A domain whose identity this workspace created before a lost response.
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: tagsFor(ws) });
    const domainId = await addDomain(ws, domain);
    const policy = refuseIdentityReads(h);
    await h.drive(
      async () => conditions(h).includes("provisioning:create_domain:identity_reads_refused"),
      20,
    );
    // One probe read per refused adoption read.
    expect(policy.reads.map((r) => r.name)).toEqual([domain, known]);
    expect(await rowOf(domainId)).toMatchObject({ status: "provisioning" });
    expect(
      h.raised
        .filter((r) => r.incident.condition === "provisioning:create_domain:identity_reads_refused")
        .map((r) => [r.workspaceId, r.domainId]),
    ).toEqual([[ws, domainId]]);
    expect(conditions(h)).not.toContain("provisioning:create_domain:domain_in_use");
    // Once the policy is fixed, the identity is adopted.
    policy.refused = false;
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns", 50);
  });

  it("fails the adoption after a day of refused identity reads, each pair ten minutes apart, and keeps its claim", async () => {
    const h = harness();
    const probe = installationIdentity(h);
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: tagsFor(ws) });
    const domainId = await addDomain(ws, domain);
    const policy = refuseIdentityReads(h);
    // Failed: as the identity may be ours (`already_exists`), its removal reads it first, refused too.
    await h.drive(async () => conditions(h).includes("provisioning:create_domain:failed"), 3000);
    expect(await rowOf(domainId)).toMatchObject({ status: "removing" });
    // Each adoption read is followed by one probe read, of the installation's own identity.
    const adoption = policy.reads.flatMap((r, i) => (r.name === domain ? [i] : []));
    for (const i of adoption) expect(policy.reads[i + 1]?.name).toBe(probe);
    for (let i = 1; i < adoption.length; i += 1) {
      const at = (k: number) => policy.reads[adoption[k]!]!.at;
      expect(at(i) - at(i - 1)).toBeGreaterThanOrEqual(600_000);
    }
    const first = policy.reads[adoption[0]!]!.at;
    expect(policy.reads[adoption.at(-1)!]!.at - first).toBeGreaterThanOrEqual(86_400_000 - 600_000);
    expect(adoption.length).toBeGreaterThanOrEqual(24 * 6);
    expect(
      h.raised
        .filter((r) => r.incident.condition === "provisioning:create_domain:failed")
        .map((r) => r.incident.providerReason),
    ).toEqual(["identity_reads_refused"]);
    expect(conditions(h)).not.toContain("provisioning:create_domain:domain_in_use");
  });

  it.each(["ok", "not_found"] as const)(
    "keeps domain_in_use for a refused identity when an identity the installation owns answers %s",
    async (answer) => {
      const h = harness();
      const known = installationIdentity(h);
      const ws = await recordedTenant(h);
      const domain = domainName();
      // Another installation's identity of the name, outside this credential's reach.
      h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
      if (answer === "not_found") h.provider.removeDomain(h.region, known);
      const domainId = await addDomain(ws, domain);
      await h.drive(async () => (await statusOf(domainId)) === "failed", 30);
      expect(await rowOf(domainId)).toMatchObject({ failureReason: "domain_in_use" });
      const reads = h.provider.calls.filter((c) => c.operation === "getDomain");
      // The refusal, the probe, and the refusal again, read once the probe found reads working.
      expect(reads.slice(-3).map((c) => [c.domain, c.status])).toEqual([
        [domain, "access_denied"],
        [known, answer],
        [domain, "access_denied"],
      ]);
      // The alert keeps the adapter's code for the refusal.
      expect(
        h.raised
          .filter((r) => r.incident.condition === "provisioning:create_domain:domain_in_use")
          .map((r) => r.incident.providerReason),
      ).toEqual(["fake_access_denied"]);
    },
  );

  it.each([
    ["names no identity of its own", false],
    ["names its own identity in another Region only", true],
  ] as const)(
    "probes with the workspace's tenant, never another workspace's verified domain, when the installation %s",
    async (_, elsewhere) => {
      const h = harness();
      // Another workspace's verified runtime domain of the Region: its name is never read (ADR 0007).
      const neighbour = await verifiedElsewhere(h);
      if (elsewhere) {
        h.deps.settings = {
          ...h.deps.settings,
          probeDomains: new Map([["xx-elsewhere-1", domainName()]]),
        };
      }
      const ws = await recordedTenant(h);
      const domain = domainName();
      h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
      const readsBefore = domainReads(h).length;
      const domainId = await addDomain(ws, domain);
      await h.drive(async () => (await statusOf(domainId)) === "failed", 30);
      expect(await rowOf(domainId)).toMatchObject({ failureReason: "domain_in_use" });
      const after = h.provider.calls.map((c) => [c.operation, c.domain]).slice(-3);
      expect(after).toEqual([
        ["getDomain", domain],
        ["getTenant", null],
        ["getDomain", domain],
      ]);
      expect(domainReads(h).slice(readsBefore)).not.toContain(neighbour);
    },
  );

  it("probes with the installation's own identity, never another workspace's verified domain", async () => {
    const h = harness();
    await verifiedElsewhere(h);
    const probe = installationIdentity(h);
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
    const readsBefore = domainReads(h).length;
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await statusOf(domainId)) === "failed", 30);
    // Exactly these reads, so the neighbour's domain is not among them.
    expect(domainReads(h).slice(readsBefore)).toEqual([domain, probe, domain]);
  });

  // Under the tag policy SES refuses a read of an identity it does not reach, a deleted or
  // untagged probe identity included: the probe concludes nothing and fails closed.
  it.each([
    ["another domain", false],
    ["the probe domain itself", true],
  ] as const)(
    "concludes nothing on the adoption of %s while the installation's own identity is out of reach",
    async (_, itself) => {
      const h = harness();
      const probe = installationIdentity(h, false);
      const ws = await recordedTenant(h);
      const domain = itself ? probe : domainName();
      if (!itself) h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
      const domainId = await addDomain(ws, domain);
      await h.drive(
        async () => conditions(h).includes("provisioning:create_domain:identity_reads_refused"),
        20,
      );
      expect(domainReads(h).slice(-2)).toEqual([domain, probe]);
      expect(await statusOf(domainId)).toBe("provisioning");
      expect(conditions(h)).not.toContain("provisioning:create_domain:domain_in_use");
    },
  );

  it("keeps a verified domain, and a removed domain's claim, while the installation's own identity is out of reach", async () => {
    const h = harness();
    installationIdentity(h, false);
    const ws = await seedWorkspace(h);
    const kept = domainName();
    const keptId = await addDomain(ws, kept);
    await verifyWhenAssociated(h, kept, keptId);
    const removed = domainName();
    const removedId = await addDomain(ws, removed);
    await verifyWhenAssociated(h, removed, removedId);
    const refused = Array.from({ length: 50 }, () => ({ status: "access_denied" as const }));
    ownReadsAnswer(h, kept, refused);
    const fake = h.deps.provider;
    h.deps.provider = {
      ...fake,
      getDomain: (region: string, name: string) =>
        name === removed
          ? Promise.resolve({ status: "access_denied" as const, providerReason: "access_denied" })
          : fake.getDomain(region, name),
    } as typeof fake;
    await startSendingDomainRemoval(
      { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
      ws,
      removedId,
    );
    h.clock.set((await jobOf(keptId)).nextAt);
    const from = h.clock.now();
    await h.drive(async () => h.clock.now() >= from + 3 * 3_600_000, 400);
    expect(await statusOf(keptId)).toBe("verified");
    expect(conditions(h)).not.toContain("provisioning:check_integrity:revoked");
    expect(await statusOf(removedId)).toBe("removing");
    expect(h.provider.calls.map((c) => c.operation)).not.toContain("deleteDomain");
    expect((await jobOf(removedId)).providerReason).toBe("identity_reads_refused");
  });

  it("retries the adoption read, concluding nothing, when the probe read fails", async () => {
    const h = harness();
    const known = installationIdentity(h);
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
    const fake = h.provider;
    h.deps.provider = {
      ...fake,
      getDomain: (region: string, name: string) =>
        name === known
          ? Promise.resolve({ status: "unavailable" as const, providerReason: "provider_outage" })
          : fake.getDomain(region, name),
    } as typeof fake;
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await jobOf(domainId)).providerReason === "provider_outage", 30);
    expect(await jobOf(domainId)).toMatchObject({ kind: "create_domain", step: "read" });
    expect(await statusOf(domainId)).toBe("provisioning");
    expect(conditions(h)).not.toContain("provisioning:create_domain:domain_in_use");
  });

  it("retries, not fails, the adoption when the probe's read is rejected", async () => {
    const h = harness();
    const known = installationIdentity(h);
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: {}, readable: false });
    const fake = h.provider;
    h.deps.provider = {
      ...fake,
      getDomain: (region: string, name: string) =>
        name === known
          ? Promise.resolve({ status: "rejected" as const, providerReason: "probe_rejected" })
          : fake.getDomain(region, name),
    } as typeof fake;
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await jobOf(domainId)).providerReason === "probe_rejected", 30);
    expect(await jobOf(domainId)).toMatchObject({ kind: "create_domain", step: "read" });
    expect(await statusOf(domainId)).toBe("provisioning");
    expect(conditions(h)).not.toContain("provisioning:create_domain:failed");
  });

  it("keeps a verified domain while every identity read is refused, alerting after its unavailable day: no revoke", async () => {
    const h = harness();
    installationIdentity(h);
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    refuseIdentityReads(h);
    h.clock.set((await jobOf(domainId)).nextAt);
    const from = h.clock.now();
    await h.drive(async () => h.clock.now() >= from + 25 * 3_600_000, 2000);
    expect(await statusOf(domainId)).toBe("verified");
    expect(conditions(h)).not.toContain("provisioning:check_integrity:revoked");
    expect(
      h.raised
        .filter((r) => r.incident.condition === "provisioning:check_integrity:failed")
        .map((r) => r.incident.providerReason),
    ).toContain("identity_reads_refused");
  });

  /** The domain's own identity reads answer `answers` in turn, then as the fake does. */
  function ownReadsAnswer(
    h: Harness,
    domain: string,
    answers: readonly ({ status: "access_denied" } | { status: "unavailable" })[],
  ) {
    const fake = h.provider;
    const queue = [...answers];
    h.deps.provider = {
      ...fake,
      getDomain: (region: string, name: string) => {
        const next = name === domain ? queue.shift() : undefined;
        if (next === undefined) return fake.getDomain(region, name);
        return Promise.resolve(
          next.status === "access_denied"
            ? { status: "access_denied" as const, providerReason: "access_denied" }
            : { status: "unavailable" as const, providerReason: "provider_outage" },
        );
      },
    } as typeof fake;
  }

  it("makes no ARN-named call for a recorded tenant the provider does not have, retrying as provider_tenant_missing", async () => {
    const h = harness();
    // Recorded by the operator, but not at the provider.
    const ws = await seedWorkspace(h, `tn-${hex().slice(0, 8)}`);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await h.drive(
      async () => (await jobOf(domainId))?.providerReason === "provider_tenant_missing",
      30,
    );
    expect(await jobOf(domainId)).toMatchObject({ kind: "associate" });
    expect(h.provider.calls.some((c) => ARN_NAMED.has(c.operation))).toBe(false);
    expect(await statusOf(domainId)).toBe("provisioning");
  });

  it("adopts the identity when its read, refused once, answers after a working probe", async () => {
    const h = harness();
    installationIdentity(h);
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: tagsFor(ws) });
    ownReadsAnswer(h, domain, [{ status: "access_denied" }]);
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns", 30);
    expect(conditions(h)).not.toContain("provisioning:create_domain:domain_in_use");
  });

  it("probes again after a failed re-read, rather than concluding on the old probe", async () => {
    const h = harness();
    installationIdentity(h);
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: tagsFor(ws) });
    ownReadsAnswer(h, domain, [{ status: "access_denied" }, { status: "unavailable" }]);
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await jobOf(domainId)).providerReason === "provider_outage", 30);
    expect(await jobOf(domainId)).toMatchObject({ kind: "create_domain", step: "read" });
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns", 30);
  });

  it("revokes a verified domain whose own identity is refused while the installation's identity reads", async () => {
    const h = harness();
    installationIdentity(h);
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    // Its identity left the installation's reach (untagged at the provider, say).
    ownReadsAnswer(
      h,
      domain,
      Array.from({ length: 10 }, () => ({ status: "access_denied" as const })),
    );
    h.clock.set((await jobOf(domainId)).nextAt);
    await h.drive(async () => (await statusOf(domainId)) !== "verified", 20);
    expect(await rowOf(domainId)).toMatchObject({ status: "removing" });
    expect(conditions(h)).toContain("provisioning:check_integrity:revoked");
  });

  it("keeps a pending_dns domain waiting while every identity read is refused, rather than reading its identity as gone", async () => {
    const h = harness();
    installationIdentity(h);
    const ws = await seedWorkspace(h);
    const domainId = await addDomain(ws, domainName());
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns");
    refuseIdentityReads(h);
    const from = h.clock.now();
    await h.drive(async () => h.clock.now() >= from + 3 * 3_600_000, 400);
    expect(await statusOf(domainId)).toBe("pending_dns");
    expect(await jobOf(domainId)).toMatchObject({
      kind: "check_verification",
      providerReason: "identity_reads_refused",
    });
  });

  it("keeps a removed domain's claim while every identity read is refused, rather than reading it as gone", async () => {
    const h = harness();
    installationIdentity(h);
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    refuseIdentityReads(h);
    await startSendingDomainRemoval(
      { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
      ws,
      domainId,
    );
    const from = h.clock.now();
    await h.drive(async () => h.clock.now() >= from + 3 * 3_600_000, 200);
    expect(await statusOf(domainId)).toBe("removing");
    expect(h.provider.calls.map((c) => c.operation)).not.toContain("deleteDomain");
    expect((await jobOf(domainId)).providerReason).toBe("identity_reads_refused");
  });

  it("keeps a verified domain whose MAIL FROM reads PENDING after a repair: no revoke, no pending_dns", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await verifyWhenAssociated(h, domain, domainId);
    const jobOf = async () =>
      (await db
        .prepare("SELECT kind, step, next_at AS nextAt FROM provisioning_jobs WHERE domain_id = ?")
        .bind(domainId)
        .first<{ kind: string; step: string | null; nextAt: number }>())!;
    // Someone changed the MAIL FROM; the repair sets it back, and SES checks it anew.
    h.provider.setDomainChecks(h.region, domain, {
      mailFrom: { domain: `elsewhere.${domain}`, status: "success", rejectOnMxFailure: true },
    });
    h.clock.set((await jobOf()).nextAt);
    await h.drive(async () => (await jobOf()).kind === "set_mail_from", 10);
    await h.drive(async () => (await jobOf()).kind === "check_integrity", 10);
    const repaired = await h.provider.getDomain(h.region, domain);
    expect(repaired.status).toBe("ok");
    expect(repaired).toMatchObject({ value: { mailFrom: { status: "pending" } } });
    const version = (await workspaceRow(ws))!.senderVersion;
    await nextDailyCheck(h, domainId);
    expect(await statusOf(domainId)).toBe("verified");
    expect((await jobOf()).kind).toBe("check_integrity");
    expect((await workspaceRow(ws))!.senderVersion).toBe(version);
    const conditions = h.raised.map((r) => r.incident.condition);
    expect(conditions).not.toContain("provisioning:check_integrity:mail_from_failed");
    expect(conditions).not.toContain("provisioning:check_integrity:revoked");
  });

  it("retries a delete the provider keeps refusing at most every ten minutes, alerting once a day, its claim kept", async () => {
    const h = harness();
    const ws = await seedWorkspace(h);
    const domain = domainName();
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await statusOf(domainId)) === "pending_dns");
    const fake = h.provider;
    const deletes: number[] = [];
    h.deps.provider = {
      ...fake,
      // As the SES adapter answers AccessDenied on DeleteEmailIdentity.
      deleteDomain: () => {
        deletes.push(h.clock.now());
        return Promise.resolve({ status: "unavailable" as const, providerReason: "provider_auth" });
      },
    } as typeof fake;
    await startSendingDomainRemoval(
      { store: h.deps.store, ids: h.deps.ids, clock: h.clock },
      ws,
      domainId,
    );
    const from = h.clock.now();
    await h.drive(async () => h.clock.now() >= from + 86_400_000 + 600_000, 400);
    expect(await statusOf(domainId)).toBe("removing");
    for (let i = 1; i < deletes.length; i += 1) {
      expect(deletes[i]! - deletes[i - 1]!).toBeGreaterThanOrEqual(600_000);
    }
    expect(deletes.length).toBeLessThanOrEqual(24 * 6 + 1);
    // And retried throughout the day, not given up on.
    expect(deletes.length).toBeGreaterThanOrEqual(24 * 6 - 1);
    expect(deletes.at(-1)! - deletes[0]!).toBeGreaterThanOrEqual(86_400_000 - 600_000);
    expect(
      h.raised.filter((r) => r.incident.condition === "provisioning:remove_domain:retrying"),
    ).toHaveLength(1);
  });

  it("fails an adoption whose tenants list the provider keeps refusing after a day, rather than listing forever", async () => {
    const h = harness();
    const ws = await recordedTenant(h);
    const domain = domainName();
    h.provider.seedDomain(h.region, domain, { tags: tagsFor(ws) });
    const fake = h.provider;
    const lists: number[] = [];
    h.deps.provider = {
      ...fake,
      // As the SES adapter answers AccessDenied on ListResourceTenants.
      listTenantsOf: () => {
        lists.push(h.clock.now());
        return Promise.resolve({ status: "unavailable" as const, providerReason: "provider_auth" });
      },
    } as typeof fake;
    const domainId = await addDomain(ws, domain);
    await h.drive(async () => (await statusOf(domainId)) === "failed", 400);
    expect(lists.length).toBeLessThanOrEqual(24 * 6 + 2);
    expect(lists.at(-1)! - lists[0]!).toBeGreaterThanOrEqual(86_400_000 - 600_000);
    expect(h.raised.map((r) => r.incident.condition)).toContain(
      "provisioning:create_domain:failed",
    );
  });
});
