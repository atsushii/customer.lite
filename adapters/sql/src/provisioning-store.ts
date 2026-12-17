// SPDX-License-Identifier: AGPL-3.0-only
import {
  ALERT_WINDOW_MS,
  CLAIM_HOLDING_SENDING_DOMAIN_STATUSES,
  PROVISIONING_ALERT_CONDITIONS,
  alertWindowStart,
  claimLimitReached,
  firstVerificationStep,
  logError,
  restartsOnAdd,
  sendingDomainAddRefusal,
  type ClaimedProvisioningJob,
  type NextProvisioningJob,
  type ProviderFacts,
  type ProvisionedDomain,
  type ProvisionedDomainChange,
  type ProvisioningAlertCondition,
  type ProvisioningAlertOccurrence,
  type ProvisioningCommitResult,
  type ProvisioningJobKind,
  type ProvisioningJobRef,
  type ProvisioningStore,
  type RecordedDnsState,
  type SendingDomainAdd,
  type SendingDomainCounts,
  type SendingDomainManager,
  type SendingDomainRemovalReason,
  type SendingDomainStatus,
  type SendingDomainWaitingReason,
  type StoredProvisioningAlert,
} from "@customer-lite/core";
import { sql, type CompiledQuery, type RawBuilder } from "kysely";
import { firstRow, isTrue, type ControlDatabase, type StatementResult } from "./control-database";
import { CLAIM_HOLDING, UNVERIFIED } from "./sending-domain-statuses";
import type { StoreDialect } from "./store-dialect";

type Fragment = RawBuilder<unknown>;

const changed = (result: StatementResult | undefined) => (result?.changes ?? 0) > 0;

/**
 * The control plane's provisioning state (ADR 0039), one set of statements for D1 and Postgres
 * (ADR 0079, decision 14). Each step's outcome is one batch: one D1 batch, which D1 runs as a
 * transaction, and on Postgres one SERIALIZABLE transaction (decision 15), so the claim, the limits,
 * and the leases keep the meaning D1's single writer gives them. The batch's first statement moves
 * the job's lease to a commit marker, only if the job is still held by the step's lease (and the
 * domain still has the status the step read); every later statement of the step is conditional on
 * that marker, and the last ends it. So a job a removal replaced while its call was in flight
 * records nothing but the call's facts.
 */
