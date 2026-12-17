// SPDX-License-Identifier: AGPL-3.0-only
import {
  ALERT_WINDOW_MS,
  DEFAULT_SENDING_DOMAIN_LIMITS,
  alertWindowStart,
  provisioningAlertOccurrence,
  type ClaimedProvisioningJob,
  type ProvisionedDomain,
  type ProvisioningJobKind,
  type ProvisioningStore,
  type RecordedDnsState,
  type SendingDomainAdd,
  type SendingDomainManager,
  type SendingDomainRemovalReason,
  type SendingDomainStatus,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The ProvisioningStore contract (ADR 0009, ADR 0039). Every control-plane adapter runs this
// suite: the runner of a Region claims only its own workspaces' due jobs (a closed workspace's only
// removals and replications); a step's outcome is written only while its job is current, its
// facts always; the claim check answers yes or no across workspaces and the claim is one per
// domain; a removal replaces whatever job the domain has; and the alert outbox is drained by Region.

/** A job row as the harness reads it back. */
export interface StoredJob {
  id: string;
  kind: ProvisioningJobKind;
  domainId: string | null;
  step: string | null;
  version: number | null;
  nextAt: number;
  attempts: number;
  firstAttemptedAt: number | null;
  leaseOwner: string | null;
  providerReason: string | null;
  waitUntil: number | null;
}

export interface SeededDomain {
  domain: string;
  status: SendingDomainStatus;
  managedBy?: SendingDomainManager;
  removalReason?: SendingDomainRemovalReason;
  identityCreatedAt?: number;
  expiresAt?: number;
  /** As a check recorded it: when, and what it saw. */
  lastCheckedAt?: number;
  recordStates?: readonly RecordedDnsState[];
}

export interface ProvisioningStoreHarness {
  store: ProvisioningStore;
  /** A new workspace with this Region (null: none recorded), and maybe a tenant, closed. */
  seedWorkspace(options: {
    region: string | null;
    providerTenant?: string;
    closed?: boolean;
  }): Promise<string>;
  /** A sending-domain row as the actions or the operator endpoints write it; returns its ID. */
  seedDomain(workspaceId: string, domain: SeededDomain): Promise<string>;
  seedJob(
    workspaceId: string,
    job: {
      kind: ProvisioningJobKind;
      domainId?: string;
      nextAt: number;
      step?: string;
      version?: number;
      attempts?: number;
      leaseOwner?: string;
      leaseExpiresAt?: number;
    },
  ): Promise<string>;
  jobsOf(workspaceId: string): Promise<StoredJob[]>;
  workspaceOf(workspaceId: string): Promise<{
    senderVersion: number;
    replicatedSenderVersion: number;
    providerTenant: string | null;
  }>;
  /** The outbox rows of the workspace, oldest first. */
  alertsOf(
    workspaceId: string,
  ): Promise<{ id: number; condition: string; raisedAt: number | null }[]>;
  /** Writes an outbox row as an older writer could have, with any condition. */
  seedAlert(workspaceId: string, condition: string, occurredAt: number): Promise<number>;
}

const REGION = "eu-west-1";
const OTHER_REGION = "ap-southeast-2";
const T = 1_000_000;
let names = 0;
/** A domain name no other test uses: the claim is installation-wide. */
const fresh = (label = "d") =>
  `${label}${(names += 1)}x${Math.random().toString(36).slice(2, 8)}.test`;

async function claim(store: ProvisioningStore, now = T, leaseOwner = `lse_${Math.random()}`) {
  return store.claimNextJob({ region: REGION, now, leaseOwner, leaseUntil: now + 120_000 });
}

function domainRow(h: ProvisioningStoreHarness, workspaceId: string, domain: string) {
  return h.store.runtimeDomainOf(workspaceId, domain);
}

export interface ProvisioningStoreSuiteOptions {
  /**
   * For a target whose write can fail under concurrent writes, with nothing written: whether
   * `error` is that failure. Postgres runs each write at `SERIALIZABLE` and tries it at most three
   * times (ADR 0079, decision 15), so more concurrent writes than that on one row set can exhaust
   * the tries. Absent by default: D1's single writer never fails one, so any error fails the suite.
   */
  isExhaustedRetry?: (error: unknown) => boolean;
}

export function describeProvisioningStore(
  name: string,
  harness: () => ProvisioningStoreHarness,
  { isExhaustedRetry }: ProvisioningStoreSuiteOptions = {},
): void {
  describe(`ProvisioningStore contract: ${name}`, () => {
    describe("claimNextJob", () => {
      it("leases the Region's due job first, with its workspace and its domain", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: REGION, providerTenant: "t-1" });
        const domain = fresh();
        const domainId = await h.seedDomain(ws, {
          domain,
          status: "pending_ownership",
          expiresAt: T + 5,
        });
        const jobId = await h.seedJob(ws, { kind: "check_ownership", domainId, nextAt: T - 10 });
        const claimed = (await claim(h.store, T, "lse_a"))!;
        expect(claimed).toMatchObject<object>({
          id: jobId,
          workspaceId: ws,
          domainId,
          kind: "check_ownership",
          leaseOwner: "lse_a",
          leaseExpired: false,
          workspace: { id: ws, providerTenant: "t-1", providerRegion: REGION, closed: false },
          domain: { id: domainId, domain, status: "pending_ownership", expiresAt: T + 5 },
        });
        // Leased: not claimed again until the lease runs out.
        expect(await claim(h.store, T + 1)).toBeNull();
        const again = (await claim(h.store, T + 130_000, "lse_b"))!;
        expect(again).toMatchObject({ id: jobId, leaseOwner: "lse_b", leaseExpired: true });
      });

      it("never takes a job of another Region's workspace, one not due, or one of a workspace without a Region", async () => {
        const h = harness();
        const elsewhere = await h.seedWorkspace({ region: OTHER_REGION });
        const none = await h.seedWorkspace({ region: null });
        const here = await h.seedWorkspace({ region: REGION });
        await h.seedJob(elsewhere, { kind: "tenant", nextAt: T - 100 });
        await h.seedJob(none, { kind: "tenant", nextAt: T - 100 });
        await h.seedJob(here, { kind: "tenant", nextAt: T + 1_000_000_000 });
        const claimed = await claim(h.store, T);
        expect(claimed === null || claimed.workspaceId === here).toBe(true);
        if (claimed !== null) expect(claimed.kind).not.toBe("tenant");
      });

      it("takes only remove_domain and replicate jobs of a closed workspace", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: REGION, closed: true });
        const pending = await h.seedDomain(ws, { domain: fresh(), status: "pending_ownership" });
        const removing = await h.seedDomain(ws, {
          domain: fresh(),
          status: "removing",
          removalReason: "removed",
        });
        await h.seedJob(ws, { kind: "check_ownership", domainId: pending, nextAt: 0 });
        const removal = await h.seedJob(ws, {
          kind: "remove_domain",
          domainId: removing,
          nextAt: 1,
        });
        const replication = await h.seedJob(ws, { kind: "replicate", nextAt: 2, version: 1 });
        const taken: string[] = [];
        for (let i = 0; i < 3; i += 1) {
          const job = await claim(h.store, T);
          if (job === null || job.workspaceId !== ws) break;
          taken.push(job.id);
        }
        expect(taken).toEqual([removal, replication]);
      });
    });

    it("nextJobAt answers the earliest due time, a leased job at its lease's end", async () => {
      const h = harness();
      const region = `xx-test-${Math.random().toString(36).slice(2, 6)}-1`;
      const ws = await h.seedWorkspace({ region });
      expect(await h.store.nextJobAt(region)).toBeNull();
      await h.seedJob(ws, {
        kind: "tenant",
        nextAt: 500,
        leaseOwner: "lse_x",
        leaseExpiresAt: 900,
      });
      await h.seedJob(ws, { kind: "replicate", nextAt: 700, version: 1 });
      expect(await h.store.nextJobAt(region)).toBe(700);
    });

    describe("commitStep", () => {
      async function claimedDomainJob(
        h: ProvisioningStoreHarness,
        status: SendingDomainStatus,
        kind: ProvisioningJobKind = "create_domain",
      ) {
        const ws = await h.seedWorkspace({ region: REGION, providerTenant: "t-1" });
        const domain = fresh();
        const domainId = await h.seedDomain(ws, { domain, status });
        await h.seedJob(ws, { kind, domainId, nextAt: 0 });
        let job = await claim(h.store, T);
        while (job !== null && job.workspaceId !== ws) job = await claim(h.store, T);
        return { ws, domain, domainId, job: job! };
      }

      it("writes the domain's change and the next job in place of its own, attempts reset", async () => {
        const h = harness();
        const { ws, domain, job } = await claimedDomainJob(h, "provisioning");
        const result = await h.store.commitStep(job, {
          at: T,
          expectedStatus: "provisioning",
          domain: { lastCheckedAt: T },
          facts: {
            identityCreatedAt: T,
            dkim: { tokens: ["a", "b"], signingHostedZone: "z.test" },
          },
          next: { kind: "set_mail_from", step: null, nextAt: T + 1 },
          alerts: [],
        });
        expect(result).toEqual({ outcome: "committed", alertIds: [] });
        expect(await h.jobsOf(ws)).toEqual([
          expect.objectContaining({
            id: job.id,
            kind: "set_mail_from",
            step: null,
            nextAt: T + 1,
            attempts: 0,
            leaseOwner: null,
          }),
        ]);
        expect(await domainRow(h, ws, domain)).toMatchObject({
          lastCheckedAt: T,
          identityCreatedAt: T,
          dkim: { tokens: ["a", "b"], signingHostedZone: "z.test" },
        } satisfies Partial<ProvisionedDomain>);
      });

      it("writes only the facts once a removal replaced the job while its call was in flight", async () => {
        const h = harness();
        const { ws, domain, domainId, job } = await claimedDomainJob(h, "provisioning");
        expect(
          await h.store.startRemoval(ws, domainId, {
            jobId: `pjb_${Math.random().toString(36).slice(2)}`,
            replicateJobId: "pjb_unused",
            at: T,
            replicaWaitUntil: T,
          }),
        ).toBe("removing");
        const occurrence = provisioningAlertOccurrence({
          provider: "fake",
          condition: "provisioning:create_domain:failed",
          providerReason: null,
          workspaceId: ws,
          domainId,
          at: T,
        });
        const result = await h.store.commitStep(job, {
          at: T,
          expectedStatus: "provisioning",
          domain: { status: "pending_dns" },
          facts: { identityCreatedAt: T + 5 },
          next: { kind: "set_mail_from", step: null, nextAt: T },
          alerts: [occurrence],
        });
        expect(result).toEqual({ outcome: "stale", alertIds: [] });
        // The removal stands; a late create's success is kept, so its identity is deleted.
        expect(await domainRow(h, ws, domain)).toMatchObject({
          status: "removing",
          identityCreatedAt: T + 5,
          // The removal took a create that was leased, so possibly in flight, as an unknown one.
          lastUnknownCreateAt: T,
        });
        expect((await h.jobsOf(ws)).map((j) => j.kind)).toEqual(["remove_domain"]);
        expect(await h.alertsOf(ws)).toEqual([]);
      });

      it("writes nothing, not even facts, through a job reference naming another workspace", async () => {
        const h = harness();
        const { ws, domain, job } = await claimedDomainJob(h, "provisioning");
        const other = await h.seedWorkspace({ region: REGION });
        const forged = { ...job, workspaceId: other };
        const commit = await h.store.commitStep(forged, {
          at: T,
          expectedStatus: "provisioning",
          domain: { status: "pending_dns" },
          facts: { identityCreatedAt: T, lastUnknownCreateAt: T },
          next: null,
          alerts: [],
        });
        expect(commit.outcome).toBe("stale");
        const retry = await h.store.retryJob(forged, {
          nextAt: 0,
          attempts: 5,
          firstAttemptedAt: 0,
          providerReason: null,
          facts: { identityCreatedAt: T },
        });
        expect(retry.outcome).toBe("stale");
        expect(await domainRow(h, ws, domain)).toMatchObject({
          status: "provisioning",
          identityCreatedAt: null,
          lastUnknownCreateAt: null,
        });
        expect((await h.jobsOf(ws))[0]).toMatchObject({ attempts: 0, leaseOwner: job.leaseOwner });
      });

      it("takes no claim through a job reference naming another workspace", async () => {
        const h = harness();
        const { ws, domain, domainId, job } = await claimedDomainJob(
          h,
          "pending_ownership",
          "check_ownership",
        );
        const other = await h.seedWorkspace({ region: REGION });
        const claimed = await h.store.claimOwnership(
          { ...job, workspaceId: other },
          {
            domainId,
            at: T,
            mailFromDomain: `bounce.${domain}`,
            parents: [],
            next: null,
            tenantJobId: null,
            alerts: [],
            limits: DEFAULT_SENDING_DOMAIN_LIMITS,
          },
        );
        expect(claimed.outcome).toBe("stale");
        expect(await domainRow(h, ws, domain)).toMatchObject({ status: "pending_ownership" });
        expect(await h.jobsOf(other)).toEqual([]);
      });

      it("writes nothing when the domain's status is not the one the step read", async () => {
        const h = harness();
        const { ws, domain, job } = await claimedDomainJob(h, "pending_dns", "check_verification");
        const result = await h.store.commitStep(job, {
          at: T,
          expectedStatus: "verified",
          domain: { status: "removing", removalReason: "revoked" },
          next: null,
          versioned: { replicateJobId: "pjb_never" },
          alerts: [],
        });
        expect(result.outcome).toBe("stale");
        expect((await domainRow(h, ws, domain))?.status).toBe("pending_dns");
        expect((await h.workspaceOf(ws)).senderVersion).toBe(0);
      });

      it("writes nothing when the removal's reason changed after the step read it: a user's removal of a domain being revoked deletes it", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: REGION, providerTenant: "t-1" });
        const domain = fresh();
        const domainId = await h.seedDomain(ws, {
          domain,
          status: "removing",
          removalReason: "revoked",
        });
        await h.seedJob(ws, { kind: "remove_domain", domainId, nextAt: 0 });
        let job = await claim(h.store, T);
        while (job !== null && job.workspaceId !== ws) job = await claim(h.store, T);
        expect(
          await h.store.startRemoval(ws, domainId, {
            jobId: "pjb_unused",
            replicateJobId: "pjb_unused_r",
            at: T,
            replicaWaitUntil: T + 3_600_000,
          }),
        ).toBe("removing");
        const result = await h.store.commitStep(job!, {
          at: T,
          expectedStatus: "removing",
          expectedRemovalReason: "revoked",
          domain: { status: "failed", failureReason: "revoked", removalReason: null },
          next: null,
          alerts: [],
        });
        expect(result.outcome).toBe("stale");
        expect(await domainRow(h, ws, domain)).toMatchObject({
          status: "removing",
          removalReason: "removed",
        });
      });

      it("a versioned commit increments the version and keeps one replicate job, for the newest version", async () => {
        const h = harness();
        const { ws, domainId, job } = await claimedDomainJob(
          h,
          "pending_dns",
          "check_verification",
        );
        await h.seedJob(ws, { kind: "replicate", nextAt: T + 50, version: 0 });
        const result = await h.store.commitStep(job, {
          at: T,
          expectedStatus: "pending_dns",
          domain: { status: "verified", verifiedAt: T },
          next: { kind: "check_integrity", step: null, nextAt: T + 86_400_000 },
          versioned: { replicateJobId: "pjb_new" },
          alerts: [],
        });
        expect(result.outcome).toBe("committed");
        expect((await h.workspaceOf(ws)).senderVersion).toBe(1);
        const jobs = await h.jobsOf(ws);
        expect(jobs.filter((j) => j.kind === "replicate")).toEqual([
          expect.objectContaining({ version: 1, nextAt: T }),
        ]);
        expect(jobs.find((j) => j.domainId === domainId)?.kind).toBe("check_integrity");
      });

      it("records the tenant with a versioned write and starts the domains waiting for it", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: REGION });
        const waiting = await h.seedDomain(ws, { domain: fresh(), status: "provisioning" });
        const busy = await h.seedDomain(ws, { domain: fresh(), status: "provisioning" });
        await h.seedJob(ws, { kind: "set_mail_from", domainId: busy, nextAt: T + 99 });
        await h.seedJob(ws, { kind: "tenant", nextAt: 0 });
        let job = await claim(h.store, T);
        while (job !== null && job.workspaceId !== ws) job = await claim(h.store, T);
        expect(job?.kind).toBe("tenant");
        await h.store.commitStep(job!, {
          at: T,
          next: null,
          providerTenant: "t-new",
          versioned: { replicateJobId: "pjb_rep" },
          startWaitingDomains: { at: T },
          alerts: [],
        });
        expect(await h.workspaceOf(ws)).toMatchObject({
          providerTenant: "t-new",
          senderVersion: 1,
        });
        const jobs = await h.jobsOf(ws);
        expect(jobs.find((j) => j.domainId === waiting)).toMatchObject({
          kind: "create_domain",
          nextAt: T,
        });
        expect(jobs.find((j) => j.domainId === busy)).toMatchObject({ kind: "set_mail_from" });
        expect(jobs.some((j) => j.kind === "tenant")).toBe(false);
      });

      it("fails the domains waiting for a failed tenant job, and returns the IDs of the alerts it wrote", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: REGION });
        const domain = fresh();
        await h.seedDomain(ws, { domain, status: "provisioning" });
        await h.seedJob(ws, { kind: "tenant", nextAt: 0 });
        let job = await claim(h.store, T);
        while (job !== null && job.workspaceId !== ws) job = await claim(h.store, T);
        const result = await h.store.commitStep(job!, {
          at: T,
          next: null,
          failWaitingDomains: { failureReason: "tenant_in_use" },
          alerts: [
            provisioningAlertOccurrence({
              provider: "fake",
              condition: "provisioning:tenant:failed",
              providerReason: "tenant_in_use",
              workspaceId: ws,
              domainId: null,
              at: T,
            }),
          ],
        });
        expect(await domainRow(h, ws, domain)).toMatchObject({
          status: "failed",
          failureReason: "tenant_in_use",
        });
        const alerts = await h.alertsOf(ws);
        expect(alerts).toEqual([
          { id: result.alertIds[0], condition: "provisioning:tenant:failed", raisedAt: null },
        ]);
      });

      it("deletes the row of a removal that ends, after its job", async () => {
        const h = harness();
        const { ws, domain, job } = await claimedDomainJob(h, "removing", "remove_domain");
        await h.store.commitStep(job, {
          at: T,
          expectedStatus: "removing",
          domain: { deleteRow: true },
          next: null,
          alerts: [],
        });
        expect(await domainRow(h, ws, domain)).toBeNull();
        expect(await h.jobsOf(ws)).toEqual([]);
      });
    });

    it("retryJob releases the job for later only while it is current, and keeps the facts in any case", async () => {
      const h = harness();
      const ws = await h.seedWorkspace({ region: REGION, providerTenant: "t" });
      const domain = fresh();
      const domainId = await h.seedDomain(ws, { domain, status: "provisioning" });
      await h.seedJob(ws, { kind: "create_domain", domainId, nextAt: 0 });
      let job = await claim(h.store, T);
      while (job !== null && job.workspaceId !== ws) job = await claim(h.store, T);
      const retried = await h.store.retryJob(job!, {
        nextAt: T + 30_000,
        attempts: 1,
        firstAttemptedAt: T,
        providerReason: "fake_timeout",
        facts: { lastUnknownCreateAt: T },
      });
      expect(retried.outcome).toBe("committed");
      expect(await h.jobsOf(ws)).toEqual([
        expect.objectContaining({
          nextAt: T + 30_000,
          attempts: 1,
          firstAttemptedAt: T,
          providerReason: "fake_timeout",
          leaseOwner: null,
        }),
      ]);
      // The same lease again is not current any more.
      const late = await h.store.retryJob(job!, {
        nextAt: 0,
        attempts: 9,
        firstAttemptedAt: 0,
        providerReason: null,
        facts: { lastUnknownCreateAt: T + 1 },
      });
      expect(late.outcome).toBe("stale");
      expect((await h.jobsOf(ws))[0]?.attempts).toBe(1);
      expect((await domainRow(h, ws, domain))?.lastUnknownCreateAt).toBe(T + 1);
    });

    describe("the claim check", () => {
      it("answers held for a claim, an operator row, a verified parent, or the MAIL FROM name in another workspace", async () => {
        const h = harness();
        const mine = await h.seedWorkspace({ region: REGION });
        const other = await h.seedWorkspace({ region: REGION });
        const base = fresh("p");
        const check = (domain: string, mailFromDomain = `bounce.${domain}`) =>
          h.store.claimsElsewhere({
            workspaceId: mine,
            domain,
            mailFromDomain,
            parents: domain
              .split(".")
              .slice(1)
              .map((_, i, all) => all.slice(i).join(".")),
          });
        expect(await check(base)).toEqual({ held: false, overlap: false });
        await h.seedDomain(other, { domain: base, status: "pending_dns" });
        expect((await check(base)).held).toBe(true);
        // A claim in the asking workspace itself is not elsewhere.
        const own = fresh("own");
        await h.seedDomain(mine, { domain: own, status: "verified" });
        expect((await check(own)).held).toBe(false);
        const operator = fresh("op");
        await h.seedDomain(other, {
          domain: operator,
          status: "pending_dns",
          managedBy: "operator",
        });
        expect((await check(operator)).held).toBe(true);
        // A row that holds no claim holds nothing.
        const failed = fresh("f");
        await h.seedDomain(other, { domain: failed, status: "failed" });
        expect((await check(failed)).held).toBe(false);
        // A verified parent blocks a subdomain; an unverified one only overlaps.
        const parent = fresh("parent");
        await h.seedDomain(other, { domain: parent, status: "verified" });
        expect(await check(`news.${parent}`)).toEqual({ held: true, overlap: false });
        const pendingParent = fresh("pp");
        await h.seedDomain(other, { domain: pendingParent, status: "pending_dns" });
        expect(await check(`news.${pendingParent}`)).toEqual({ held: false, overlap: true });
        // A subdomain elsewhere never blocks its parent, it overlaps; whole labels only.
        const root = fresh("root");
        await h.seedDomain(other, { domain: `news.${root}`, status: "verified" });
        expect(await check(root)).toEqual({ held: false, overlap: true });
        await h.seedDomain(other, { domain: `bad${root}`, status: "verified" });
        expect(await check(root)).toEqual({ held: false, overlap: true });
        const lone = fresh("lone");
        await h.seedDomain(other, { domain: `bad${lone}`, status: "verified" });
        expect(await check(lone)).toEqual({ held: false, overlap: false });
        // A domain that is another workspace's sending domain cannot be this one's MAIL FROM name.
        const sender = fresh("s");
        await h.seedDomain(other, { domain: `bounce.${sender}`, status: "provisioning" });
        expect((await check(sender)).held).toBe(true);
      });

      it("claimOwnership takes the claim once; a domain held elsewhere is refused and the job stays the step's", async () => {
        const h = harness();
        const a = await h.seedWorkspace({ region: REGION, providerTenant: "t-a" });
        const b = await h.seedWorkspace({ region: REGION });
        const domain = fresh("c");
        const ownershipCheck = {
          status: "pending_ownership" as const,
          lastCheckedAt: T - 1,
          recordStates: [
            {
              purpose: "ownership" as const,
              name: `_customer-lite.${domain}`,
              state: "present" as const,
            },
          ],
        };
        const inA = await h.seedDomain(a, { domain, ...ownershipCheck });
        const inB = await h.seedDomain(b, { domain, ...ownershipCheck });
        await h.seedJob(a, { kind: "check_ownership", domainId: inA, nextAt: 0 });
        await h.seedJob(b, { kind: "check_ownership", domainId: inB, nextAt: 0 });
        const jobs: ClaimedProvisioningJob[] = [];
        for (let i = 0; i < 50 && jobs.length < 2; i += 1) {
          const job = await claim(h.store, T);
          if (job === null) break;
          if (job.workspaceId === a || job.workspaceId === b) jobs.push(job);
        }
        const jobA = jobs.find((j) => j.workspaceId === a)!;
        const jobB = jobs.find((j) => j.workspaceId === b)!;
        const claimA = await h.store.claimOwnership(jobA, {
          domainId: inA,
          at: T,
          mailFromDomain: `bounce.${domain}`,
          parents: [],
          next: { kind: "create_domain", step: null, nextAt: T },
          tenantJobId: null,
          alerts: [],
          limits: DEFAULT_SENDING_DOMAIN_LIMITS,
        });
        expect(claimA.outcome).toBe("claimed");
        // The records shown change to the identity's, which no check has looked at yet.
        expect(await domainRow(h, a, domain)).toMatchObject({
          status: "provisioning",
          claimedAt: T,
          lastCheckedAt: null,
          recordStates: [],
        });
        expect((await h.jobsOf(a))[0]).toMatchObject({ kind: "create_domain", leaseOwner: null });
        const claimB = await h.store.claimOwnership(jobB, {
          domainId: inB,
          at: T,
          mailFromDomain: `bounce.${domain}`,
          parents: [],
          next: null,
          tenantJobId: "pjb_tenant_b",
          alerts: [],
          limits: DEFAULT_SENDING_DOMAIN_LIMITS,
        });
        expect(claimB.outcome).toBe("held_elsewhere");
        expect(await domainRow(h, b, domain)).toMatchObject({
          status: "pending_ownership",
          lastCheckedAt: T - 1,
        });
        // Still the step's, so it records the refusal itself; no tenant job was written.
        const committed = await h.store.commitStep(jobB, {
          at: T,
          expectedStatus: "pending_ownership",
          domain: { status: "failed", failureReason: "domain_in_use" },
          next: null,
          alerts: [],
        });
        expect(committed.outcome).toBe("committed");
        expect(await h.jobsOf(b)).toEqual([]);
        // A lease no longer current claims nothing.
        expect(
          (
            await h.store.claimOwnership(jobA, {
              domainId: inA,
              at: T,
              mailFromDomain: `bounce.${domain}`,
              parents: [],
              next: null,
              tenantJobId: null,
              alerts: [],
              limits: DEFAULT_SENDING_DOMAIN_LIMITS,
            })
          ).outcome,
        ).toBe("stale");
      });

      it("claimOwnership without a tenant deletes the domain's job and writes one tenant job for the workspace", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: REGION });
        const first = await h.seedDomain(ws, { domain: fresh(), status: "pending_ownership" });
        const second = await h.seedDomain(ws, { domain: fresh(), status: "pending_ownership" });
        // Due one after the other, so each is claimed in its turn whatever the IDs.
        await h.seedJob(ws, { kind: "check_ownership", domainId: first, nextAt: 0 });
        await h.seedJob(ws, { kind: "check_ownership", domainId: second, nextAt: 1 });
        for (const domainId of [first, second]) {
          let job = await claim(h.store, T);
          // Other tests' jobs in the Region are put out of the way; bounded, so a wrong order
          // fails the test rather than looping.
          for (let skipped = 0; job !== null && job.domainId !== domainId; skipped += 1) {
            expect(job.workspaceId).not.toBe(ws);
            expect(skipped).toBeLessThan(100);
            await h.store.retryJob(job, {
              nextAt: T + 999_999,
              attempts: 0,
              firstAttemptedAt: null,
              providerReason: null,
            });
            job = await claim(h.store, T);
          }
          const claimed = await h.store.claimOwnership(job!, {
            domainId,
            at: T,
            mailFromDomain: `bounce.${job!.domain!.domain}`,
            parents: [],
            next: null,
            tenantJobId: `pjb_t_${domainId}`,
            alerts: [],
            limits: DEFAULT_SENDING_DOMAIN_LIMITS,
          });
          expect(claimed.outcome).toBe("claimed");
        }
        expect((await h.jobsOf(ws)).map((j) => j.kind)).toEqual(["tenant"]);
      });

      describe("claimOwnership within the workspace's claim limits", () => {
        /** A Region of its own, so the next job leased there is the one wanted. */
        const ownRegion = () => `zz-claim-${Math.random().toString(36).slice(2, 8)}-1`;
        const setUp = async (limits: { maxClaimHolding: number; maxUnverified: number }) => {
          const h = harness();
          const region = ownRegion();
          const ws = await h.seedWorkspace({ region });
          const pending = async (nextAt: number, domain = fresh("l")) => {
            const id = await h.seedDomain(ws, { domain, status: "pending_ownership" });
            await h.seedJob(ws, { kind: "check_ownership", domainId: id, nextAt });
            return id;
          };
          /** Leases the Region's next job and claims its domain, writing a tenant job and an alert. */
          const claimNext = async () => {
            const job = (await h.store.claimNextJob({
              region,
              now: T,
              leaseOwner: `lse_${Math.random()}`,
              leaseUntil: T + 120_000,
            }))!;
            const result = await h.store.claimOwnership(job, {
              domainId: job.domainId!,
              at: T,
              mailFromDomain: `bounce.${job.domain!.domain}`,
              parents: [],
              next: null,
              tenantJobId: `pjb_t${Math.random().toString(36).slice(2)}`,
              alerts: [
                provisioningAlertOccurrence({
                  provider: null,
                  condition: "provisioning:check_ownership:overlap",
                  providerReason: null,
                  workspaceId: ws,
                  domainId: job.domainId!,
                  at: T,
                }),
              ],
              limits: { ...limits, maxAddsPerDay: 10 },
            });
            return { job, outcome: result.outcome, alertIds: result.alertIds };
          };
          const statusOf = async (id: string) =>
            (await h.store.sendingDomainOf(ws, { id }))!.domain;
          return { h, ws, pending, claimNext, statusOf };
        };

        it("refuses a claim past the claim-holding limit, writing nothing, and the step records the wait", async () => {
          const { h, ws, pending, claimNext, statusOf } = await setUp({
            maxClaimHolding: 2,
            maxUnverified: 2,
          });
          // An operator row and another workspace's claim are not counted.
          await h.seedDomain(ws, { domain: fresh(), status: "verified" });
          await h.seedDomain(ws, { domain: fresh(), status: "verified", managedBy: "operator" });
          const other = await h.seedWorkspace({ region: REGION, providerTenant: "t-other" });
          await h.seedDomain(other, { domain: fresh(), status: "pending_dns" });
          const a = await pending(0);
          const b = await pending(1);
          expect((await claimNext()).outcome).toBe("claimed");
          expect((await statusOf(a)).status).toBe("provisioning");
          const jobsBefore = await h.jobsOf(ws);
          const alertsBefore = await h.alertsOf(ws);

          const refused = await claimNext();
          expect(refused).toMatchObject({ outcome: "limit_reached", alertIds: [] });
          expect(await statusOf(b)).toMatchObject({ status: "pending_ownership", claimedAt: null });
          // No tenant job and no alert were written; the job is still leased to the step.
          expect((await h.jobsOf(ws)).filter((j) => j.kind === "tenant")).toHaveLength(
            jobsBefore.filter((j) => j.kind === "tenant").length,
          );
          expect(await h.alertsOf(ws)).toHaveLength(alertsBefore.length);
          const commit = await h.store.commitStep(refused.job, {
            at: T,
            expectedStatus: "pending_ownership",
            domain: { waitingReason: "domain_limit" },
            next: { kind: "check_ownership", step: null, nextAt: T + 999_999 },
            alerts: [],
          });
          expect(commit.outcome).toBe("committed");
          expect((await statusOf(b)).waitingReason).toBe("domain_limit");
        });

        it("refuses a claim past the unverified limit", async () => {
          const { pending, claimNext, statusOf } = await setUp({
            maxClaimHolding: 10,
            maxUnverified: 1,
          });
          const c = await pending(0);
          const d = await pending(1);
          expect((await claimNext()).outcome).toBe("claimed");
          expect((await claimNext()).outcome).toBe("limit_reached");
          expect((await statusOf(c)).status).toBe("provisioning");
          expect((await statusOf(d)).status).toBe("pending_ownership");
        });

        it("names a domain held elsewhere as such even at the limits", async () => {
          const { h, pending, claimNext } = await setUp({ maxClaimHolding: 1, maxUnverified: 1 });
          const taken = fresh("h");
          await pending(0);
          await pending(1, taken);
          const other = await h.seedWorkspace({ region: REGION, providerTenant: "t-h" });
          await h.seedDomain(other, { domain: taken, status: "verified" });
          expect((await claimNext()).outcome).toBe("claimed");
          expect((await claimNext()).outcome).toBe("held_elsewhere");
        });
      });
    });

    it("finishReplication records the version and deletes the job unless a newer version came", async () => {
      const h = harness();
      const ws = await h.seedWorkspace({ region: REGION });
      await h.seedJob(ws, { kind: "replicate", nextAt: 0, version: 0 });
      let job = await claim(h.store, T);
      while (job !== null && job.workspaceId !== ws) job = await claim(h.store, T);
      expect(await h.store.finishReplication(job!, { version: 0, rerunAt: T })).toBe("done");
      expect(await h.jobsOf(ws)).toEqual([]);
      expect((await h.workspaceOf(ws)).replicatedSenderVersion).toBe(0);
    });

    it("startRemoval removes by status: a claim to removing, a row without one deleted, an operator row untouched", async () => {
      const h = harness();
      const ws = await h.seedWorkspace({ region: REGION, providerTenant: "t" });
      const write = (at: number) => ({
        jobId: `pjb_${Math.random().toString(36).slice(2)}`,
        replicateJobId: `pjb_${Math.random().toString(36).slice(2)}`,
        at,
        replicaWaitUntil: at + 3_600_000,
      });
      const verified = fresh("v");
      const verifiedId = await h.seedDomain(ws, {
        domain: verified,
        status: "verified",
        identityCreatedAt: 1,
      });
      await h.seedJob(ws, { kind: "check_integrity", domainId: verifiedId, nextAt: T + 5 });
      expect(await h.store.startRemoval(ws, verifiedId, write(T))).toBe("removing");
      expect(await domainRow(h, ws, verified)).toMatchObject({
        status: "removing",
        removalReason: "removed",
      });
      const jobs = await h.jobsOf(ws);
      expect(jobs.find((j) => j.domainId === verifiedId)).toMatchObject({
        kind: "remove_domain",
        version: 1,
        waitUntil: T + 3_600_000,
        nextAt: T,
      });
      expect(jobs.find((j) => j.kind === "replicate")).toMatchObject({ version: 1 });
      expect((await h.workspaceOf(ws)).senderVersion).toBe(1);

      const pending = fresh("pe");
      const pendingId = await h.seedDomain(ws, { domain: pending, status: "pending_ownership" });
      await h.seedJob(ws, { kind: "check_ownership", domainId: pendingId, nextAt: T });
      expect(await h.store.startRemoval(ws, pendingId, write(T))).toBe("deleted");
      expect(await domainRow(h, ws, pending)).toBeNull();

      const dns = fresh("dn");
      const dnsId = await h.seedDomain(ws, { domain: dns, status: "pending_dns" });
      expect(await h.store.startRemoval(ws, dnsId, write(T))).toBe("removing");
      expect((await h.jobsOf(ws)).find((j) => j.domainId === dnsId)).toMatchObject({
        version: null,
        waitUntil: null,
      });
      expect((await h.workspaceOf(ws)).senderVersion).toBe(1);

      const expiring = fresh("ex");
      const expiringId = await h.seedDomain(ws, {
        domain: expiring,
        status: "removing",
        removalReason: "expired",
      });
      expect(await h.store.startRemoval(ws, expiringId, write(T))).toBe("removing");
      expect((await domainRow(h, ws, expiring))?.removalReason).toBe("removed");

      const operatorId = await h.seedDomain(ws, {
        domain: fresh("o"),
        status: "verified",
        managedBy: "operator",
      });
      expect(await h.store.startRemoval(ws, operatorId, write(T))).toBe("not_found");
      const other = await h.seedWorkspace({ region: REGION });
      expect(await h.store.startRemoval(other, dnsId, write(T))).toBe("not_found");
    });

    it("drains the Region's unraised outbox rows older than asked, dropping a condition outside the list", async () => {
      const h = harness();
      const region = `yy-test-${Math.random().toString(36).slice(2, 6)}-1`;
      const ws = await h.seedWorkspace({ region });
      const away = await h.seedWorkspace({ region: OTHER_REGION });
      const old = await h.seedAlert(ws, "provisioning:tenant:failed", 100);
      await h.seedAlert(ws, "provisioning:replicate:behind", 5_000);
      const unknown = await h.seedAlert(ws, "provisioning:made_up:outcome", 200);
      await h.seedAlert(away, "provisioning:tenant:failed", 100);
      const rows = await h.store.unraisedAlerts(region, 1_000, 10);
      expect(rows.map((r) => r.id)).toEqual([old]);
      expect(rows[0]!.occurrence).toMatchObject({
        v: 1,
        kind: "provisioning_alert",
        workspaceId: ws,
        incident: { condition: "provisioning:tenant:failed", windowStart: 0 },
      });
      expect((await h.alertsOf(ws)).find((a) => a.id === unknown)?.raisedAt).not.toBeNull();
      await h.store.markAlertsRaised([old], 2_000);
      expect(await h.store.unraisedAlerts(region, 1_000, 10)).toEqual([]);
    });

    it("claims a DNS warning's admin mail once, until released", async () => {
      const h = harness();
      const ws = await h.seedWorkspace({ region: REGION, providerTenant: "t" });
      const domainId = await h.seedDomain(ws, { domain: fresh(), status: "verified" });
      expect(await h.store.claimDnsWarningMail(ws, domainId, T)).toBe(false);
      await h.seedJob(ws, { kind: "check_integrity", domainId, nextAt: 0 });
      let job = await claim(h.store, T);
      while (job !== null && job.workspaceId !== ws) job = await claim(h.store, T);
      await h.store.commitStep(job!, {
        at: T,
        expectedStatus: "verified",
        domain: { dnsWarningSince: T },
        next: { kind: "check_integrity", step: null, nextAt: T + 1 },
        alerts: [],
      });
      expect(await h.store.claimDnsWarningMail(ws, domainId, T)).toBe(true);
      expect(await h.store.claimDnsWarningMail(ws, domainId, T + 1)).toBe(false);
      await h.store.releaseDnsWarningMail(ws, domainId, T);
      expect(await h.store.claimDnsWarningMail(ws, domainId, T + 2)).toBe(true);
      const other = await h.seedWorkspace({ region: REGION });
      await h.store.releaseDnsWarningMail(other, domainId, T + 2);
      expect(await h.store.claimDnsWarningMail(ws, domainId, T + 3)).toBe(false);
      // A warning that clears ends its mail claim, so the next warning mails again.
      for (const since of [null, T + 10]) {
        let next = await claim(h.store, T + 100 + (since ?? 0));
        while (next !== null && next.workspaceId !== ws) next = await claim(h.store, T + 100);
        await h.store.commitStep(next!, {
          at: T,
          expectedStatus: "verified",
          domain: { dnsWarningSince: since },
          next: { kind: "check_integrity", step: null, nextAt: T + 1 },
          alerts: [],
        });
      }
      expect(await h.store.claimDnsWarningMail(ws, domainId, T + 20)).toBe(true);
    });

    describe("the sendingDomains actions' writes", () => {
      /** A Region of its own, so no other test's runner claim takes these jobs. */
      const ownRegion = () => `zz-test-${Math.random().toString(36).slice(2, 8)}-1`;
      const LIMITS = { maxClaimHolding: 3, maxUnverified: 2, maxAddsPerDay: 3 };
      const DAY = 86_400_000;
      let tokens = 0;
      const addOf = (domain: string, over: Partial<SendingDomainAdd> = {}): SendingDomainAdd => {
        tokens += 1;
        return {
          domain,
          mailFromDomain: `bounce.${domain}`,
          id: `sdm_add${tokens}x${Math.random().toString(36).slice(2, 10)}`,
          ownershipToken: `dv_token${tokens}`,
          jobId: `pjb_add${tokens}x${Math.random().toString(36).slice(2, 10)}`,
          replicateJobId: `pjb_rep${tokens}x${Math.random().toString(36).slice(2, 10)}`,
          at: T,
          expiresAt: T + 3 * DAY,
          day: Math.floor(T / DAY),
          limits: LIMITS,
          defaultRegion: null,
          ...over,
        };
      };

      it("adds a domain in pending_ownership with its check_ownership job; a repeat returns it unchanged and counts no add", async () => {
        const h = harness();
        const region = ownRegion();
        const ws = await h.seedWorkspace({ region });
        const domain = fresh("a");
        const add = addOf(domain);
        const added = await h.store.addSendingDomain(ws, add);
        expect(added).toMatchObject({
          outcome: "added",
          region,
          domain: {
            id: add.id,
            domain,
            status: "pending_ownership",
            managedBy: "runtime",
            ownershipToken: add.ownershipToken,
            mailFromDomain: `bounce.${domain}`,
            expiresAt: add.expiresAt,
          },
        });
        expect(await h.jobsOf(ws)).toMatchObject([
          { id: add.jobId, kind: "check_ownership", domainId: add.id, nextAt: T, attempts: 0 },
        ]);
        const again = await h.store.addSendingDomain(ws, addOf(domain));
        expect(again).toMatchObject({ outcome: "unchanged", domain: { id: add.id } });
        expect(await h.jobsOf(ws)).toHaveLength(1);
        // Two more adds fit the day's three; the repeat above counted none.
        for (const label of ["b", "c"]) {
          expect((await h.store.addSendingDomain(ws, addOf(fresh(label)))).outcome).toBe("added");
        }
        expect((await h.store.addSendingDomain(ws, addOf(fresh("d")))).outcome).toBe(
          "rate_limited",
        );
        // The next UTC day counts again.
        const tomorrow = addOf(fresh("e"), { at: T + DAY, day: Math.floor(T / DAY) + 1 });
        expect((await h.store.addSendingDomain(ws, tomorrow)).outcome).toBe("added");
        expect(await h.store.addSendingDomain(`wsp_unknown${tokens}`, addOf(fresh()))).toEqual({
          outcome: "not_found",
        });
      });

      it("records the default Region for a workspace without one, as a versioned write with its replicate job", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: null });
        const region = ownRegion();
        const add = addOf(fresh(), { defaultRegion: region });
        expect(await h.store.addSendingDomain(ws, add)).toMatchObject({ outcome: "added", region });
        expect((await h.workspaceOf(ws)).senderVersion).toBe(1);
        expect((await h.jobsOf(ws)).find((j) => j.kind === "replicate")).toMatchObject({
          version: 1,
        });
        // A workspace with a Region keeps it, and the add is not versioned.
        const second = await h.store.addSendingDomain(
          ws,
          addOf(fresh(), { defaultRegion: ownRegion() }),
        );
        expect(second).toMatchObject({ outcome: "added", region });
        expect((await h.workspaceOf(ws)).senderVersion).toBe(1);
      });

      it("refuses a domain past the claim limits, counting runtime claims only, and one being removed", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: ownRegion() });
        await h.seedDomain(ws, { domain: fresh(), status: "provisioning" });
        await h.seedDomain(ws, { domain: fresh(), status: "pending_dns" });
        await h.seedDomain(ws, { domain: fresh(), status: "verified", managedBy: "operator" });
        // Two not yet verified: the most.
        expect((await h.store.addSendingDomain(ws, addOf(fresh()))).outcome).toBe(
          "domain_limit_reached",
        );
        const other = await h.seedWorkspace({ region: ownRegion() });
        await h.seedDomain(other, { domain: fresh(), status: "verified" });
        await h.seedDomain(other, { domain: fresh(), status: "verified" });
        await h.seedDomain(other, { domain: fresh(), status: "removing" });
        expect((await h.store.addSendingDomain(other, addOf(fresh()))).outcome).toBe(
          "domain_limit_reached",
        );
        // Rows that hold no claim are not counted.
        const third = await h.seedWorkspace({ region: ownRegion() });
        for (const status of ["pending_ownership", "expired", "failed"] as const) {
          await h.seedDomain(third, { domain: fresh(), status });
        }
        expect((await h.store.addSendingDomain(third, addOf(fresh()))).outcome).toBe("added");
        const removing = fresh("r");
        await h.seedDomain(third, { domain: removing, status: "removing" });
        expect(await h.store.addSendingDomain(third, addOf(removing))).toEqual({
          outcome: "removing",
        });
      });

      it("starts an expired or failed domain again with a new token and job, and returns any other unchanged", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: ownRegion() });
        for (const status of ["expired", "failed"] as const) {
          const domain = fresh(status);
          const id = await h.seedDomain(ws, { domain, status });
          const add = addOf(domain, { mailFromDomain: `mail.${domain}` });
          const again = await h.store.addSendingDomain(ws, add);
          expect(again).toMatchObject({
            outcome: "added",
            domain: {
              id,
              status: "pending_ownership",
              ownershipToken: add.ownershipToken,
              mailFromDomain: `mail.${domain}`,
              failureReason: null,
              expiresAt: add.expiresAt,
            },
          });
          expect((await h.jobsOf(ws)).find((j) => j.domainId === id)).toMatchObject({
            kind: "check_ownership",
            nextAt: T,
          });
        }
        for (const status of ["provisioning", "pending_dns", "verified"] as const) {
          const domain = fresh(status);
          const id = await h.seedDomain(ws, { domain, status });
          expect(await h.store.addSendingDomain(ws, addOf(domain))).toMatchObject({
            outcome: "unchanged",
            domain: { id, status },
          });
        }
      });

      it("refuses a domain that is a MAIL FROM name of the workspace's, or whose MAIL FROM name is one of its domains", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: ownRegion() });
        const parent = fresh("p");
        await h.seedDomain(ws, { domain: parent, status: "pending_ownership" });
        expect((await h.store.addSendingDomain(ws, addOf(`bounce.${parent}`))).outcome).toBe(
          "mail_from_conflict",
        );
        const child = fresh("c");
        await h.seedDomain(ws, {
          domain: `bounce.${child}`,
          status: "verified",
          managedBy: "operator",
        });
        expect((await h.store.addSendingDomain(ws, addOf(child))).outcome).toBe(
          "mail_from_conflict",
        );
        // Another workspace's names are not this rule's: the claim check decides those.
        const other = await h.seedWorkspace({ region: ownRegion() });
        expect((await h.store.addSendingDomain(other, addOf(`bounce.${parent}`))).outcome).toBe(
          "added",
        );
      });

      it("lets concurrent adds together add no more than the day's limit", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: ownRegion() });
        const settled = await Promise.allSettled(
          Array.from({ length: 6 }, () => h.store.addSendingDomain(ws, addOf(fresh()))),
        );
        const failed = settled.flatMap((s) =>
          s.status === "rejected" ? [s.reason as unknown] : [],
        );
        const results = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
        // Only the failure the target names, which writes nothing, may stand in for an answer.
        expect(failed.filter((error) => !isExhaustedRetry?.(error))).toEqual([]);
        // Three a day; pending_ownership domains hold no claim, so only the day's count limits them.
        const added = results.filter((r) => r.outcome === "added");
        expect(added.length).toBeLessThanOrEqual(LIMITS.maxAddsPerDay);
        expect(results.length - added.length).toBe(
          results.filter((r) => r.outcome === "rate_limited").length,
        );
        // Without failures, exactly the limit; with them, Postgres's stepped case proves it.
        if (failed.length === 0) expect(added).toHaveLength(LIMITS.maxAddsPerDay);
        expect((await h.store.sendingDomainsOf(ws)).length).toBe(added.length);
      });

      it("lists and gets the workspace's own rows only, runtime and operator, with its Region", async () => {
        const h = harness();
        const region = ownRegion();
        const ws = await h.seedWorkspace({ region });
        const b = fresh("b");
        const a = fresh("a");
        const bId = await h.seedDomain(ws, {
          domain: b,
          status: "verified",
          managedBy: "operator",
        });
        const aId = await h.seedDomain(ws, { domain: a, status: "pending_ownership" });
        const other = await h.seedWorkspace({ region: ownRegion() });
        await h.seedDomain(other, { domain: fresh(), status: "verified" });
        const listed = await h.store.sendingDomainsOf(ws);
        const byName = [
          [a, aId],
          [b, bId],
        ].sort(([x], [y]) => (x! < y! ? -1 : 1));
        expect(listed.map((d) => [d.domain, d.id])).toEqual(byName);
        expect(await h.store.sendingDomainOf(ws, { id: bId })).toMatchObject({
          region,
          domain: { id: bId, domain: b, managedBy: "operator" },
        });
        expect(await h.store.sendingDomainOf(ws, { domain: a })).toMatchObject({
          domain: { id: aId },
        });
        expect(await h.store.sendingDomainOf(other, { id: aId })).toBeNull();
        expect(await h.store.sendingDomainOf(other, { domain: a })).toBeNull();
      });

      it("brings a DNS check forward, never a leased job or a step that calls the provider", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: ownRegion() });
        const seeded = async (
          kind: ProvisioningJobKind,
          job: { step?: string; leaseOwner?: string; leaseExpiresAt?: number } = {},
        ) => {
          const domainId = await h.seedDomain(ws, { domain: fresh(), status: "pending_dns" });
          await h.seedJob(ws, { kind, domainId, nextAt: T + 900_000, ...job });
          return domainId;
        };
        const forward = await seeded("check_verification", { step: "dns" });
        expect(await h.store.bringCheckForward(ws, forward, T)).toBe(true);
        expect((await h.jobsOf(ws)).find((j) => j.domainId === forward)?.nextAt).toBe(T);
        // Due already: nothing to move.
        expect(await h.store.bringCheckForward(ws, forward, T + 5)).toBe(false);
        for (const id of [
          await seeded("create_domain"),
          await seeded("check_ownership", { leaseOwner: "lse_x", leaseExpiresAt: T + 120_000 }),
          // A poll and the probe call the provider, and so does every integrity read.
          await seeded("check_verification", { step: "poll:2" }),
          await seeded("check_verification", { step: "probe" }),
          await seeded("check_integrity"),
          await seeded("check_integrity", { step: "confirm" }),
        ]) {
          expect(await h.store.bringCheckForward(ws, id, T)).toBe(false);
        }
        for (const id of [
          await seeded("check_ownership"),
          await seeded("check_verification"),
          await seeded("check_verification", { step: "dns+repaired" }),
        ]) {
          expect(await h.store.bringCheckForward(ws, id, T)).toBe(true);
        }
        const other = await h.seedWorkspace({ region: ownRegion() });
        expect(await h.store.bringCheckForward(other, await seeded("check_ownership"), T)).toBe(
          false,
        );
      });

      it("reads the domain's DNS check, the one verify may bring forward, and no step that calls the provider", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: ownRegion() });
        const seeded = async (
          kind: ProvisioningJobKind,
          job: { step?: string; leaseOwner?: string; leaseExpiresAt?: number } = {},
        ) => {
          const domainId = await h.seedDomain(ws, { domain: fresh(), status: "pending_dns" });
          await h.seedJob(ws, { kind, domainId, nextAt: T + 900_000, ...job });
          return domainId;
        };
        for (const [kind, step] of [
          ["check_ownership", undefined],
          ["check_verification", undefined],
          ["check_verification", "dns"],
          ["check_verification", "dns+repaired"],
        ] as const) {
          expect(
            await h.store.dnsCheckOf(ws, await seeded(kind, step === undefined ? {} : { step })),
          ).toEqual({
            dueAt: T + 900_000,
            leasedUntil: null,
          });
        }
        expect(
          await h.store.dnsCheckOf(
            ws,
            await seeded("check_ownership", { leaseOwner: "lse_x", leaseExpiresAt: T + 120_000 }),
          ),
        ).toEqual({ dueAt: T + 900_000, leasedUntil: T + 120_000 });
        for (const id of [
          await seeded("create_domain"),
          await seeded("check_verification", { step: "poll:2" }),
          await seeded("check_verification", { step: "probe" }),
          await seeded("check_integrity"),
          await seeded("check_integrity", { step: "confirm" }),
          // No job at all: an operator row, or a domain the runner is done with.
          await h.seedDomain(ws, { domain: fresh(), status: "pending_dns" }),
        ]) {
          expect(await h.store.dnsCheckOf(ws, id)).toBeNull();
        }
        const other = await h.seedWorkspace({ region: ownRegion() });
        expect(await h.store.dnsCheckOf(other, await seeded("check_ownership"))).toBeNull();
      });

      it("counts the workspace's runtime domains for the limits, and a refused add as one of the day's", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: ownRegion() });
        const day = Math.floor(T / DAY);
        const none = { claimHolding: 0, unverified: 0, addsToday: 0 };
        expect(await h.store.sendingDomainCounts(ws, day)).toEqual(none);
        await h.seedDomain(ws, { domain: fresh(), status: "pending_dns" });
        await h.seedDomain(ws, { domain: fresh(), status: "verified" });
        await h.seedDomain(ws, { domain: fresh(), status: "pending_ownership" });
        await h.seedDomain(ws, { domain: fresh(), status: "verified", managedBy: "operator" });
        expect((await h.store.addSendingDomain(ws, addOf(fresh()))).outcome).toBe("added");
        await h.store.countRefusedAdd(ws, day);
        expect(await h.store.sendingDomainCounts(ws, day)).toEqual({
          claimHolding: 2,
          unverified: 1,
          addsToday: 2,
        });
        // The next day starts again, and another workspace counts its own.
        expect((await h.store.sendingDomainCounts(ws, day + 1))?.addsToday).toBe(0);
        await h.store.countRefusedAdd(ws, day + 1);
        expect((await h.store.sendingDomainCounts(ws, day + 1))?.addsToday).toBe(1);
        const other = await h.seedWorkspace({ region: ownRegion() });
        expect(await h.store.sendingDomainCounts(other, day + 1)).toEqual(none);
        expect(await h.store.sendingDomainCounts("wsp_unknown_counts", day)).toBeNull();
      });

      it("records an alert no job raised, giving a workspace without a Region the default", async () => {
        const h = harness();
        const ws = await h.seedWorkspace({ region: null });
        const region = ownRegion();
        const occurrence = provisioningAlertOccurrence({
          provider: null,
          condition: "provisioning:screening:failed",
          providerReason: null,
          workspaceId: ws,
          domainId: null,
          at: T,
        });
        expect(
          await h.store.recordAlert(occurrence, {
            defaultRegion: region,
            replicateJobId: `pjb_r${tokens}`,
          }),
        ).toBe(region);
        expect(await h.alertsOf(ws)).toMatchObject([
          { condition: "provisioning:screening:failed", raisedAt: null },
        ]);
        const [stored] = await h.store.unraisedAlerts(region, T + 1, 10);
        expect(stored?.occurrence).toMatchObject({ workspaceId: ws, domainId: null });
      });

      it("records one alert no job raised per workspace and incident window, however many occur", async () => {
        const h = harness();
        const region = { defaultRegion: ownRegion(), replicateJobId: `pjb_w${tokens}` };
        const ws = await h.seedWorkspace({ region: region.defaultRegion });
        const other = await h.seedWorkspace({ region: region.defaultRegion });
        const failed = (workspaceId: string, at: number, providerReason: string | null = null) =>
          provisioningAlertOccurrence({
            provider: null,
            condition: "provisioning:screening:failed",
            providerReason,
            workspaceId,
            domainId: null,
            at,
          });
        const start = alertWindowStart(T) + ALERT_WINDOW_MS;
        for (const at of [start, start + 1, start + ALERT_WINDOW_MS - 1]) {
          await h.store.recordAlert(failed(ws, at), region);
        }
        expect(await h.alertsOf(ws)).toHaveLength(1);
        // Raised already, the window's row still stands for the incident.
        await h.store.markAlertsRaised(
          (await h.alertsOf(ws)).map((a) => a.id),
          start + 2,
        );
        await h.store.recordAlert(failed(ws, start + 3), region);
        expect(await h.alertsOf(ws)).toHaveLength(1);
        // Another provider reason is another incident; the next window, and another workspace,
        // each have one of their own.
        await h.store.recordAlert(failed(ws, start + 4, "throttled"), region);
        await h.store.recordAlert(failed(ws, start + 5, "throttled"), region);
        expect(await h.alertsOf(ws)).toHaveLength(2);
        await h.store.recordAlert(failed(ws, start + ALERT_WINDOW_MS), region);
        await h.store.recordAlert(failed(other, start + 1), region);
        expect(await h.alertsOf(ws)).toHaveLength(3);
        expect(await h.alertsOf(other)).toHaveLength(1);
      });
    });
  });
}
