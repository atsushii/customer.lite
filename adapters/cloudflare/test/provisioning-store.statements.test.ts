// SPDX-License-Identifier: AGPL-3.0-only
import {
  DEFAULT_SENDING_DOMAIN_LIMITS,
  firstVerificationStep,
  provisioningAlertOccurrence,
  type ProvisioningAlertCondition,
  type ProvisioningJobRef,
} from "@customer-lite/core";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1ProvisioningStore } from "../src/index";
import {
  PROVISIONING_STORE_OUTCOMES,
  PROVISIONING_STORE_STATEMENTS,
} from "./provisioning-store.statements";
import { normalizeCalls, recordStatements, type SentCall } from "./statement-recorder";

// The SQL the D1 ProvisioningStore sends, against the baseline recorded from the store before it
// moved to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from
// formatting. D1 runs a statement sent alone, by `all`, `first`, `run`, or as a batch of one, as
// one implicit transaction, so calls compare as batches of several statements or single statements.

const sent = (calls: readonly SentCall[]) =>
  normalizeCalls(calls).map(({ call, statements }) => ({
    call: call === "batch" && statements.length > 1 ? "batch" : "single",
    statements,
  }));
const sql = (query: string) => env.CONTROL_DB.prepare(query);

const EU = "eu-west-1";
const LIMITS = DEFAULT_SENDING_DOMAIN_LIMITS;

const workspace = (id: string, region: string | null, tenant: string | null, closedAt = 0) =>
  sql(
    `INSERT INTO workspaces (id, name, created_at, provider_region, provider_tenant, closed_at)
     VALUES (?, 'W', 0, ?, ?, ?)`,
  ).bind(id, region, tenant, closedAt === 0 ? null : closedAt);
const runtime = (
  workspaceId: string,
  id: string,
  domain: string,
  status: string,
  extra: { removalReason?: string; dnsWarningSince?: number } = {},
) =>
  sql(
    `INSERT INTO sending_domains
       (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
        removal_reason, dns_warning_since, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'runtime', 'token', ?, ?, ?, 0, 0)`,
  ).bind(
    id,
    workspaceId,
    domain,
    status,
    `bounce.${domain}`,
    extra.removalReason ?? (status === "removing" ? "removed" : null),
    extra.dnsWarningSince ?? null,
  );
const operator = (workspaceId: string, id: string, domain: string) =>
  sql(
    `INSERT INTO sending_domains (id, workspace_id, domain, status, managed_by, created_at, updated_at)
     VALUES (?, ?, ?, 'verified', 'operator', 0, 0)`,
  ).bind(id, workspaceId, domain);