export function createProvisioningStore(db: ControlDatabase): ProvisioningStore {
  const { compiler, dialect } = db;
  const compile = (statement: Fragment): CompiledQuery => statement.compile(compiler);
  const rows = <R>(statement: RawBuilder<R>) => db.read(statement.compile(compiler));
  const first = async <R>(statement: RawBuilder<R>) => (await rows(statement))[0];
  const { claimHoldingCount, unverifiedCount, heldElsewhere, mailFromConflict } =
    domainConditions(dialect);

  const marker = (job: ProvisioningJobRef) => `${job.leaseOwner}:commit`;
  /** True while the job's lease is the step's commit marker. */
  const committing = (job: ProvisioningJobRef): Fragment =>
    sql`EXISTS (SELECT 1 FROM provisioning_jobs WHERE id = ${job.id} AND lease_owner = ${marker(job)})`;

  /**
   * Moves the job's lease to the commit marker if it is current and, given, its domain is in
   * `status` (and, given, has `removalReason`).
   */
  const beginCommit = (
    job: ProvisioningJobRef,
    domainCondition: {
      domainId: string;
      status: SendingDomainStatus;
      removalReason?: SendingDomainRemovalReason | null;
    } | null,
  ) => {
    const domainId = domainCondition?.domainId ?? null;
    const reason = domainCondition?.removalReason ?? null;
    return compile(sql`UPDATE provisioning_jobs SET lease_owner = ${marker(job)}
      WHERE id = ${job.id} AND workspace_id = ${job.workspaceId} AND lease_owner = ${job.leaseOwner}
        AND (${dialect.nullableText(domainId)} IS NULL OR EXISTS (
          SELECT 1 FROM sending_domains WHERE id = ${domainId} AND workspace_id = ${job.workspaceId}
            AND status = ${domainCondition?.status ?? null}
            AND (${domainCondition?.removalReason === undefined ? 0 : 1} = 0
              OR ${dialect.isNotDistinctFrom(sql`removal_reason`, sql`${reason}`)})))`);
  };

  /** The provider facts of a domain, written whether or not its job is still current. */
  const factsStatement = (workspaceId: string, domainId: string, facts: ProviderFacts) =>
    compile(sql`UPDATE sending_domains SET
        identity_created_at = COALESCE(${facts.identityCreatedAt ?? null}, identity_created_at),
        last_unknown_create_at = COALESCE(${facts.lastUnknownCreateAt ?? null}, last_unknown_create_at),
        dkim_tokens = COALESCE(${facts.dkim === undefined ? null : JSON.stringify(facts.dkim.tokens)}, dkim_tokens),
        dkim_signing_zone = COALESCE(${facts.dkim?.signingHostedZone ?? null}, dkim_signing_zone)
      WHERE id = ${domainId} AND workspace_id = ${workspaceId}`);

  const alertStatements = (
    occurrences: readonly ProvisioningAlertOccurrence[],
    condition: Fragment,
  ) =>
    occurrences.map((o) =>
      compile(sql`INSERT INTO provisioning_alerts
          (workspace_id, domain_id, condition, provider, provider_reason, occurred_at)
        SELECT ${o.workspaceId}, ${o.domainId}, ${o.incident.condition}, ${o.incident.provider},
          ${o.incident.providerReason}, ${dialect.integerParameter(o.at)} WHERE ${condition}
        RETURNING id`),
    );

  const alertIdsOf = (results: StatementResult[], from: number, count: number): number[] =>
    results
      .slice(from, from + count)
      .flatMap((r) => (r.rows as { id: number }[]).map((row) => row.id));

  /** The domain change as `SET` assignments; `updated_at` is always set. */
  const domainAssignments = (change: ProvisionedDomainChange, at: number) => {
    const sets: Fragment[] = [sql`updated_at = ${at}`];
    const set = (column: string, value: unknown) => sets.push(sql`${sql.raw(column)} = ${value}`);
    if (change.status !== undefined) set("status", change.status);
    if (change.removalReason !== undefined) set("removal_reason", change.removalReason);
    if (change.failureReason !== undefined) set("failure_reason", change.failureReason);
    if (change.waitingReason !== undefined) set("waiting_reason", change.waitingReason);
    if (change.expiresAt !== undefined) set("expires_at", change.expiresAt);
    if (change.verifiedAt !== undefined) set("verified_at", change.verifiedAt);
    if (change.lastCheckedAt !== undefined) set("last_checked_at", change.lastCheckedAt);
    if (change.dkimMissingChecks !== undefined)
      set("dkim_missing_checks", change.dkimMissingChecks);
    if (change.recordStates !== undefined)
      set("record_states", JSON.stringify(change.recordStates));
    if (change.dnsWarningSince !== undefined) {
      set("dns_warning_since", change.dnsWarningSince);
      if (change.dnsWarningSince === null) set("dns_warning_mailed_at", null);
    }
    if (change.identityDeleted === true) {
      sets.push(
        sql`identity_created_at = NULL`,
        sql`last_unknown_create_at = NULL`,
        sql`dkim_tokens = NULL`,
        sql`dkim_signing_zone = NULL`,
      );
    }
    return sql.join(sets);
  };

  /**
   * Ends the commit: the job becomes `next` (attempts start again), or is deleted; with `also`,
   * only where that holds too.
   */
  const endCommit = (
    job: ProvisioningJobRef,
    next: NextProvisioningJob | null,
    also: Fragment = dialect.booleanTrue,
  ) => {
    if (next === null) {
      return compile(sql`DELETE FROM provisioning_jobs
        WHERE id = ${job.id} AND lease_owner = ${marker(job)} AND ${also}`);
    }
    const waitUntil = next.waitForReplicasUntil ?? null;
    return compile(sql`UPDATE provisioning_jobs SET kind = ${next.kind}, step = ${next.step},
        next_at = ${next.nextAt},
        version = CASE WHEN ${dialect.integerParameter(waitUntil)} IS NULL THEN NULL
          ELSE (SELECT sender_version FROM workspaces WHERE id = ${job.workspaceId}) END,
        wait_until = ${waitUntil}, attempts = 0, unsettled_attempts = 0, first_attempted_at = NULL,
        provider_reason = NULL, alerted_at = NULL, lease_owner = NULL, lease_expires_at = NULL
      WHERE id = ${job.id} AND lease_owner = ${marker(job)} AND ${also}`);
  };

  /** The workspace's `replicate` job, inserted for `version`, or brought forward if it has one. */
  const replicateJob = (
    replicateJobId: string,
    version: Fragment,
    at: number,
    workspaces: Fragment,
  ) =>
    compile(sql`INSERT INTO provisioning_jobs (id, workspace_id, kind, version, next_at)
      SELECT ${replicateJobId}, id, 'replicate', ${version}, ${dialect.integerParameter(at)}
      FROM workspaces WHERE ${workspaces}
      ON CONFLICT (workspace_id, kind) WHERE domain_id IS NULL DO UPDATE SET
        version = excluded.version,
        next_at = ${dialect.least(sql`provisioning_jobs.next_at`, sql`excluded.next_at`)}`);

  /** The version increment and the workspace's `replicate` job for the new version. */
  const versionedStatements = (
    workspaceId: string,
    replicateJobId: string,
    at: number,
    providerTenant: string | null,
    condition: Fragment,
  ) => [
    compile(sql`UPDATE workspaces SET sender_version = sender_version + 1,
        provider_tenant = COALESCE(${providerTenant}, provider_tenant)
      WHERE id = ${workspaceId} AND ${condition}`),
    replicateJob(
      replicateJobId,
      sql`sender_version`,
      at,
      sql`id = ${workspaceId} AND ${condition}`,
    ),
  ];

  /**
   * Records `defaultRegion` for a workspace without a Region, where `condition` holds, as a
   * versioned write with its `replicate` job (ADR 0037: a workspace gets the default Region with
   * its first job, so its Region's runner takes it).
   */
  const regionStatements = (
    workspaceId: string,
    write: Pick<SendingDomainAdd, "defaultRegion" | "replicateJobId" | "at">,
    condition: Fragment,
  ) =>
    write.defaultRegion === null
      ? []
      : [
          replicateJob(
            write.replicateJobId,
            sql`sender_version + 1`,
            write.at,
            sql`id = ${workspaceId} AND provider_region IS NULL AND ${condition}`,
          ),
          compile(sql`UPDATE workspaces SET provider_region = ${write.defaultRegion},
              sender_version = sender_version + 1
            WHERE id = ${workspaceId} AND provider_region IS NULL AND ${condition}`),
        ];

  const readClaimed = async (
    jobId: string,
    leaseOwner: string,
    leaseExpired: boolean,
  ): Promise<ClaimedProvisioningJob | null> => {
    const row = await first<ClaimedRow>(sql`SELECT j.id, j.workspace_id, j.domain_id, j.kind,
        j.step, j.version, j.attempts, j.unsettled_attempts, j.first_attempted_at, j.wait_until,
        j.alerted_at, w.provider_tenant, w.provider_region, w.sender_version,
        w.replicated_sender_version, w.closed_at, ${DOMAIN_COLUMNS}
      FROM provisioning_jobs j
      JOIN workspaces w ON w.id = j.workspace_id
      LEFT JOIN sending_domains d ON d.id = j.domain_id AND d.workspace_id = j.workspace_id
      WHERE j.id = ${jobId} AND j.lease_owner = ${leaseOwner}`);
    if (row === undefined) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      domainId: row.domain_id,
      kind: row.kind,
      step: row.step,
      version: row.version,
      attempts: row.attempts,
      unsettledAttempts: row.unsettled_attempts,
      firstAttemptedAt: row.first_attempted_at,
      waitUntil: row.wait_until,
      alertedAt: row.alerted_at,
      leaseOwner,
      leaseExpired,
      workspace: {
        id: row.workspace_id,
        providerTenant: row.provider_tenant,
        providerRegion: row.provider_region,
        senderVersion: row.sender_version,
        replicatedSenderVersion: row.replicated_sender_version,
        closed: row.closed_at !== null,
      },
      domain: row.d_id === null ? null : domainOf(row as DomainRow & { d_id: string }),
    };
  };

  const sendingDomainOf: ProvisioningStore["sendingDomainOf"] = async (workspaceId, by) => {
    const [column, value] = "id" in by ? ["d.id", by.id] : ["d.domain", by.domain];
    const row = await first<DomainRow & { d_id: string; provider_region: string | null }>(
      sql`SELECT ${DOMAIN_COLUMNS}, w.provider_region FROM sending_domains d
        JOIN workspaces w ON w.id = d.workspace_id
        WHERE d.workspace_id = ${workspaceId} AND ${sql.raw(column)} = ${value}`,
    );
    return row === undefined ? null : { domain: domainOf(row), region: row.provider_region };
  };

  const markAlertsRaised = async (ids: readonly number[], at: number) => {
    if (ids.length === 0) return;
    await db.batch([
      compile(sql`UPDATE provisioning_alerts SET raised_at = ${at}
        WHERE raised_at IS NULL
          AND id IN (SELECT value FROM ${dialect.jsonIntegerElements(sql`${JSON.stringify(ids)}`)})`),
    ]);
  };

  return {
    async claimNextJob({ region, now, leaseOwner, leaseUntil }) {
      // One runner per Region claims its jobs, so the job read here is still free when the update
      // runs; the update is conditional on the lease it read all the same.
      const candidate = await first<{ id: string; lease_owner: string | null }>(
        sql`SELECT j.id, j.lease_owner FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id
          WHERE w.provider_region = ${region} AND j.next_at <= ${now}
            AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= ${now})
            AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))
          ORDER BY j.next_at, j.id LIMIT 1`,
      );
      if (candidate === undefined) return null;
      const [leased] = await db.batch([
        compile(sql`UPDATE provisioning_jobs SET lease_owner = ${leaseOwner},
            lease_expires_at = ${leaseUntil}
          WHERE id = ${candidate.id}
            AND ${dialect.isNotDistinctFrom(sql`lease_owner`, sql`${candidate.lease_owner}`)}`),
      ]);
      if (!changed(leased)) return null;
      return readClaimed(candidate.id, leaseOwner, candidate.lease_owner !== null);
    },

    async nextJobAt(region) {
      const row = await first<{ due: number | null }>(
        sql`SELECT MIN(${dialect.greatest(sql`j.next_at`, sql`COALESCE(j.lease_expires_at, 0)`)}) AS due
          FROM provisioning_jobs j JOIN workspaces w ON w.id = j.workspace_id
          WHERE w.provider_region = ${region}
            AND (w.closed_at IS NULL OR j.kind IN ('remove_domain', 'replicate'))`,
      );
      return row?.due ?? null;
    },

    async commitStep(job, commit) {
      const { domainId } = job;
      const { at } = commit;
      const statements: CompiledQuery[] = [];
      if (commit.facts !== undefined && domainId !== null) {
        statements.push(factsStatement(job.workspaceId, domainId, commit.facts));
      }
      const begin = statements.length;
      statements.push(
        beginCommit(
          job,
          commit.expectedStatus === undefined || domainId === null
            ? null
            : {
                domainId,
                status: commit.expectedStatus,
                ...(commit.expectedRemovalReason === undefined
                  ? {}
                  : { removalReason: commit.expectedRemovalReason }),
              },
        ),
      );
      const guard = committing(job);
      if (commit.versioned !== undefined || commit.providerTenant !== undefined) {
        if (commit.versioned === undefined) throw new TypeError("a tenant is a versioned write");
        statements.push(
          ...versionedStatements(
            job.workspaceId,
            commit.versioned.replicateJobId,
            at,
            commit.providerTenant ?? null,
            guard,
          ),
        );
      }
      if (commit.startWaitingDomains !== undefined) {
        statements.push(
          compile(sql`INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)
            SELECT 'pjb_' || ${dialect.randomHex}, d.workspace_id, d.id, 'create_domain',
              ${dialect.integerParameter(commit.startWaitingDomains.at)}
            FROM sending_domains d
            WHERE d.workspace_id = ${job.workspaceId} AND d.managed_by = 'runtime'
              AND d.status = 'provisioning'
              AND NOT EXISTS (SELECT 1 FROM provisioning_jobs j WHERE j.domain_id = d.id)
              AND ${guard}`),
        );
      }
      if (commit.failWaitingDomains !== undefined) {
        statements.push(
          compile(sql`UPDATE sending_domains SET status = 'failed',
              failure_reason = ${commit.failWaitingDomains.failureReason}, updated_at = ${at}
            WHERE workspace_id = ${job.workspaceId} AND managed_by = 'runtime'
              AND status = 'provisioning'
              AND NOT EXISTS (SELECT 1 FROM provisioning_jobs j WHERE j.domain_id = sending_domains.id)
              AND ${guard}`),
        );
      }
      const alertsFrom = statements.length;
      statements.push(...alertStatements(commit.alerts, guard));
      const { deleteRow, ...change } = commit.domain ?? {};
      if (commit.domain !== undefined && domainId !== null) {
        statements.push(
          compile(sql`UPDATE sending_domains SET ${domainAssignments(change, at)}
            WHERE id = ${domainId} AND workspace_id = ${job.workspaceId} AND ${guard}`),
        );
      }
      statements.push(endCommit(job, commit.next));
      if (deleteRow === true && commit.next === null && domainId !== null) {
        // After its job, which references it: a job of the domain that replaced this one keeps it.
        statements.push(
          compile(sql`DELETE FROM sending_domains
            WHERE id = ${domainId} AND workspace_id = ${job.workspaceId} AND status = 'removing'
              AND NOT EXISTS (SELECT 1 FROM provisioning_jobs WHERE domain_id = ${domainId})`),
        );
      }
      const results = await db.batch(statements);
      const committed = changed(results[begin]);
      return {
        outcome: committed ? "committed" : "stale",
        alertIds: committed ? alertIdsOf(results, alertsFrom, commit.alerts.length) : [],
      } satisfies ProvisioningCommitResult;
    },

    async retryJob(job, retry) {
      const statements: CompiledQuery[] = [];
      if (retry.facts !== undefined && job.domainId !== null) {
        statements.push(factsStatement(job.workspaceId, job.domainId, retry.facts));
      }
      const current = sql`EXISTS (SELECT 1 FROM provisioning_jobs
        WHERE id = ${job.id} AND workspace_id = ${job.workspaceId} AND lease_owner = ${job.leaseOwner})`;
      const alertsFrom = statements.length;
      const alerts = retry.alerts ?? [];
      statements.push(...alertStatements(alerts, current));
      const update = statements.length;
      statements.push(
        compile(sql`UPDATE provisioning_jobs SET next_at = ${retry.nextAt},
            attempts = ${retry.attempts}, first_attempted_at = ${retry.firstAttemptedAt},
            provider_reason = ${retry.providerReason},
            step = CASE WHEN ${retry.step === undefined ? 0 : 1}
              THEN ${retry.step ?? null} ELSE step END,
            alerted_at = COALESCE(${retry.alertedAt ?? null}, alerted_at),
            unsettled_attempts = ${retry.unsettledAttempts ?? 0},
            lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ${job.id} AND workspace_id = ${job.workspaceId} AND lease_owner = ${job.leaseOwner}`),
      );
      const results = await db.batch(statements);
      const committed = changed(results[update]);
      return {
        outcome: committed ? "committed" : "stale",
        alertIds: committed ? alertIdsOf(results, alertsFrom, alerts.length) : [],
      };
    },

    async claimsElsewhere({ workspaceId, domain, mailFromDomain, parents }) {
      const listed = JSON.stringify(parents);
      const row = await first<{ held: unknown; overlap: unknown }>(sql`SELECT
          EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ${workspaceId} AND (
            (domain IN (${domain}, ${mailFromDomain})
              AND (managed_by = 'operator' OR status IN ${CLAIM_HOLDING}))
            OR (mail_from_domain = ${domain} AND status IN ${CLAIM_HOLDING})
            OR (domain IN (SELECT value FROM ${dialect.jsonTextElements(sql`${listed}`)})
              AND status = 'verified'))) AS held,
          EXISTS (SELECT 1 FROM sending_domains WHERE workspace_id <> ${workspaceId} AND (
            (domain ${dialect.caseInsensitiveLike} '%.' || ${domain}
              AND (managed_by = 'operator' OR status IN ${CLAIM_HOLDING}))
            OR (domain IN (SELECT value FROM ${dialect.jsonTextElements(sql`${listed}`)})
              AND status IN ${CLAIM_HOLDING} AND status <> 'verified'))) AS overlap`);
      return { held: isTrue(row?.held), overlap: isTrue(row?.overlap) };
    },

    async claimOwnership(job, claim) {
      const guard = committing(job);
      const parents = JSON.stringify(claim.parents);
      const takenAt = sql`EXISTS (SELECT 1 FROM sending_domains
        WHERE id = ${claim.domainId} AND status = 'provisioning' AND claimed_at = ${claim.at})`;
      const claimed = sql`${guard} AND ${takenAt}`;
      const statements = [
        beginCommit(job, { domainId: claim.domainId, status: "pending_ownership" }),
        // The records shown become the identity's, which no check has looked at yet.
        compile(sql`UPDATE sending_domains SET status = 'provisioning', claimed_at = ${claim.at},
            expires_at = NULL, waiting_reason = NULL, last_checked_at = NULL, record_states = NULL,
            updated_at = ${claim.at}
          WHERE id = ${claim.domainId} AND workspace_id = ${job.workspaceId}
            AND status = 'pending_ownership' AND ${guard}
            AND NOT ${heldElsewhere(sql`sending_domains`, job.workspaceId, claim.mailFromDomain, parents)}
            AND ${claimHoldingCount(job.workspaceId)} < ${claim.limits.maxClaimHolding}
            AND ${unverifiedCount(job.workspaceId)} < ${claim.limits.maxUnverified}`),
        // What the claim saw, read in the same transaction to name a refusal: held elsewhere first,
        // since a wait for the limits would only end in that refusal.
        compile(sql`SELECT ${heldElsewhere(sql`d`, job.workspaceId, claim.mailFromDomain, parents)} AS held,
            ${claimHoldingCount(job.workspaceId)} AS "claimHolding",
            ${unverifiedCount(job.workspaceId)} AS "unverified"
          FROM sending_domains d WHERE d.id = ${claim.domainId} AND d.workspace_id = ${job.workspaceId}`),
        ...(claim.tenantJobId === null
          ? []
          : [
              compile(sql`INSERT INTO provisioning_jobs (id, workspace_id, kind, next_at)
                SELECT ${claim.tenantJobId}, ${job.workspaceId}, 'tenant',
                  ${dialect.integerParameter(claim.at)}
                WHERE ${claimed}
                ON CONFLICT DO NOTHING`),
            ]),
      ];
      const alertsFrom = statements.length;
      statements.push(...alertStatements(claim.alerts, claimed));
      // The job ends only once the claim is taken; otherwise its lease goes back to the step, which
      // commits the refusal on its own: `failed` when held elsewhere, a `domain_limit` wait at the limits.
      statements.push(
        endCommit(job, claim.next, takenAt),
        compile(sql`UPDATE provisioning_jobs SET lease_owner = ${job.leaseOwner}
          WHERE id = ${job.id} AND lease_owner = ${marker(job)}`),
      );
      let results: StatementResult[];
      try {
        results = await db.batch(statements);
      } catch (error) {
        // The partial unique index refused a claim another workspace took at the same moment.
        if (db.isUniqueViolation(error)) return { outcome: "held_elsewhere", alertIds: [] };
        throw error;
      }
      if (!changed(results[0])) return { outcome: "stale", alertIds: [] };
      if (!changed(results[1])) {
        const seen = firstRow<SendingDomainCounts & { held: unknown }>(results[2])!;
        if (isTrue(seen.held)) return { outcome: "held_elsewhere", alertIds: [] };
        if (claimLimitReached(seen, claim.limits))
          return { outcome: "limit_reached", alertIds: [] };
        // Neither: a condition of the claim this does not name. The job retries; the domain is kept.
        throw new Error("a claim refused for no reason it names");
      }
      return { outcome: "claimed", alertIds: alertIdsOf(results, alertsFrom, claim.alerts.length) };
    },

    async finishReplication(job, { version, rerunAt }) {
      const current = sql`EXISTS (SELECT 1 FROM provisioning_jobs
        WHERE id = ${job.id} AND lease_owner = ${job.leaseOwner})`;
      const results = await db.batch([
        compile(sql`UPDATE workspaces SET replicated_sender_version =
            ${dialect.greatest(sql`replicated_sender_version`, sql`${version}`)}
          WHERE id = ${job.workspaceId} AND ${current}`),
        compile(sql`DELETE FROM provisioning_jobs WHERE id = ${job.id} AND lease_owner = ${job.leaseOwner}
          AND (SELECT sender_version FROM workspaces WHERE id = ${job.workspaceId}) <= ${version}`),
        compile(sql`UPDATE provisioning_jobs SET next_at = ${rerunAt}, attempts = 0,
            unsettled_attempts = 0, first_attempted_at = NULL,
            version = (SELECT sender_version FROM workspaces WHERE id = ${job.workspaceId}),
            lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ${job.id} AND lease_owner = ${job.leaseOwner}`),
      ]);
      if (changed(results[1])) return "done";
      if (changed(results[2])) return "again";
      return "stale";
    },

    async startRemoval(workspaceId, domainId, write) {
      // A concurrent change of the row (the runner's step) makes the conditional write miss; the
      // row is read again and the removal started from its new status.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const row = await first<{ status: SendingDomainStatus; managed_by: SendingDomainManager }>(
          sql`SELECT status, managed_by FROM sending_domains
            WHERE id = ${domainId} AND workspace_id = ${workspaceId}`,
        );
        if (row === undefined || row.managed_by !== "runtime") return "not_found";
        if (row.status === "removing") {
          await db.batch([
            compile(sql`UPDATE sending_domains SET removal_reason = 'removed', updated_at = ${write.at}
              WHERE id = ${domainId} AND workspace_id = ${workspaceId} AND status = 'removing'`),
          ]);
          return "removing";
        }
        if (!(CLAIM_HOLDING_SENDING_DOMAIN_STATUSES as readonly string[]).includes(row.status)) {
          // Both conditional on the status read, so a claim taken meanwhile keeps its job.
          const [, deleted] = await db.batch([
            compile(sql`DELETE FROM provisioning_jobs
              WHERE domain_id = ${domainId} AND workspace_id = ${workspaceId} AND EXISTS (
                SELECT 1 FROM sending_domains
                WHERE id = ${domainId} AND workspace_id = ${workspaceId} AND status = ${row.status})`),
            compile(sql`DELETE FROM sending_domains
              WHERE id = ${domainId} AND workspace_id = ${workspaceId} AND status = ${row.status}
                AND managed_by = 'runtime'`),
          ]);
          if (changed(deleted)) return "deleted";
          continue;
        }
        const wasVerified = row.status === "verified";
        // 1 or 0, which Postgres reads as a boolean where a condition is due.
        const verified = wasVerified ? 1 : 0;
        const still = sql`EXISTS (SELECT 1 FROM sending_domains
          WHERE id = ${domainId} AND workspace_id = ${workspaceId} AND status = ${row.status})`;
        const results = await db.batch([
          // A create whose call may be in flight, or whose outcome was never recorded (ADR 0039).
          compile(sql`UPDATE sending_domains SET last_unknown_create_at = ${write.at}
            WHERE id = ${domainId} AND ${still} AND EXISTS (
              SELECT 1 FROM provisioning_jobs WHERE domain_id = ${domainId} AND kind = 'create_domain'
              AND (lease_owner IS NOT NULL OR attempts > 0 OR unsettled_attempts > 0
                OR first_attempted_at IS NOT NULL))`),
          ...(wasVerified
            ? versionedStatements(workspaceId, write.replicateJobId, write.at, null, still)
            : []),
          compile(sql`DELETE FROM provisioning_jobs WHERE domain_id = ${domainId} AND ${still}`),
          compile(sql`INSERT INTO provisioning_jobs
              (id, workspace_id, domain_id, kind, next_at, version, wait_until)
            SELECT ${write.jobId}, ${workspaceId}, ${domainId}, 'remove_domain',
              ${dialect.integerParameter(write.at)},
              CASE WHEN ${verified}
                THEN (SELECT sender_version FROM workspaces WHERE id = ${workspaceId}) END,
              CASE WHEN ${verified}
                THEN ${dialect.integerParameter(write.replicaWaitUntil)} END
            WHERE ${still}`),
          compile(sql`UPDATE sending_domains SET status = 'removing', removal_reason = 'removed',
              waiting_reason = NULL, dns_warning_since = NULL, dns_warning_mailed_at = NULL,
              updated_at = ${write.at}
            WHERE id = ${domainId} AND workspace_id = ${workspaceId} AND status = ${row.status}`),
        ]);
        if (changed(results.at(-1))) return "removing";
      }
      throw new Error("the sending domain kept changing while its removal started");
    },

    async sendingDomainsOf(workspaceId) {
      const found = await rows<DomainRow & { d_id: string }>(
        sql`SELECT ${DOMAIN_COLUMNS} FROM sending_domains d
          WHERE d.workspace_id = ${workspaceId} ORDER BY d.domain`,
      );
      return found.map(domainOf);
    },

    sendingDomainOf,

    async addSendingDomain(workspaceId, add) {
      const conflict = mailFromConflict(workspaceId, add.domain, add.mailFromDomain);
      // A concurrent add or step makes the conditional write miss; the state is read again and
      // the add decided from it.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const state = await first<{
          provider_region: string | null;
          adds_today: number;
          claim_holding: number;
          unverified: number;
          mail_from_conflict: unknown;
        }>(sql`SELECT w.provider_region,
            CASE WHEN w.sending_domain_adds_day = ${add.day} THEN w.sending_domain_adds ELSE 0 END
              AS adds_today,
            ${claimHoldingCount(workspaceId)} AS claim_holding,
            ${unverifiedCount(workspaceId)} AS unverified,
            EXISTS (${conflict}) AS mail_from_conflict
          FROM workspaces w WHERE w.id = ${workspaceId}`);
        if (state === undefined) return { outcome: "not_found" };
        const existing = await first<DomainRow & { d_id: string }>(
          sql`SELECT ${DOMAIN_COLUMNS} FROM sending_domains d
            WHERE d.workspace_id = ${workspaceId} AND d.domain = ${add.domain}`,
        );
        if (existing?.status === "removing") return { outcome: "removing" };
        if (existing && !restartsOnAdd(existing.status)) {
          return {
            outcome: "unchanged",
            domain: domainOf(existing),
            region: state.provider_region,
          };
        }
        if (isTrue(state.mail_from_conflict)) return { outcome: "mail_from_conflict" };
        const refusal = sendingDomainAddRefusal(
          {
            claimHolding: state.claim_holding,
            unverified: state.unverified,
            addsToday: state.adds_today,
          },
          add.limits,
        );
        if (refusal !== null) return { outcome: refusal };
        // The limits and the MAIL FROM rule again, in the write itself.
        const allowed = sql`${claimHoldingCount(workspaceId)} < ${add.limits.maxClaimHolding}
          AND ${unverifiedCount(workspaceId)} < ${add.limits.maxUnverified}
          AND (SELECT CASE WHEN sending_domain_adds_day = ${add.day} THEN sending_domain_adds ELSE 0 END
            FROM workspaces WHERE id = ${workspaceId})
            < ${add.limits.maxAddsPerDay}
          AND NOT EXISTS (${conflict})`;
        const rowId = existing?.d_id ?? add.id;
        const written = sql`EXISTS (SELECT 1 FROM sending_domains
          WHERE id = ${rowId} AND workspace_id = ${workspaceId} AND ownership_token = ${add.ownershipToken})`;
        const domainWrite =
          existing === undefined
            ? sql`INSERT INTO sending_domains (id, workspace_id, domain, status, managed_by,
                  ownership_token, mail_from_domain, expires_at, created_at, updated_at)
                SELECT ${add.id}, ${workspaceId}, ${add.domain}, 'pending_ownership', 'runtime',
                  ${add.ownershipToken}, ${add.mailFromDomain}, ${dialect.integerParameter(add.expiresAt)},
                  ${dialect.integerParameter(add.at)}, ${dialect.integerParameter(add.at)}
                WHERE ${allowed}
                ON CONFLICT (workspace_id, domain) DO NOTHING`
            : sql`UPDATE sending_domains SET status = 'pending_ownership',
                  ownership_token = ${add.ownershipToken}, mail_from_domain = ${add.mailFromDomain},
                  expires_at = ${add.expiresAt}, failure_reason = NULL, waiting_reason = NULL,
                  claimed_at = NULL, verified_at = NULL, last_checked_at = NULL, record_states = NULL,
                  dkim_missing_checks = 0, dns_warning_since = NULL, dns_warning_mailed_at = NULL,
                  updated_at = ${add.at}
                WHERE id = ${existing.d_id} AND workspace_id = ${workspaceId}
                  AND status = ${existing.status} AND ${allowed}`;
        const results = await db.batch([
          compile(domainWrite),
          compile(sql`INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)
            SELECT ${add.jobId}, ${workspaceId}, ${rowId}, 'check_ownership',
              ${dialect.integerParameter(add.at)}
            WHERE ${written}
            ON CONFLICT (domain_id) DO UPDATE SET id = excluded.id, kind = excluded.kind,
              step = NULL, version = NULL, attempts = 0, unsettled_attempts = 0,
              first_attempted_at = NULL, next_at = excluded.next_at, lease_owner = NULL,
              lease_expires_at = NULL, provider_reason = NULL, wait_until = NULL, alerted_at = NULL`),
          compile(sql`UPDATE workspaces SET
              sending_domain_adds = CASE WHEN sending_domain_adds_day = ${add.day}
                THEN sending_domain_adds + 1 ELSE 1 END,
              sending_domain_adds_day = ${add.day}
            WHERE id = ${workspaceId} AND ${written}`),
          ...regionStatements(workspaceId, add, written),
        ]);
        if (!changed(results[0])) continue;
        // Written: never again, even if a removal took the row since.
        const after = await sendingDomainOf(workspaceId, { id: rowId });
        return after === null ? { outcome: "removing" } : { outcome: "added", ...after };
      }
      throw new Error("the workspace's sending domains kept changing while one was added");
    },

    async sendingDomainCounts(workspaceId, day) {
      const row = await first<{ adds_today: number; claim_holding: number; unverified: number }>(
        sql`SELECT
            CASE WHEN w.sending_domain_adds_day = ${day} THEN w.sending_domain_adds ELSE 0 END
              AS adds_today,
            ${claimHoldingCount(workspaceId)} AS claim_holding,
            ${unverifiedCount(workspaceId)} AS unverified
          FROM workspaces w WHERE w.id = ${workspaceId}`,
      );
      return row === undefined
        ? null
        : {
            addsToday: row.adds_today,
            claimHolding: row.claim_holding,
            unverified: row.unverified,
          };
    },

    async countRefusedAdd(workspaceId, day) {
      await db.batch([
        compile(sql`UPDATE workspaces SET
            sending_domain_adds = CASE WHEN sending_domain_adds_day = ${day}
              THEN sending_domain_adds + 1 ELSE 1 END,
            sending_domain_adds_day = ${day}
          WHERE id = ${workspaceId}`),
      ]);
    },

    async dnsCheckOf(workspaceId, domainId) {
      const row = await first<{
        next_at: number;
        lease_owner: string | null;
        lease_expires_at: number | null;
      }>(
        sql`SELECT next_at, lease_owner, lease_expires_at FROM provisioning_jobs
          WHERE ${dnsCheckJob(workspaceId, domainId)}`,
      );
      if (row === undefined) return null;
      // As claimNextJob reads a lease: one without an end holds nothing.
      const leasedUntil = row.lease_owner === null ? null : row.lease_expires_at;
      return { dueAt: row.next_at, leasedUntil };
    },

    async bringCheckForward(workspaceId, domainId, at) {
      const [moved] = await db.batch([
        compile(sql`UPDATE provisioning_jobs SET next_at = ${at}
          WHERE ${dnsCheckJob(workspaceId, domainId)} AND lease_owner IS NULL AND next_at > ${at}`),
      ]);
      return changed(moved);
    },

    async recordAlert(occurrence, region) {
      // One row per workspace and incident: a later occurrence of the window adds nothing to raise.
      const { incident } = occurrence;
      const firstOfWindow = sql`NOT EXISTS (SELECT 1 FROM provisioning_alerts
        WHERE workspace_id = ${occurrence.workspaceId} AND condition = ${incident.condition}
          AND ${dialect.isNotDistinctFrom(sql`provider`, sql`${incident.provider}`)}
          AND ${dialect.isNotDistinctFrom(sql`provider_reason`, sql`${incident.providerReason}`)}
          AND occurred_at >= ${incident.windowStart}
          AND occurred_at < ${incident.windowStart + ALERT_WINDOW_MS})`;
      await db.batch([
        ...alertStatements([occurrence], firstOfWindow),
        ...regionStatements(
          occurrence.workspaceId,
          { ...region, at: occurrence.at },
          dialect.booleanTrue,
        ),
      ]);
      const row = await first<{ provider_region: string | null }>(
        sql`SELECT provider_region FROM workspaces WHERE id = ${occurrence.workspaceId}`,
      );
      return row?.provider_region ?? null;
    },

    async runtimeDomainOf(workspaceId, domain) {
      const row = await first<DomainRow & { d_id: string }>(
        sql`SELECT ${DOMAIN_COLUMNS} FROM sending_domains d
          WHERE d.workspace_id = ${workspaceId} AND d.domain = ${domain} AND d.managed_by = 'runtime'`,
      );
      return row === undefined ? null : domainOf(row);
    },

    async unraisedAlerts(region, before, limit) {
      const found = await rows<AlertRow>(
        sql`SELECT a.id, a.workspace_id, a.domain_id, a.condition, a.provider, a.provider_reason,
            a.occurred_at
          FROM provisioning_alerts a JOIN workspaces w ON w.id = a.workspace_id
          WHERE a.raised_at IS NULL AND a.occurred_at < ${before} AND w.provider_region = ${region}
          ORDER BY a.occurred_at, a.id LIMIT ${limit}`,
      );
      const stored: StoredProvisioningAlert[] = [];
      const unreadable: number[] = [];
      for (const row of found) {
        if (!(PROVISIONING_ALERT_CONDITIONS as readonly string[]).includes(row.condition)) {
          // Never raised with a condition outside the closed list; dropped so it is not read again.
          logError(`provisioning alert ${row.id} has an unknown condition and is dropped`);
          unreadable.push(row.id);
          continue;
        }
        stored.push({
          id: row.id,
          occurrence: {
            v: 1,
            kind: "provisioning_alert",
            incident: {
              provider: row.provider,
              condition: row.condition as ProvisioningAlertCondition,
              providerReason: row.provider_reason,
              windowStart: alertWindowStart(row.occurred_at),
            },
            workspaceId: row.workspace_id,
            domainId: row.domain_id,
            at: row.occurred_at,
          },
        });
      }
      await markAlertsRaised(unreadable, before);
      return stored;
    },

    markAlertsRaised,

    async claimDnsWarningMail(workspaceId, domainId, at) {
      const [claimed] = await db.batch([
        compile(sql`UPDATE sending_domains SET dns_warning_mailed_at = ${at}
          WHERE id = ${domainId} AND workspace_id = ${workspaceId} AND status = 'verified'
            AND dns_warning_since IS NOT NULL AND dns_warning_mailed_at IS NULL`),
      ]);
      return changed(claimed);
    },

    async releaseDnsWarningMail(workspaceId, domainId, at) {
      await db.batch([
        compile(sql`UPDATE sending_domains SET dns_warning_mailed_at = NULL
          WHERE id = ${domainId} AND workspace_id = ${workspaceId} AND dns_warning_mailed_at = ${at}`),
      ]);
    },
  };
}

