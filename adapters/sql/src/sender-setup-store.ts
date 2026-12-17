// SPDX-License-Identifier: AGPL-3.0-only
import type { SenderSetupStore } from "@customer-lite/core";
import { sql, type RawBuilder } from "kysely";
import { firstRow, type ControlDatabase, type StatementResult } from "./control-database";
import { CLAIM_HOLDING } from "./sending-domain-statuses";

interface ReplicaRow {
  provider_tenant: string | null;
  provider_region: string | null;
  sender_version: number;
  closed_at: number | null;
}

const changed = (result: StatementResult | undefined) => (result?.changes ?? 0) > 0;

/**
 * The control plane's sender setup (ADR 0034, ADR 0035), one set of statements for D1 and Postgres
 * (ADR 0079, decision 14). Each write is one batch: the change and the increment of the
 * workspace's `sender_version` commit together, and a workspace without a provider Region gets
 * the default one in the same write (ADR 0037). The replica's two reads are one batch too, so its
 * version always matches its domains: on Postgres one SERIALIZABLE transaction (decision 15), whose
 * snapshot a concurrent write cannot change, and on D1 one batch of its single writer. A delayed
 * replica therefore carries an older version than any write that removed one of its domains.
 */
export function createSenderSetupStore(db: ControlDatabase): SenderSetupStore {
  const { compiler, dialect } = db;
  const compile = (statement: RawBuilder<unknown>) => statement.compile(compiler);
  const rows = <R>(statement: RawBuilder<R>) => db.read(statement.compile(compiler));

  /** The version increment, which also records `defaultRegion` for a workspace without a Region (ADR 0037). */
  const bumpVersion = (workspaceId: string, defaultRegion: string | null) =>
    compile(sql`UPDATE workspaces SET sender_version = sender_version + 1,
      provider_region = COALESCE(provider_region, ${defaultRegion}) WHERE id = ${workspaceId}`);

  /** The workspace's purge start, read to say why a write changed nothing. */
  const purgeStartOf = async (workspaceId: string) => {
    const [row] = await rows<{ purge_started_at: number | null }>(
      sql`SELECT purge_started_at FROM workspaces WHERE id = ${workspaceId}`,
    );
    return row;
  };

  return {
    async replicaOf(workspaceId) {
      const [workspace, domains] = await db.batch([
        compile(sql`SELECT provider_tenant, provider_region, sender_version, closed_at
          FROM workspaces WHERE id = ${workspaceId}`),
        compile(sql`SELECT domain FROM sending_domains WHERE workspace_id = ${workspaceId} AND status = 'verified'
          ORDER BY domain`),
      ]);
      const row = firstRow<ReplicaRow>(workspace);
      if (row === undefined) return null;
      return {
        version: row.sender_version,
        providerTenant: row.provider_tenant,
        providerRegion: row.provider_region,
        verifiedDomains: (domains?.rows as { domain: string }[]).map((d) => d.domain),
        workspaceState: row.closed_at === null ? "open" : "closed",
      };
    },

    async listProjects(workspaceId) {
      const found = await rows<{ id: string }>(
        sql`SELECT id FROM projects WHERE workspace_id = ${workspaceId} ORDER BY id`,
      );
      return found.map((r) => ({ workspaceId, projectId: r.id }));
    },

    async listWorkspaceIds() {
      const found = await rows<{ id: string }>(sql`SELECT id FROM workspaces ORDER BY id`);
      return found.map((r) => r.id);
    },

    async putOperatorSendingDomain(workspaceId, domain, write, defaultRegion) {
      // Refused once the purge has started (ADR 0064), and while the workspace has a runtime row
      // of the domain or another workspace's runtime claim holds it (ADR 0039, the claim check's
      // rule over runtime rows): both statements carry the conditions, so a refusal writes
      // nothing, not even the version. The ID is used only for a new row.
      const parents = JSON.stringify(write.parents);
      const allowed = sql`purge_started_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (
          (s.workspace_id = ${workspaceId} AND s.domain = ${domain})
          OR (s.workspace_id <> ${workspaceId} AND (
            (s.domain = ${domain} AND s.status IN ${CLAIM_HOLDING})
            OR (s.mail_from_domain = ${domain} AND s.status IN ${CLAIM_HOLDING})
            OR (s.domain IN (SELECT value FROM ${dialect.jsonTextElements(sql`${parents}`)}) AND s.status = 'verified')))))`;
      const at = dialect.integerParameter(write.at);
      const [bumped] = await db.batch([
        compile(sql`UPDATE workspaces SET sender_version = sender_version + 1,
          provider_region = COALESCE(provider_region, ${defaultRegion}) WHERE id = ${workspaceId} AND ${allowed}`),
        compile(sql`INSERT INTO sending_domains
            (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)
          SELECT ${write.id}, id, ${domain}, ${write.status}, 'operator',
            CASE WHEN ${write.status} = 'verified' THEN ${at} END, ${at}, ${at}
          FROM workspaces WHERE id = ${workspaceId} AND ${allowed}
          ON CONFLICT (workspace_id, domain) DO UPDATE SET
            status = excluded.status,
            verified_at = CASE WHEN excluded.status = 'verified'
              THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,
            updated_at = excluded.updated_at
          WHERE sending_domains.managed_by = 'operator'`),
      ]);
      if (changed(bumped)) return "written";
      const row = await purgeStartOf(workspaceId);
      if (row === undefined) return "not_found";
      return row.purge_started_at !== null ? "purge_started" : "conflict";
    },

    async deleteOperatorSendingDomain(workspaceId, domain, defaultRegion) {
      const [bumped] = await db.batch([
        bumpVersion(workspaceId, defaultRegion),
        compile(sql`DELETE FROM sending_domains
          WHERE workspace_id = ${workspaceId} AND domain = ${domain} AND managed_by = 'operator'`),
      ]);
      return changed(bumped);
    },

    async setProviderTenant(workspaceId, providerTenant, requestedRegion, regions) {
      // One statement: the Region is chosen, checked against the allowlist, and written with
      // the tenant and the version increment, so no concurrent write can come between them.
      const defaultRegion = regions?.defaultRegion ?? null;
      const allowedRegions = regions === null ? null : JSON.stringify(regions.allowedRegions);
      const tenantCleared = sql`${dialect.nullableText(providerTenant)} IS NULL`;
      const region = sql`COALESCE(${requestedRegion}, provider_region, ${defaultRegion})`;
      const [result] = await db.batch([
        compile(sql`UPDATE workspaces SET provider_tenant = ${providerTenant},
            provider_region = ${region},
            sender_version = sender_version + 1
          WHERE id = ${workspaceId} AND (${tenantCleared} OR purge_started_at IS NULL)
            AND (${tenantCleared} OR ${dialect.nullableText(allowedRegions)} IS NULL
              OR ${region} IN (SELECT value FROM ${dialect.jsonTextElements(sql`${allowedRegions}`)}))`),
      ]);
      if (changed(result)) return "written";
      const row = await purgeStartOf(workspaceId);
      if (row === undefined) return "not_found";
      return row.purge_started_at !== null ? "purge_started" : "region_not_allowed";
    },

    async closeWorkspace(workspaceId, closedAt) {
      // One batch: the close and the read of the time it kept commit together.
      const [, closed] = await db.batch([
        compile(sql`UPDATE workspaces SET closed_at = COALESCE(closed_at, ${closedAt}),
          sender_version = sender_version + 1 WHERE id = ${workspaceId}`),
        compile(sql`SELECT closed_at, name FROM workspaces WHERE id = ${workspaceId}`),
      ]);
      const row = firstRow<{ closed_at: number; name: string }>(closed);
      return row === undefined ? null : { closedAt: row.closed_at, name: row.name };
    },

    async reopenWorkspace(workspaceId) {
      // One conditional statement: a purge that started first leaves it changing nothing.
      const [result] = await db.batch([
        compile(sql`UPDATE workspaces SET closed_at = NULL, closure_mailed_at = NULL,
            sender_version = sender_version + 1
          WHERE id = ${workspaceId} AND purge_started_at IS NULL`),
      ]);
      if (changed(result)) return "reopened";
      const exists = await rows(sql`SELECT 1 FROM workspaces WHERE id = ${workspaceId}`);
      return exists.length === 0 ? "not_found" : "purge_started";
    },

    async claimClosureMail(workspaceId) {
      const [result] = await db.batch([
        compile(sql`UPDATE workspaces SET closure_mailed_at = closed_at
          WHERE id = ${workspaceId} AND closed_at IS NOT NULL AND closure_mailed_at IS NULL`),
      ]);
      return changed(result);
    },

    async releaseClosureMail(workspaceId, closedAt) {
      // The claim holds its closure's `closed_at`, so a late release leaves a later closure's.
      await db.batch([
        compile(sql`UPDATE workspaces SET closure_mailed_at = NULL
          WHERE id = ${workspaceId} AND closed_at = ${closedAt} AND closure_mailed_at = ${closedAt}`),
      ]);
    },

    async assignProviderRegion(workspaceId, region) {
      await db.batch([
        compile(sql`UPDATE workspaces SET provider_region = ${region}, sender_version = sender_version + 1
          WHERE id = ${workspaceId} AND provider_region IS NULL`),
      ]);
    },
  };
}