const job = (
  workspaceId: string,
  id: string,
  kind: string,
  domainId: string | null,
  nextAt: number,
  extra: { step?: string; version?: number; leaseOwner?: string; attempts?: number } = {},
) =>
  sql(
    `INSERT INTO provisioning_jobs
       (id, workspace_id, domain_id, kind, step, version, attempts, next_at, lease_owner, lease_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id,
    workspaceId,
    domainId,
    kind,
    extra.step ?? null,
    extra.version ?? null,
    extra.attempts ?? 0,
    nextAt,
    extra.leaseOwner ?? null,
    extra.leaseOwner === undefined ? null : 900_000,
  );

const alert = (condition: ProvisioningAlertCondition, workspaceId: string, at: number) =>
  provisioningAlertOccurrence({
    provider: "fake",
    condition,
    providerReason: null,
    workspaceId,
    domainId: null,
    at,
  });

const ref = (id: string, workspaceId: string, domainId: string | null, leaseOwner: string) =>
  ({ id, workspaceId, domainId, leaseOwner }) satisfies ProvisioningJobRef;

it("sends the SQL of its baseline, apart from formatting", async () => {
  await env.CONTROL_DB.batch([
    workspace("wsp_prec_a", EU, "tnt_a"),
    workspace("wsp_prec_b", EU, null),
    workspace("wsp_prec_c", null, null),
    workspace("wsp_prec_z", EU, "tnt_z", 500),
    workspace("wsp_prec_o", "ap-southeast-2", null),
    runtime("wsp_prec_a", "sdm_prec_a1", "one.prec.test", "pending_ownership"),
    runtime("wsp_prec_a", "sdm_prec_a2", "two.prec.test", "verified", { dnsWarningSince: 400 }),
    runtime("wsp_prec_a", "sdm_prec_a3", "three.prec.test", "provisioning"),
    runtime("wsp_prec_a", "sdm_prec_a4", "four.prec.test", "removing", {
      removalReason: "expired",
    }),
    runtime("wsp_prec_a", "sdm_prec_a5", "five.prec.test", "failed"),
    runtime("wsp_prec_a", "sdm_prec_a6", "six.prec.test", "pending_ownership"),
    runtime("wsp_prec_a", "sdm_prec_a7", "seven.prec.test", "provisioning"),
    operator("wsp_prec_a", "sdm_prec_aop", "op.prec.test"),
    runtime("wsp_prec_b", "sdm_prec_b1", "one.prec.test", "pending_ownership"),
    runtime("wsp_prec_b", "sdm_prec_b2", "lim.prec.test", "pending_ownership"),
    runtime("wsp_prec_b", "sdm_prec_b3", "wait.prec.test", "provisioning"),
    runtime("wsp_prec_b", "sdm_prec_b4", "gone.prec.test", "expired"),
    runtime("wsp_prec_z", "sdm_prec_z1", "z.prec.test", "verified"),
    job("wsp_prec_a", "pjb_prec_a1", "check_ownership", "sdm_prec_a1", 100),
    job("wsp_prec_a", "pjb_prec_a2", "check_integrity", "sdm_prec_a2", 200),
    job("wsp_prec_a", "pjb_prec_a3", "create_domain", "sdm_prec_a3", 300, { attempts: 1 }),
    job("wsp_prec_a", "pjb_prec_a4", "remove_domain", "sdm_prec_a4", 400),
    job("wsp_prec_a", "pjb_prec_a6", "check_ownership", "sdm_prec_a6", 9_000),
    job("wsp_prec_a", "pjb_prec_a7", "check_verification", "sdm_prec_a7", 9_000, {
      step: firstVerificationStep(false),
      leaseOwner: "lse_held",
    }),
    job("wsp_prec_a", "pjb_prec_arep", "replicate", null, 9_500, { version: 1 }),
    job("wsp_prec_b", "pjb_prec_b1", "check_ownership", "sdm_prec_b1", 600),
    job("wsp_prec_b", "pjb_prec_b2", "check_ownership", "sdm_prec_b2", 700),
    job("wsp_prec_b", "pjb_prec_btn", "tenant", null, 800),
    job("wsp_prec_z", "pjb_prec_z1", "check_integrity", "sdm_prec_z1", 50),
    job("wsp_prec_o", "pjb_prec_o1", "tenant", null, 10),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1ProvisioningStore(db);
  const claimAt = (now: number, leaseOwner: string) =>
    store.claimNextJob({ region: EU, now, leaseOwner, leaseUntil: now + 100_000 });

  const outcomes: unknown[] = [];
  const record = async (outcome: Promise<unknown>) => outcomes.push(await outcome);

  await record(store.nextJobAt(EU));
  await record(store.nextJobAt("us-east-1"));
  // Nothing due yet; then the Region's jobs in order: a closed workspace's check is not taken.
  await record(claimAt(0, "lse_none"));
  await record(claimAt(1_000, "lse_1"));
  await record(
    store.claimsElsewhere({
      workspaceId: "wsp_prec_b",
      domain: "one.prec.test",
      mailFromDomain: "bounce.one.prec.test",
      parents: ["prec.test"],
    }),
  );
  await record(
    store.claimsElsewhere({
      workspaceId: "wsp_prec_b",
      domain: "prec.test",
      mailFromDomain: "bounce.prec.test",
      parents: ["test"],
    }),
  );
  // The claim, with an alert; then a stale one, under a lease that is not the job's.
  await record(
    store.claimOwnership(ref("pjb_prec_a1", "wsp_prec_a", "sdm_prec_a1", "lse_1"), {
      domainId: "sdm_prec_a1",
      at: 1_000,
      mailFromDomain: "bounce.one.prec.test",
      parents: ["prec.test"],
      next: { kind: "create_domain", step: null, nextAt: 1_000 },
      tenantJobId: null,
      alerts: [alert("provisioning:check_ownership:overlap", "wsp_prec_a", 1_000)],
      limits: LIMITS,
    }),
  );
  await record(
    store.claimOwnership(ref("pjb_prec_a1", "wsp_prec_a", "sdm_prec_a1", "lse_other"), {
      domainId: "sdm_prec_a1",
      at: 1_001,
      mailFromDomain: "bounce.one.prec.test",
      parents: ["prec.test"],
      next: null,
      tenantJobId: null,
      alerts: [],
      limits: LIMITS,
    }),
  );
  // A holds the claim now.
  await record(
    store.claimsElsewhere({
      workspaceId: "wsp_prec_b",
      domain: "one.prec.test",
      mailFromDomain: "bounce.one.prec.test",
      parents: ["prec.test"],
    }),
  );
  // The Region's next jobs: A's integrity check, create, and removal, then B's two claims.
  await record(claimAt(1_000, "lse_2"));
  await record(claimAt(1_000, "lse_3"));
  await record(claimAt(1_000, "lse_4"));
  await record(claimAt(1_000, "lse_5"));
  await record(claimAt(1_000, "lse_6"));
  await record(
    store.claimOwnership(ref("pjb_prec_b1", "wsp_prec_b", "sdm_prec_b1", "lse_5"), {
      domainId: "sdm_prec_b1",
      at: 1_002,
      mailFromDomain: "bounce.one.prec.test",
      parents: ["prec.test"],
      next: null,
      tenantJobId: "pjb_prec_btn2",
      alerts: [],
      limits: LIMITS,
    }),
  );
  await record(
    store.claimOwnership(ref("pjb_prec_b2", "wsp_prec_b", "sdm_prec_b2", "lse_6"), {
      domainId: "sdm_prec_b2",
      at: 1_003,
      mailFromDomain: "bounce.lim.prec.test",
      parents: ["prec.test"],
      next: null,
      tenantJobId: "pjb_prec_btn2",
      alerts: [alert("provisioning:check_ownership:overlap", "wsp_prec_b", 1_003)],
      limits: { ...LIMITS, maxClaimHolding: 1 },
    }),
  );
  // B's claim, now within its limits, with no tenant yet: B's tenant job is kept.
  await record(
    store.claimOwnership(ref("pjb_prec_b2", "wsp_prec_b", "sdm_prec_b2", "lse_6"), {
      domainId: "sdm_prec_b2",
      at: 1_004,
      mailFromDomain: "bounce.lim.prec.test",
      parents: ["prec.test"],
      next: null,
      tenantJobId: "pjb_prec_btn2",
      alerts: [alert("provisioning:check_ownership:overlap", "wsp_prec_b", 1_004)],
      limits: LIMITS,
    }),
  );
  // A's integrity check: the domain loses verification, versioned, with every field written.
  await record(
    store.commitStep(ref("pjb_prec_a2", "wsp_prec_a", "sdm_prec_a2", "lse_2"), {
      at: 1_010,
      expectedStatus: "verified",
      domain: {
        status: "removing",
        removalReason: "revoked",
        failureReason: "gone",
        waitingReason: null,
        expiresAt: null,
        verifiedAt: null,
        lastCheckedAt: 1_010,
        dkimMissingChecks: 2,
        recordStates: [{ purpose: "dkim", name: "a._domainkey.two.prec.test", state: "missing" }],
        dnsWarningSince: null,
        identityDeleted: true,
      },
      facts: {
        identityCreatedAt: 1_009,
        lastUnknownCreateAt: 1_008,
        dkim: { tokens: ["t1", "t2"], signingHostedZone: "zone" },
      },
      next: { kind: "remove_domain", step: null, nextAt: 1_020, waitForReplicasUntil: 5_000 },
      versioned: { replicateJobId: "pjb_prec_arep2" },
      alerts: [alert("provisioning:check_integrity:revoked", "wsp_prec_a", 1_010)],
    }),
  );
  // Stale: the job's lease is another's; its facts are written all the same.
  await record(
    store.commitStep(ref("pjb_prec_a2", "wsp_prec_a", "sdm_prec_a2", "lse_old"), {
      at: 1_011,
      facts: { identityCreatedAt: 1_011 },
      next: null,
      alerts: [],
    }),
  );
  // A's create, retried with everything a retry writes, then retried again by a stale lease.
  await record(
    store.retryJob(ref("pjb_prec_a3", "wsp_prec_a", "sdm_prec_a3", "lse_3"), {
      nextAt: 2_000,
      attempts: 2,
      unsettledAttempts: 1,
      firstAttemptedAt: 900,
      providerReason: "throttled",
      step: "s2",
      alertedAt: 1_012,
      facts: { lastUnknownCreateAt: 1_012 },
      alerts: [alert("provisioning:create_domain:failed", "wsp_prec_a", 1_012)],
    }),
  );
  await record(
    store.retryJob(ref("pjb_prec_a3", "wsp_prec_a", "sdm_prec_a3", "lse_3"), {
      nextAt: 2_000,
      attempts: 3,
      firstAttemptedAt: 900,
      providerReason: null,
    }),
  );
  // A's removal of an expired domain, which a user's removal would have changed: stale, then done.
  await record(
    store.commitStep(ref("pjb_prec_a4", "wsp_prec_a", "sdm_prec_a4", "lse_4"), {
      at: 1_013,
      expectedStatus: "removing",
      expectedRemovalReason: "removed",
      domain: { deleteRow: true },
      next: null,
      alerts: [],
    }),
  );
  await record(
    store.commitStep(ref("pjb_prec_a4", "wsp_prec_a", "sdm_prec_a4", "lse_4"), {
      at: 1_014,
      expectedStatus: "removing",
      expectedRemovalReason: "expired",
      domain: { deleteRow: true },
      next: null,
      alerts: [],
    }),
  );
  // B's tenant job: the tenant, versioned, and the waiting domains started; a tenant fails elsewhere.
  await record(claimAt(1_000, "lse_7"));
  await record(
    store.commitStep(ref("pjb_prec_btn", "wsp_prec_b", null, "lse_7"), {
      at: 1_015,
      providerTenant: "tnt_b",
      versioned: { replicateJobId: "pjb_prec_brep" },
      startWaitingDomains: { at: 1_015 },
      next: null,
      alerts: [],
    }),
  );
  await record(
    store.commitStep(ref("pjb_prec_btn", "wsp_prec_b", null, "lse_7"), {
      at: 1_016,
      failWaitingDomains: { failureReason: "tenant_failed" },
      next: null,
      alerts: [],
    }),
  );
  // A's replicate job: stale under a lease it does not hold, again for a newer version, then done.
  await record(
    store.finishReplication(ref("pjb_prec_arep", "wsp_prec_a", null, "lse_none"), {
      version: 1,
      rerunAt: 3_000,
    }),
  );
  const leaseReplication = () =>
    sql("UPDATE provisioning_jobs SET lease_owner = 'lse_r' WHERE id = 'pjb_prec_arep'").run();
  await leaseReplication();
  await record(
    store.finishReplication(ref("pjb_prec_arep", "wsp_prec_a", null, "lse_r"), {
      version: 0,
      rerunAt: 3_000,
    }),
  );
  await leaseReplication();
  await record(
    store.finishReplication(ref("pjb_prec_arep", "wsp_prec_a", null, "lse_r"), {
      version: 1,
      rerunAt: 3_000,
    }),
  );
  // Removals: none, an operator row, one already removing, one holding no claim, a verified one,
  // and one whose create may be in flight.
  const removal = (n: number) => ({
    jobId: `pjb_prec_rm${n}`,
    replicateJobId: `pjb_prec_rmrep${n}`,
    at: 4_000 + n,
    replicaWaitUntil: 8_000 + n,
  });
  await record(store.startRemoval("wsp_prec_a", "sdm_prec_none", removal(1)));
  await record(store.startRemoval("wsp_prec_a", "sdm_prec_aop", removal(2)));
  await record(store.startRemoval("wsp_prec_a", "sdm_prec_a2", removal(3)));
  await record(store.startRemoval("wsp_prec_a", "sdm_prec_a5", removal(4)));
  await record(store.startRemoval("wsp_prec_z", "sdm_prec_z1", removal(5)));
  await record(store.startRemoval("wsp_prec_a", "sdm_prec_a3", removal(6)));
  await record(store.runtimeDomainOf("wsp_prec_a", "one.prec.test"));
  await record(store.runtimeDomainOf("wsp_prec_a", "op.prec.test"));
  await record(store.sendingDomainsOf("wsp_prec_a"));
  await record(store.sendingDomainOf("wsp_prec_a", { id: "sdm_prec_a1" }));
  await record(store.sendingDomainOf("wsp_prec_a", { domain: "op.prec.test" }));
  await record(store.sendingDomainOf("wsp_prec_b", { id: "sdm_prec_a1" }));
  // Adds: no workspace, a domain being removed, one already there, a MAIL FROM conflict, a limit,
  // a new one with the default Region, and an expired one started again.
  const add = (n: number, domain: string, limits = LIMITS) => ({
    domain,
    mailFromDomain: `bounce.${domain}`,
    id: `sdm_prec_add${n}`,
    ownershipToken: `tok_${n}`,
    jobId: `pjb_prec_add${n}`,
    replicateJobId: `pjb_prec_addrep${n}`,
    at: 5_000 + n,
    expiresAt: 9_000 + n,
    day: 0,
    limits,
    defaultRegion: EU,
  });
  await record(store.addSendingDomain("wsp_prec_none", add(1, "new.prec.test")));
  await record(store.addSendingDomain("wsp_prec_a", add(2, "two.prec.test")));
  await record(store.addSendingDomain("wsp_prec_a", add(3, "one.prec.test")));
  await record(store.addSendingDomain("wsp_prec_a", add(4, "bounce.six.prec.test")));
  await record(
    store.addSendingDomain("wsp_prec_c", add(5, "new.prec.test", { ...LIMITS, maxAddsPerDay: 0 })),
  );
  await record(store.addSendingDomain("wsp_prec_c", add(6, "new.prec.test")));
  await record(store.addSendingDomain("wsp_prec_b", add(7, "gone.prec.test")));
  await record(store.sendingDomainCounts("wsp_prec_c", 0));
  await record(store.sendingDomainCounts("wsp_prec_none", 0));
  await record(store.countRefusedAdd("wsp_prec_c", 1).then(() => "counted"));
  await record(store.sendingDomainCounts("wsp_prec_c", 1));
  // The DNS checks: a free one brought forward, a leased one, and a domain with none.
  await record(store.dnsCheckOf("wsp_prec_a", "sdm_prec_a6"));
  await record(store.dnsCheckOf("wsp_prec_a", "sdm_prec_a7"));
  await record(store.dnsCheckOf("wsp_prec_a", "sdm_prec_aop"));
  await record(store.bringCheckForward("wsp_prec_a", "sdm_prec_a6", 6_000));
  await record(store.bringCheckForward("wsp_prec_a", "sdm_prec_a6", 6_000));
  await record(store.bringCheckForward("wsp_prec_a", "sdm_prec_a7", 6_000));
  // The outbox: an alert of a workspace without a Region, a repeat in its window, and none.
  const screening = (workspaceId: string, at: number) =>
    alert("provisioning:screening:failed", workspaceId, at);
  await sql("INSERT INTO workspaces (id, name, created_at) VALUES ('wsp_prec_d', 'D', 0)").run();
  await record(
    store.recordAlert(screening("wsp_prec_d", 7_000), {
      defaultRegion: EU,
      replicateJobId: "pjb_prec_drep",
    }),
  );
  await record(
    store.recordAlert(screening("wsp_prec_d", 7_001), {
      defaultRegion: EU,
      replicateJobId: "pjb_prec_drep2",
    }),
  );
  await sql("INSERT INTO workspaces (id, name, created_at) VALUES ('wsp_prec_e', 'E', 0)").run();
  await record(
    store.recordAlert(screening("wsp_prec_e", 7_002), {
      defaultRegion: null,
      replicateJobId: "pjb_prec_erep",
    }),
  );
  await sql(
    `INSERT INTO provisioning_alerts (workspace_id, condition, occurred_at, provider)
     VALUES ('wsp_prec_a', 'provisioning:unknown', 7_003, 'fake')`,
  ).run();
  await record(store.unraisedAlerts(EU, 10_000, 3));
  await record(store.unraisedAlerts(EU, 10_000, 100));
  await record(store.markAlertsRaised([1, 2], 10_001).then(() => "raised"));
  await record(store.markAlertsRaised([], 10_002).then(() => "raised"));
  await record(store.unraisedAlerts(EU, 10_000, 100));
  // The DNS warning mail: claimed once, released only by its own claim.
  await sql(
    "UPDATE sending_domains SET status = 'verified', dns_warning_since = 400 WHERE id = 'sdm_prec_a1'",
  ).run();
  await record(store.claimDnsWarningMail("wsp_prec_a", "sdm_prec_a1", 11_000));
  await record(store.claimDnsWarningMail("wsp_prec_a", "sdm_prec_a1", 11_001));
  await record(store.releaseDnsWarningMail("wsp_prec_a", "sdm_prec_a1", 11_001).then(() => "kept"));
  await record(store.claimDnsWarningMail("wsp_prec_a", "sdm_prec_a1", 11_002));
  await record(
    store.releaseDnsWarningMail("wsp_prec_a", "sdm_prec_a1", 11_000).then(() => "released"),
  );
  await record(store.claimDnsWarningMail("wsp_prec_a", "sdm_prec_a1", 11_003));

  // As JSON, so a write that answers nothing reads as null.
  const answered = JSON.parse(JSON.stringify(outcomes)) as unknown[];
  expect(answered).toEqual(PROVISIONING_STORE_OUTCOMES);
  expect(sent(calls)).toEqual(sent(PROVISIONING_STORE_STATEMENTS));
});