/**
 * The domain's DNS check (`dnsCheckOf`, `bringCheckForward`), binding the domain, the workspace,
 * and the two first steps of `check_verification`. Only steps that read DNS alone: a poll or a read
 * at the provider keeps its paced schedule, so verify can never spend the Region's provider calls.
 */
const dnsCheckJob = (workspaceId: string, domainId: string) =>
  sql`domain_id = ${domainId} AND workspace_id = ${workspaceId}
    AND (kind = 'check_ownership'
      OR (kind = 'check_verification' AND (step IS NULL
        OR step IN (${firstVerificationStep(false)}, ${firstVerificationStep(true)}))))`;

/** The conditions on a workspace's sending domains that the claim and the add share. */
function domainConditions(dialect: StoreDialect) {
  return {
    /** The workspace's runtime domains the limits count. */
    claimHoldingCount: (workspaceId: string) =>
      sql`(SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ${workspaceId}
        AND managed_by = 'runtime' AND status IN ${CLAIM_HOLDING})`,
    unverifiedCount: (workspaceId: string) =>
      sql`(SELECT COUNT(*) FROM sending_domains WHERE workspace_id = ${workspaceId}
        AND managed_by = 'runtime' AND status IN ${UNVERIFIED})`,
    /**
     * Whether another workspace holds the claim on the domain of row `row` (ADR 0039, "Ownership
     * first"): the domain itself or its MAIL FROM name (`mailFrom`), a domain whose MAIL FROM name
     * it is, or a verified parent (`parents`, a JSON array). `workspaceId` is the claiming one.
     */
    heldElsewhere: (row: Fragment, workspaceId: string, mailFrom: string, parents: string) =>
      sql`EXISTS (SELECT 1 FROM sending_domains o WHERE o.workspace_id <> ${workspaceId} AND (
        (o.domain IN (${row}.domain, ${mailFrom})
          AND (o.managed_by = 'operator' OR o.status IN ${CLAIM_HOLDING}))
        OR (o.mail_from_domain = ${row}.domain AND o.status IN ${CLAIM_HOLDING})
        OR (o.domain IN (SELECT value FROM ${dialect.jsonTextElements(sql`${parents}`)})
          AND o.status = 'verified')))`,
    /**
     * ADR 0039's MAIL FROM rule within a workspace: the domain is the MAIL FROM name of one of its
     * domains, or its MAIL FROM name is one of its domains.
     */
    mailFromConflict: (workspaceId: string, domain: string, mailFromDomain: string) =>
      sql`SELECT 1 FROM sending_domains
        WHERE workspace_id = ${workspaceId}
          AND (mail_from_domain = ${domain} OR domain = ${mailFromDomain})`,
  };
}

