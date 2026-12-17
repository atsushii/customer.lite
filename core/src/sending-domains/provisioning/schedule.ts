// SPDX-License-Identifier: AGPL-3.0-only
import { SEND_LEASE_MS } from "../../engine/run";
import type { ProvisioningTags } from "../../ports";

// The provisioning runner's times and limits (ADR 0039, "Pacing, retries, and unknown outcomes",
// and the domain lifecycle), in milliseconds.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** `pending_ownership` expires this long after `sendingDomains.add`, as housekeeping (ADR 0039). */
export const OWNERSHIP_WINDOW_MS = 72 * HOUR;
/** `pending_ownership`: our DNS check of the ownership TXT. */
export const OWNERSHIP_CHECK_MS = 15 * MINUTE;
/** `pending_dns`: our DNS check, until it sees every DKIM and MAIL FROM record. */
export const DNS_CHECK_MS = 15 * MINUTE;
/** `pending_dns`: the provider's window, from the identity's creation (SES: 72 hours). */
export const PROVIDER_WINDOW_MS = 72 * HOUR;
/** The provider is read once this long before its window ends, whatever our DNS check saw. */
export const FINAL_CHECK_BEFORE_MS = 30 * MINUTE;
/** The gaps between `getDomain` polls once our check saw the records: at 1, 5, 15, and 30 minutes, then hourly. */
const POLL_GAPS_MS = [1 * MINUTE, 4 * MINUTE, 10 * MINUTE, 15 * MINUTE];
const POLL_GAP_AFTER_MS = HOUR;
/** A verified runtime domain's integrity read. */
export const INTEGRITY_CHECK_MS = DAY;
/** How long the integrity read waits to read an identity it found gone again, before revoking it. */
export const INTEGRITY_CONFIRM_MS = HOUR;
/** `remove_domain` of a domain that left `verified` waits this long for the replicas at most… */
export const REPLICA_WAIT_MS = HOUR;
/** …and then one delivery lease longer, so a message claimed just before the replica changed can finish. */
export const DELIVERY_LEASE_MS = SEND_LEASE_MS;
/** How often `remove_domain` looks again at a domain it waits for. */
export const REPLICA_RECHECK_MS = MINUTE;
/** A `not_found` this soon after an unknown create is looked at again, so a late create keeps its claim. */
export const UNKNOWN_CREATE_SETTLE_MS = 15 * MINUTE;

/** How long a tick holds a job: longer than a provider call (10 s) and a DNS check together. */
export const JOB_LEASE_MS = 2 * MINUTE;
/** Retries that do not count as attempts. */
export const THROTTLED_RETRY_MS = 30_000;
export const UNAVAILABLE_RETRY_MS = 10 * MINUTE;
/** An `unavailable` job fails this long after its first attempt. */
export const UNAVAILABLE_FOR_MS = DAY;
/** A job fails after this many attempts that were not `throttled` or `unavailable`. */
export const MAX_ATTEMPTS = 10;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = HOUR;
/** The widest pacing interval throttling makes. */
export const MAX_INTERVAL_MS = MINUTE;
/** `replicate` raises its alert after this many runs that left a store behind. */
export const REPLICATION_RUNS_BEFORE_ALERT = 5;
/** `remove_domain` raises its alert once this long, while it keeps retrying. */
export const RETRYING_ALERT_EVERY_MS = DAY;
/** An outbox row not raised by the tick that wrote it is raised again after this long. */
export const ALERT_RETRY_AFTER_MS = MINUTE;
/** Outbox rows raised again per tick at most. */
export const ALERT_DRAIN_LIMIT = 50;
/** Jobs one tick runs at most; it stops after its first provider call. */
export const MAX_JOBS_PER_TICK = 10;
/** `PROVISIONING_INTERVAL_MS` when unset (ADR 0039). */
export const DEFAULT_PROVISIONING_INTERVAL_MS = 1000;

/** The delay before attempt `attempts + 1`: doubling from 30 seconds, at most an hour. */
export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

/** When the next poll after `polls` polls is due, never past the final check. */
export function nextPollAt(now: number, polls: number, finalCheckAt: number): number {
  const gap = POLL_GAPS_MS[polls] ?? POLL_GAP_AFTER_MS;
  return Math.min(now + gap, Math.max(now, finalCheckAt));
}

/** The tag keys on every tenant and identity the runner creates; both values are IDs (ADR 0039). */
export const ENVIRONMENT_TAG = "customer-lite:environment";
export const WORKSPACE_TAG = "customer-lite:workspace";

export function provisioningTags(environment: string, workspaceId: string): ProvisioningTags {
  return { [ENVIRONMENT_TAG]: environment, [WORKSPACE_TAG]: workspaceId };
}

/** Whether `tags` carry this installation's environment and this workspace (ADR 0039, adoption). */
export function taggedFor(tags: ProvisioningTags, environment: string, workspaceId: string) {
  return tags[ENVIRONMENT_TAG] === environment && tags[WORKSPACE_TAG] === workspaceId;
}

const TENANT_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The workspace's provider tenant, `<TENANT_PREFIX>-<workspace id>` or the ID alone (ADR 0039,
 * "Tenant naming"); null when it does not fit the provider's rule.
 */
export function tenantNameOf(tenantPrefix: string | null, workspaceId: string): string | null {
  const name = tenantPrefix === null ? workspaceId : `${tenantPrefix}-${workspaceId}`;
  return TENANT_NAME.test(name) ? name : null;
}

/** The parent domains of a normalized domain, nearest first, on whole labels (ADR 0039's amendment). */
export function parentDomainsOf(domain: string): string[] {
  const labels = domain.split(".");
  return labels.slice(1).map((_, i) => labels.slice(i + 1).join("."));
}

/** The MAIL FROM label recorded on a domain row, `<label>.<domain>`. */
export function mailFromLabelOf(domain: string, mailFromDomain: string): string {
  return mailFromDomain.slice(0, mailFromDomain.length - domain.length - 1);
}
