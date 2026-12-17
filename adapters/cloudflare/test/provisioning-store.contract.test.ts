// SPDX-License-Identifier: AGPL-3.0-only
import { describeProvisioningStore, type StoredJob } from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { createD1ProvisioningStore } from "../src/index";

// The D1 ProvisioningStore against the shared contract (ADR 0039), on migrations 0024 and 0028.

const db = env.CONTROL_DB;
const hex = () => crypto.randomUUID().replaceAll("-", "");

describeProvisioningStore("D1", () => ({
  store: createD1ProvisioningStore(db),
  async seedWorkspace({ region, providerTenant, closed }) {
    const id = `wsp_${hex()}`;
    await db
      .prepare(
        `INSERT INTO workspaces (id, created_at, provider_region, provider_tenant, closed_at)
         VALUES (?, 0, ?, ?, ?)`,
      )
      .bind(id, region, providerTenant ?? null, closed === true ? 1 : null)
      .run();
    return id;
  },
  async seedDomain(workspaceId, row) {
    const id = `sdm_${hex()}`;
    const runtime = (row.managedBy ?? "runtime") === "runtime";
    await db
      .prepare(
        `INSERT INTO sending_domains
           (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
            removal_reason, identity_created_at, expires_at, last_checked_at, record_states)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        workspaceId,
        row.domain,
        row.status,
        runtime ? "runtime" : "operator",
        runtime ? hex() : null,
        runtime ? `bounce.${row.domain}` : null,
        row.removalReason ?? (row.status === "removing" ? "removed" : null),
        row.identityCreatedAt ?? null,
        row.expiresAt ?? null,
        row.lastCheckedAt ?? null,
        row.recordStates === undefined ? null : JSON.stringify(row.recordStates),
      )
      .run();
    return id;
  },
  async seedJob(workspaceId, job) {
    const id = `pjb_${hex()}`;
    await db
      .prepare(
        `INSERT INTO provisioning_jobs
           (id, workspace_id, domain_id, kind, step, version, attempts, next_at, lease_owner,
            lease_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        workspaceId,
        job.domainId ?? null,
        job.kind,
        job.step ?? null,
        job.version ?? null,
        job.attempts ?? 0,
        job.nextAt,
        job.leaseOwner ?? null,
        job.leaseExpiresAt ?? null,
      )
      .run();
    return id;
  },
  async jobsOf(workspaceId) {
    const { results } = await db
      .prepare(
        `SELECT id, kind, domain_id AS domainId, step, version, next_at AS nextAt, attempts,
                first_attempted_at AS firstAttemptedAt, lease_owner AS leaseOwner,
                provider_reason AS providerReason, wait_until AS waitUntil
         FROM provisioning_jobs WHERE workspace_id = ? ORDER BY next_at, id`,
      )
      .bind(workspaceId)
      .all<StoredJob>();
    return results;
  },
  async workspaceOf(workspaceId) {
    const row = await db
      .prepare(
        `SELECT sender_version AS senderVersion,
                replicated_sender_version AS replicatedSenderVersion,
                provider_tenant AS providerTenant
         FROM workspaces WHERE id = ?`,
      )
      .bind(workspaceId)
      .first<{
        senderVersion: number;
        replicatedSenderVersion: number;
        providerTenant: string | null;
      }>();
    if (row === null) throw new Error("no such workspace");
    return row;
  },
  async alertsOf(workspaceId) {
    const { results } = await db
      .prepare(
        `SELECT id, condition, raised_at AS raisedAt FROM provisioning_alerts
         WHERE workspace_id = ? ORDER BY id`,
      )
      .bind(workspaceId)
      .all<{ id: number; condition: string; raisedAt: number | null }>();
    return results;
  },
  async seedAlert(workspaceId, condition, occurredAt) {
    const row = await db
      .prepare(
        `INSERT INTO provisioning_alerts (workspace_id, condition, occurred_at, provider)
         VALUES (?, ?, ?, 'fake') RETURNING id`,
      )
      .bind(workspaceId, condition, occurredAt)
      .first<{ id: number }>();
    if (row === null) throw new Error("no alert written");
    return row.id;
  },
}));