const DOMAIN_COLUMNS = sql`d.id AS d_id, d.domain, d.status, d.managed_by, d.ownership_token,
  d.mail_from_domain, d.removal_reason, d.failure_reason, d.waiting_reason, d.claimed_at,
  d.expires_at, d.verified_at, d.last_checked_at, d.identity_created_at, d.last_unknown_create_at,
  d.dkim_missing_checks, d.dkim_tokens, d.dkim_signing_zone, d.record_states, d.dns_warning_since`;

interface DomainRow {
  d_id: string | null;
  domain: string;
  status: SendingDomainStatus;
  managed_by: SendingDomainManager;
  ownership_token: string | null;
  mail_from_domain: string | null;
  removal_reason: SendingDomainRemovalReason | null;
  failure_reason: string | null;
  waiting_reason: SendingDomainWaitingReason | null;
  claimed_at: number | null;
  expires_at: number | null;
  verified_at: number | null;
  last_checked_at: number | null;
  identity_created_at: number | null;
  last_unknown_create_at: number | null;
  dkim_missing_checks: number;
  dkim_tokens: string | null;
  dkim_signing_zone: string | null;
  record_states: string | null;
  dns_warning_since: number | null;
}

interface ClaimedRow extends DomainRow {
  id: string;
  workspace_id: string;
  domain_id: string | null;
  kind: ProvisioningJobKind;
  step: string | null;
  version: number | null;
  attempts: number;
  unsettled_attempts: number;
  first_attempted_at: number | null;
  wait_until: number | null;
  alerted_at: number | null;
  provider_tenant: string | null;
  provider_region: string;
  sender_version: number;
  replicated_sender_version: number;
  closed_at: number | null;
}

