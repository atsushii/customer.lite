// SPDX-License-Identifier: AGPL-3.0-only
// The operational alerting extension point (docs/architecture.md, ADR 0038):
// what an operator is alerted to, and the port that raises it. Core writes each
// occurrence to the project store's outbox in the transaction that records the
// outcome; the drain of the store's wake hands committed occurrences to the port.
// Provisioning occurrences (ADR 0039) take the same path through the control
// plane's outbox, naming a workspace and a sending domain instead of a project and a message.

/**
 * What an occurrence reports, named as the message outcome that raises it
 * (`state:reason`, the step-log vocabulary), except three that are no message
 * state: `accepted:send_event_missing`, an accepted message whose Send event did
 * not arrive within SEND_EVENT_WINDOW_MS; `accepted:late`, a Send event that
 * arrived after 72 hours, so a message recorded as not sent was sent (ADR 0012);
 * and `bounced:account_suppression_list`,
 * a message the provider bounced from the suppression list its whole account
 * shares, which means the provider's suppression is misconfigured (ADR 0034).
 */
export const ALERT_CONDITIONS = [
  "queued:provider_unavailable",
  "failed:provider_unavailable",
  "failed:provider_rejected",
  "failed:retries_exhausted",
  "failed:outcome_unknown",
  "unknown:provider",
  "unknown:adapter_error",
  "unknown:lease_expired",
  "accepted:send_event_missing",
  "accepted:late",
  "bounced:account_suppression_list",
] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];

/**
 * What a provisioning occurrence reports (ADR 0039), its own closed list of
 * `provisioning:<job kind>:<outcome>` values; the prefix keeps it apart from every message
 * condition. The job kinds are the runner's; `screening` is the abuse screen of
 * `sendingDomains.add`, which fails closed with an alert. The outcomes:
 * - `failed`: the job failed (for `tenant`, failing the domains waiting on it);
 * - `domain_in_use`: a claim, or an adoption after `already_exists`, found the domain another's;
 * - `identity_reads_refused`: an adoption read and a read of the installation's own identity were both
 *   refused, so the credential reads no identity (a misdeployed policy, or a wrong probe identity);
 *   nothing is concluded;
 * - `overlap`: a claim taken, or a domain verified, while another workspace claims its parent or a subdomain;
 * - `revoked`: SES reports the identity `FAILED` or gone, and the domain is removed;
 * - `changed`: the integrity read found a changed tag or a MAIL FROM it did not set;
 * - `dkim_missing`: our DNS check found the DKIM records missing three days in a row;
 * - `mail_from_failed`: the integrity read found the MAIL FROM `FAILED`, so the domain is back in `pending_dns`;
 * - `retrying`: `remove_domain` still retrying, once a day;
 * - `replication_late`: `remove_domain` went on before every store had the replica without the domain;
 * - `remove_domain:domain_in_use`: the identity it was to delete is tagged for another workspace or
 *   installation, so it was left as it is and the claim released;
 * - `behind`: `replicate` left a store behind after 5 runs;
 * - `runner:error`: a job's step threw 10 times in a row (a store error, or a bug), so it is not
 *   moving; it keeps retrying with backoff, and nothing is concluded at the provider.
 */
export const PROVISIONING_ALERT_CONDITIONS = [
  "provisioning:check_ownership:domain_in_use",
  "provisioning:check_ownership:overlap",
  "provisioning:tenant:failed",
  "provisioning:create_domain:failed",
  "provisioning:create_domain:domain_in_use",
  "provisioning:create_domain:identity_reads_refused",
  "provisioning:set_mail_from:failed",
  "provisioning:associate:failed",
  "provisioning:check_verification:failed",
  "provisioning:check_verification:overlap",
  "provisioning:check_integrity:revoked",
  "provisioning:check_integrity:changed",
  "provisioning:check_integrity:dkim_missing",
  "provisioning:check_integrity:mail_from_failed",
  "provisioning:check_integrity:failed",
  "provisioning:remove_domain:retrying",
  "provisioning:remove_domain:replication_late",
  "provisioning:remove_domain:domain_in_use",
  "provisioning:replicate:behind",
  "provisioning:screening:failed",
  "provisioning:runner:error",
] as const;
export type ProvisioningAlertCondition = (typeof PROVISIONING_ALERT_CONDITIONS)[number];

/** Occurrences of one incident within this long share its key; a longer incident raises one alert per window. */
export const ALERT_WINDOW_MS = 60 * 60 * 1000;

/**
 * What makes occurrences the same incident. It holds no project or workspace,
 * so one account-wide provider failure seen by many projects is one incident.
 * `C` is the kind of condition: a message's, or a provisioning job's.
 */