interface AlertRow {
  id: number;
  workspace_id: string;
  domain_id: string | null;
  condition: string;
  provider: string | null;
  provider_reason: string | null;
  occurred_at: number;
}

function domainOf(row: DomainRow & { d_id: string }): ProvisionedDomain {
  return {
    id: row.d_id,
    domain: row.domain,
    status: row.status,
    managedBy: row.managed_by,
    ownershipToken: row.ownership_token,
    mailFromDomain: row.mail_from_domain,
    removalReason: row.removal_reason,
    failureReason: row.failure_reason,
    waitingReason: row.waiting_reason,
    claimedAt: row.claimed_at,
    expiresAt: row.expires_at,
    verifiedAt: row.verified_at,
    lastCheckedAt: row.last_checked_at,
    identityCreatedAt: row.identity_created_at,
    lastUnknownCreateAt: row.last_unknown_create_at,
    dkimMissingChecks: row.dkim_missing_checks,
    dkim:
      row.dkim_tokens === null || row.dkim_signing_zone === null
        ? null
        : {
            tokens: JSON.parse(row.dkim_tokens) as string[],
            signingHostedZone: row.dkim_signing_zone,
          },
    recordStates:
      row.record_states === null ? [] : (JSON.parse(row.record_states) as RecordedDnsState[]),
    dnsWarningSince: row.dns_warning_since,
  };
}