export interface AlertIncidentKey<C extends string = AlertCondition> {
  /**
   * `EmailProvider.name` of the attempt, the selected provider even when no
   * call was made (a refused send); null for an attempt claimed before
   * providers were recorded. A provisioning occurrence names its
   * `ProviderProvisioning` implementation, or null for one made without
   * a provider (`provisioning:screening:failed`).
   */
  provider: string | null;
  condition: C;
  /**
   * The adapter's code for the outcome (ADR 0034), or null when it gave none.
   * Two are made without a provider call: `provider_tenant_missing` by the
   * delivery consumer (cloud mode, no provider tenant) and `fake_in_cloud_mode`
   * by the cloud-mode fake provider of the Cloudflare composition root.
   */
  providerReason: string | null;
  /** The start of the ALERT_WINDOW_MS window the occurrence falls in, in milliseconds since the epoch. */
  windowStart: number;
}

/**
 * One message's part in an incident, as the outbox carries it. It holds IDs and
 * codes only: no address, content, or provider text (ADR 0032).
 */
export interface AlertOccurrence {
  v: 1;
  kind: "alert";
  incident: AlertIncidentKey;
  workspaceId: string;
  projectId: string;
  messageId: string;
  at: number;
}

/**
 * One workspace's part in a provisioning incident (ADR 0039), as the control plane's outbox
 * `provisioning_alerts` carries it: the workspace and, for a domain's job, the sending domain,
 * by ID. It holds IDs and codes only: no domain name, ARN, or provider text (ADR 0032). Build it
 * with `provisioningAlertOccurrence`.
 */
export interface ProvisioningAlertOccurrence {
  v: 1;
  kind: "provisioning_alert";
  incident: AlertIncidentKey<ProvisioningAlertCondition>;
  workspaceId: string;
  /** The `sdm_` ID of the domain whose job it is, or null for a job of the workspace. */
  domainId: string | null;
  at: number;
}

/**
 * Raises operator alerts. Deduplication by incident is the implementation's:
 * each occurrence is handed over at least once, and every project's
 * occurrences of one incident carry the same key.
 */
export interface OperatorAlerts {
  /**
   * Called from the store's wake after commit, outside any transaction, and
   * never while a command waits. One raise carries the occurrences of one
   * project, the store's own, so an implementation may take an occurrence's
   * project as the outbox that keeps it. A rejection keeps the occurrences in
   * the outbox, and a later wake hands them over again.
   */
  raise(occurrences: readonly AlertOccurrence[]): Promise<void>;
  /**
   * Called by the provisioning runner after the commit that wrote the occurrences to the control
   * plane's outbox, outside any transaction. A rejection keeps them in the outbox, and the runner
   * hands them over again. They share incidents with each other, never with message occurrences.
   */
  raiseProvisioning(occurrences: readonly ProvisioningAlertOccurrence[]): Promise<void>;
  /**
   * Deletes what the implementation keeps that names this workspace, at its purge (ADR 0064,
   * ADR 0039), as `forgetProjects` does for its projects. Repeating it changes nothing; a
   * rejection stops the purge, which the operator runs again.
   */
  forgetWorkspace(workspaceId: string): Promise<void>;
  /**
   * Deletes what the implementation keeps that names these projects, at their workspace's purge
   * (ADR 0064), before the control plane forgets them. Repeating it changes nothing; a rejection
   * stops the purge, which the operator runs again.
   */
  forgetProjects(projectIds: readonly string[]): Promise<void>;
}

/** The default: raises nothing and keeps nothing. */
export const noOperatorAlerts: OperatorAlerts = {
  async raise() {},
  async raiseProvisioning() {},
  async forgetProjects() {},
  async forgetWorkspace() {},
};

/** The incident key as one string, equal for equal keys, for implementations to deduplicate by. */
export function incidentId(
  key: AlertIncidentKey<AlertCondition | ProvisioningAlertCondition>,
): string {
  return JSON.stringify([key.provider, key.condition, key.providerReason, key.windowStart]);
}

/** The start of the ALERT_WINDOW_MS window that `at` falls in. */
export function alertWindowStart(at: number): number {
  return at - (at % ALERT_WINDOW_MS);
}

/** The shape of an adapter's code (ADR 0034). Anything else is never copied into an alert (ADR 0032). */
const PROVIDER_CODE = /^[a-z0-9_]{1,64}$/;

/** `reason` as an alert carries it: an adapter's code or null, and `invalid_provider_reason` in place of anything else. */
export function alertProviderReason(reason: string | null): string | null {
  return reason === null || PROVIDER_CODE.test(reason) ? reason : "invalid_provider_reason";
}

/**
 * A provisioning occurrence at `at`: its incident in the ADR 0038 window of `at`, and the
 * provider's code kept only if it is one (`alertProviderReason`), so the outbox row never holds
 * provider text.
 */
export function provisioningAlertOccurrence(input: {
  provider: string | null;
  condition: ProvisioningAlertCondition;
  providerReason: string | null;
  workspaceId: string;
  domainId: string | null;
  at: number;
}): ProvisioningAlertOccurrence {
  return {
    v: 1,
    kind: "provisioning_alert",
    incident: {
      provider: input.provider,
      condition: input.condition,
      providerReason: alertProviderReason(input.providerReason),
      windowStart: alertWindowStart(input.at),
    },
    workspaceId: input.workspaceId,
    domainId: input.domainId,
    at: input.at,
  };
}
