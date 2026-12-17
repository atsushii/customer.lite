// SPDX-License-Identifier: AGPL-3.0-only
// Project-store records as core sees them. Repositories normalize storage types
// (booleans, timestamps, JSON) to these shapes on every dialect (ADR 0010).
// Timestamps are milliseconds since the Unix epoch.

import type { Attributes } from "./attributes";
import type { WorkflowDefinition } from "./engine/definition";
import type { MessageFacts } from "./messages/facts";
import type { DeliveryStatus, MessageStatus } from "./messages/states";
import type { EngagementClass } from "./tracking/engagement";
import type { MessageEventType, WebhookFrequency } from "./webhooks/event-types";

export type { Attributes, AttributeValue } from "./attributes";

/** Whether a project tracks opens and clicks (ADR 0046), as its store keeps them. */
export interface TrackingSettings {
  opens: boolean;
  clicks: boolean;
}

export interface CustomerRecord {
  id: string;
  email: string | null;
  attributes: Attributes;
  unsubscribedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface EventRecord {
  id: string;
  customerId: string;
  name: string;
  properties: Attributes;
  idempotencyKey: string | null;
  receivedAt: number;
}

export type WorkflowStatus = "draft" | "active" | "stopped";
export type ReentryPolicy = "no-while-active";

export interface WorkflowRecord {
  id: string;
  name: string;
  status: WorkflowStatus;
  /** The last version saved. */
  latestVersion: number;
  /** The version new runs start on; null until the workflow is first activated (ADR 0033). */
  liveVersion: number | null;
  activationEpoch: number;
  reentryPolicy: ReentryPolicy;
  /**
   * The workflow's own tracking (ADR 0046, amendment of 2026-11-23): `false` turns opens or
   * clicks off for every message of the workflow, and `true` follows the project, so it never
   * tracks what the project turned off. Kept outside the versions: a change applies at once.
   */
  tracking: TrackingSettings;
  /**
   * The user's pause (ADR 0044): since when, and who paused it; null while not paused. While
   * paused, its runs advance and its messages wait as `waiting:paused` instead of being claimed.
   * Only a resume clears it: activation, publishing, and stop leave it as it is.
   */
  paused: UserPause | null;
  createdAt: number;
  updatedAt: number;
}

/** One once-trigger occurrence, keyed independently of the workflow version and timezone. */
export const OCCURRENCE_STATES = [
  "scheduled",
  "selecting",
  "sending",
  "completed",
  "superseded",
  "cancelled",
  "missed_window",
  "recipient_cap",
  "failed",
] as const;
export const FAILED_OCCURRENCE_STATES = ["missed_window", "recipient_cap", "failed"] as const;
export interface ScheduleFailure {
  id: string;
  workflowId: string;
  name: string;
  version: number;
  fireAt: number;
  status: (typeof FAILED_OCCURRENCE_STATES)[number];
}
export interface OnceOccurrence {
  id: string;
  workflowId: string;
  version: number;
  activationEpoch: number;
  fireAt: number;
  dueAt: number | null;
  status: (typeof OCCURRENCE_STATES)[number];
  cursor: { at: number; id: string } | null;
  /** Legacy selected IDs or the bounded remainder of one current dispatch chunk. */
  remaining: string[];
  /** A terminal slot whose wake only deletes its remaining recipient chunks. */
  cleanupOnly: boolean;
  selected: number;
  wakeFailures: number;
}

export interface WorkflowVersionRecord {
  workflowId: string;
  version: number;
  definition: WorkflowDefinition;
  /** `definitionHash(definition)`, computed once when the version is saved (ADR 0033). */
  definitionHash: string;
  createdAt: number;
}

export const RUN_STATUSES = ["active", "waiting", "completed", "exited", "failed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface RunRecord {
  id: string;
  workflowId: string;
  version: number;
  activationEpoch: number;
  customerId: string;
  eventId: string | null;
  status: RunStatus;
  reason: string | null;
  currentStepId: string | null;
  /** When the waiting run is due; null unless status is "waiting". */
  wakeAt: number | null;
  wakeFailures: number;
  quarantinedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type { MessageFact, MessageFacts } from "./messages/facts";
export type {
  DeliveryStatus,
  IneligibilityReason,
  MessageReason,
  MessageState,
  MessageStatus,
  UnknownReason,
  WaitingReason,
} from "./messages/states";

/**
 * The workflow of a message whose run was gone when store migration 13 first recorded workflows
 * on messages, with version 0 (ADR 0047). Reports group such messages under none, and views
 * show no workflow; no workflow filter selects them.
 */
export const UNKNOWN_WORKFLOW = "";

/**
 * A message and its send attempt; `state` and `reason` follow ADR 0011 (see
 * ./messages/states), and its first-time facts ADR 0047 (see ./messages/facts).
 */
export type MessageRecord = MessageStatus & {
  id: string;
  runId: string;
  /**
   * The run's workflow and the version it pinned, copied when the message is created so
   * reports group messages without reading runs (ADR 0047). `''` and 0 on a message whose run
   * was gone when store migration 13 first recorded them.
   */
  workflowId: string;
  workflowVersion: number;
  stepId: string;
  customerId: string;
  toAddress: string | null;
  fromAddress: string;
  subject: string;
  body: string;
  attemptId: string | null;
  /** Attempts made, unavailable ones included. */
  attemptCount: number;
  /**
   * Attempts that came back `unavailable`. They do not count toward the retry
   * limit (ADR 0034), while `attemptCount` keeps lengthening the backoff.
   */
  unavailableAttemptCount: number;
  /**
   * When the first attempt was claimed; set once and never changed. Reports place a message
   * in the period of this time, or of `createdAt` when it was never claimed (ADR 0047), so a
   * later claim must not move it.
   */
  firstAttemptedAt: number | null;
  /** When the latest attempt was claimed. */
  attemptedAt: number | null;
  /**
   * The deadline of the current state (claim deadline, lease expiry, unknown
   * window, the Send event window and then the 72-hour deadline of an accepted
   * message without its Send event); null if none.
   */
  deadlineAt: number | null;
  /** A `queued` message cannot be claimed before this time (retry backoff); null if it can be claimed now. */
  notBefore: number | null;
  /**
   * When the message first entered `waiting`, whatever the reason; set once and never reset, so
   * waiting again does not restart its 72 hours (ADR 0044, ADR 0062). Null if it never waited.
   */
  firstWaitingAt: number | null;
  /** `EmailProvider.name` the latest attempt was claimed for; null before the first claim. */
  provider: string | null;
  providerMessageId: string | null;
  /** The provider adapter's code for the latest attempt's outcome (ADR 0034), apart from the closed `reason`. */
  providerReason: string | null;
  /**
   * SHA-256 of the one-click unsubscribe token of the latest attempt (ADR 0036);
   * null for a message never claimed or not on the marketing stream.
   */
  unsubscribeTokenHash: string | null;
  deliveryStatus: DeliveryStatus | null;
  /**
   * Whether the latest recorded attempt was handed to the provider with at least one link rewritten
   * to the tracker (ADR 0055); false for a message never handed over with one. Click rates count
   * only such messages that were also sent.
   */
  trackedClicks: boolean;
  /**
   * Whether the latest recorded attempt was handed to the provider with the open pixel (ADR 0046);
   * false for a message never handed over with it. Open rates count only such messages that were
   * also sent.
   */
  trackedOpens: boolean;
  wakeFailures: number;
  quarantinedAt: number | null;
  createdAt: number;
  updatedAt: number;
} & MessageFacts;

export interface StepLogEntry {
  runId: string;
  stepId: string;
  /** `state` or `state:reason`, for example `skipped:unsubscribed`; a message's outcome is a `MessageOutcome`. */
  outcome: string;
  messageId: string | null;
  at: number;
}

export type LedgerKind = "charge" | "reversal";

/** The stored status of a send approval; `expired` and `superseded` are derived when read (ADR 0033). */
export type StoredSendApprovalStatus = "pending" | "approved" | "declined" | "cancelled";

/**
 * A person's decision to let one sending version go live (ADR 0033). It binds
 * the workflow, the version, the version's definition hash, and the re-entry
 * policy at the time of the request; a decision checks each of them again.
 */
export interface SendApprovalRecord {
  id: string;
  workflowId: string;
  version: number;
  definitionHash: string;
  reentryPolicy: ReentryPolicy;
  status: StoredSendApprovalStatus;
  requestedAt: number;
  expiresAt: number;
  /** The link that decided, and its approver; null while undecided. */
  decidedLinkId: string | null;
  decidedBy: string | null;
  decidedAt: number | null;
}

/**
 * One approver's link to an approval. Only the SHA-256 hash of the link's
 * secret is stored; each mailing replaces it, so an older mail's link stops working.
 */
export interface SendApprovalLinkRecord {
  id: string;
  approvalId: string;
  /** The approver's control-plane ID, or `caller` for `response` delivery; never an address. */
  approverId: string;
  secretHash: string;
  /** When the current secret was handed to the approver; null until its delivery succeeded. */
  mailedAt: number | null;
}

/**
 * A send confirmation token (ADR 0050), stored by the SHA-256 hash of the
 * token, never the token. `requestHash` binds the credential, the action, and
 * the canonical input; `bindingHash` binds those and the values the preview
 * showed, so a commit whose recomputed values differ is refused.
 */
export interface SendConfirmationRecord {
  tokenHash: string;
  requestHash: string;
  bindingHash: string;
  createdAt: number;
  expiresAt: number;
  /** When the commit used it; null while unused. */
  usedAt: number | null;
  /** What a retry of the confirming call is answered from; null until that call succeeded. */
  resultReference: string | null;
}

/**
 * The project store's replica of its workspace's sending setup, kept in the
 * control plane (ADR 0034). `claimSend` reads it so the send path never reads
 * the control plane.
 */
export interface SenderReplica {
  /** The workspace's tenant at the email provider; null when it has none. */
  providerTenant: string | null;
  /**
   * The provider Region of the tenant and the sending domains (ADR 0037); null
   * when none was recorded, which the provider adapter reads as its default Region.
   */
  providerRegion: string | null;
  /** The workspace's verified sending domains, lower case. A `from` on any other domain is not sent. */
  verifiedDomains: readonly string[];
  /**
   * The workspace's state (ADR 0064). A `closed` store does no work of its own: no wake, no
   * delivery or webhook job, no recorded click; it still records unsubscribes and provider events.
   */
  workspaceState: WorkspaceState;
}

/** A workspace's state as its project stores hold it (ADR 0064). */
export type WorkspaceState = "open" | "closed";

/**
 * A replica as the control plane writes it: `version` grows with every
 * control-plane write of the workspace's domains or tenant, so a project store
 * applies only a replica newer than the one it holds (ADR 0035).
 */
export interface VersionedSenderReplica extends SenderReplica {
  version: number;
}

/** The provider Regions an installation sends through (ADR 0037); `defaultRegion` is one of `allowedRegions`. */
export interface ProviderRegions {
  defaultRegion: string;
  allowedRegions: readonly string[];
}

/**
 * A sending domain's status in the control plane, in ADR 0039's lifecycle; only `verified` domains
 * are replicated.
 */
export const SENDING_DOMAIN_STATUSES = [
  "pending_ownership",
  "provisioning",
  "pending_dns",
  "verified",
  "removing",
  "expired",
  "failed",
] as const;
export type SendingDomainStatus = (typeof SENDING_DOMAIN_STATUSES)[number];

/** The prefix of sending-domain IDs (`sdm_…`), their rows' key (ADR 0039). */
export const SENDING_DOMAIN_ID_PREFIX = "sdm";

/** The statuses in which a runtime row holds its domain's claim, one per installation (ADR 0039). */
export const CLAIM_HOLDING_SENDING_DOMAIN_STATUSES = [
  "provisioning",
  "pending_dns",
  "verified",
  "removing",
] as const satisfies readonly SendingDomainStatus[];

/** The claim-holding statuses not yet verified, which `SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE` counts (ADR 0039). */
export const UNVERIFIED_SENDING_DOMAIN_STATUSES = [
  "provisioning",
  "pending_dns",
] as const satisfies readonly (typeof CLAIM_HOLDING_SENDING_DOMAIN_STATUSES)[number][];

/**
 * Who manages a sending domain's row (ADR 0039): the runner provisions, checks, and expires
 * `runtime` rows; the operator endpoints write `operator` rows, which the runner never touches.
 */
export const SENDING_DOMAIN_MANAGERS = ["runtime", "operator"] as const;
export type SendingDomainManager = (typeof SENDING_DOMAIN_MANAGERS)[number];

/** Why a domain is `removing`, which decides where it goes once its identity is deleted (ADR 0039). */
export const SENDING_DOMAIN_REMOVAL_REASONS = ["removed", "expired", "failed", "revoked"] as const;
export type SendingDomainRemovalReason = (typeof SENDING_DOMAIN_REMOVAL_REASONS)[number];

/**
 * Why a `pending_ownership` domain whose TXT record was found is not claimed yet (ADR 0039's
 * 2026-11-28 amendment): sending is held, the workspace has no plan, or taking it would pass the
 * workspace's claim limits (`domain_limit`, the amendment of 2026-11-29 "Claims within the limits").
 * `failureReason` stays for `failed` domains.
 */
export const SENDING_DOMAIN_WAITING_REASONS = ["sending_held", "no_plan", "domain_limit"] as const;
export type SendingDomainWaitingReason = (typeof SENDING_DOMAIN_WAITING_REASONS)[number];

/**
 * The provisioning runner's jobs (ADR 0039 and its amendment of 2026-11-28): the domain jobs, one
 * per domain at a time, and the workspace jobs `tenant` and `replicate`, one of each per workspace.
 */
export const PROVISIONING_JOB_KINDS = [
  "check_ownership",
  "create_domain",
  "set_mail_from",
  "associate",
  "check_verification",
  "check_integrity",
  "remove_domain",
  "tenant",
  "replicate",
] as const;
export type ProvisioningJobKind = (typeof PROVISIONING_JOB_KINDS)[number];

/** The prefix of provisioning job IDs (`pjb_…`). */
export const PROVISIONING_JOB_ID_PREFIX = "pjb";

/**
 * The statuses the operator endpoint `PUT .../sending-domains/:domain` takes (ADR 0035); `pending`
 * is recorded as `pending_dns` (ADR 0039).
 */
export const OPERATOR_SENDING_DOMAIN_STATUSES = ["pending", "verified"] as const;
export type OperatorSendingDomainStatus = (typeof OPERATOR_SENDING_DOMAIN_STATUSES)[number];

/** The status each operator status is recorded as. */
export const OPERATOR_SENDING_DOMAIN_RECORDED_AS = {
  pending: "pending_dns",
  verified: "verified",
} as const satisfies Record<OperatorSendingDomainStatus, SendingDomainStatus>;
export type OperatorRecordedSendingDomainStatus =
  (typeof OPERATOR_SENDING_DOMAIN_RECORDED_AS)[OperatorSendingDomainStatus];

/**
 * The prefix of organization IDs (`org_…`), which workspace IDs never carry, so a store keyed by
 * organization can refuse a workspace ID (ADR 0068).
 */
export const ORGANIZATION_ID_PREFIX = "org";

/** The workspace roles (ADR 0041), least first: an `admin` can do everything a `member` can. */
export const WORKSPACE_ROLES = ["member", "admin"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export interface WorkspaceRecord {
  id: string;
  name: string;
  createdAt: number;
  /**
   * Whether a sending workflow version goes live only after a person approves it (ADR 0033);
   * off by default (ADR 0044, ADR 0060).
   */
  sendApprovalRequired: boolean;
}

/** A project of a workspace, as the workspace's members see it (ADR 0041). */
export interface ProjectRecord {
  id: string;
  createdAt: number;
}

/**
 * A project's API key as its admins see it (ADR 0026, ADR 0041): its stored ID
 * and redacted form, never its secret or hash.
 */
export interface ApiKeyRecord {
  id: string;
  /** A name for people, set when the key was created; null without one. */
  name: string | null;
  /** The key's type prefix, `cl_sk_` for a secret key. */
  prefix: string;
  /** The last four characters of the key. */
  last4: string;
  createdAt: number;
  /** The user who created it; null for a key made before users. */
  createdBy: string | null;
  /** When it was revoked; null while it authenticates. */
  revokedAt: number | null;
  /** When it last authenticated a request, to within `API_KEY_USE_INTERVAL_MS`; null if never. */
  lastUsedAt: number | null;
}

/** A workspace in a user's list of their workspaces: with that user's role in it. */
export interface MemberWorkspaceRecord extends WorkspaceRecord {
  role: WorkspaceRole;
}

/**
 * An organization as its admins see it (ADR 0068): the billing account of its workspaces, which
 * it outlives, so it may have none.
 */
export interface AdminOrganizationRecord {
  id: string;
  /** What its admins call it: its first workspace's name unless renamed. */
  name: string;
  createdAt: number;
  /** Its workspaces, oldest first, including closed ones until they are purged. */
  workspaces: Array<{ id: string; name: string; closed: boolean }>;
}

/** A member of a workspace, as its members see it (ADR 0041). */
export interface MemberRecord {
  userId: string;
  /** As the user signed in with it, in `normalizeEmail`'s form. */
  email: string;
  role: WorkspaceRole;
  /** When the user became a member. */
  createdAt: number;
}

/**
 * A pending invitation to a workspace, as its admins see it (ADR 0070): neither accepted nor
 * revoked, expired or not. Never its token or the token's hash.
 */
export interface InvitationRecord {
  id: string;
  /** The invited address, in `normalizeEmail`'s form. */
  email: string;
  /** The role the invitee gets on accepting. */
  role: WorkspaceRole;
  /** The admin who issued it last; null once that user was deleted. */
  invitedBy: string | null;
  /** When it was last issued: a re-issue moves it. */
  issuedAt: number;
  /** When the link it was last issued with stops working. */
  expiresAt: number;
}

/** A stored secret (ADR 0021): its ciphertext, and its last four characters for display. */
export interface StoredSecret {
  ciphertext: string;
  last4: string;
}

/** The classes of error that can stop a webhook attempt before the receiver answers (ADR 0059). */
export const WEBHOOK_ERROR_CLASSES = [
  "timeout",
  "network",
  "url_refused",
  "secret_unavailable",
] as const;
export type WebhookErrorClass = (typeof WEBHOOK_ERROR_CLASSES)[number];

/**
 * Why a webhook batch last failed (ADR 0059): the receiver's HTTP status, or the class of the
 * error that stopped the attempt, and whether the batch was given up. Never the error's text,
 * the URL, or a body.
 */
export type WebhookFailure = { at: number; givenUp: boolean } & (
  { status: number; errorClass: null } | { status: null; errorClass: WebhookErrorClass }
);

/** A project's webhook endpoint (ADR 0059): where its message events are sent. */
export interface WebhookEndpointRecord {
  id: string;
  name: string;
  /** In the form `readWebhookUrl` gives it. */
  url: string;
  eventTypes: MessageEventType[];
  frequency: WebhookFrequency;
  enabled: boolean;
  /** The secret that signs; only its ciphertext is stored. */
  secret: StoredSecret;
  /**
   * The secrets rotations replaced, the newest first, at most two: each also signs until its
   * own `expiresAt`, 24 hours after it was replaced.
   */
  earlierSecrets: (StoredSecret & { expiresAt: number })[];
  /** The last failed batch; null when none failed, or once a batch succeeds after it. */
  lastFailure: WebhookFailure | null;
  /**
   * When a batch was last given up, or a pending event dropped unsent; null when never. A success
   * does not clear it, so events lost in an outage still show after the receiver recovers.
   */
  lastGivenUpAt: number | null;
  /**
   * When a batch last reached the endpoint, recorded at most once every
   * `WEBHOOK_DELIVERY_RECORD_INTERVAL_MS`; null when none has. A `webhookEndpoints.test` is not a delivery.
   */
  lastDeliveredAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** The `webhookEndpoints.create` call's idempotency key, unique per project; null without one. */
  idempotencyKey: string | null;
}

/**
 * Who made a change (ADR 0044, ADR 0057), by ID only: a project key, a signed-in user, a user's
 * MCP grant with that user, or an approver through their link. It never holds a key, a secret,
 * or an address.
 */
export type PrincipalRef =
  | { kind: "project_key"; id: string }
  | { kind: "user"; id: string }
  | { kind: "grant"; id: string; userId: string }
  | { kind: "approver"; id: string };

/**
 * Who an API caller is, as a change records them: an API action's principal is never an approver,
 * which only a command opened through an approval link records (ADR 0057).
 */
export type CallerPrincipalRef = Exclude<PrincipalRef, { kind: "approver" }>;

/**
 * A pause the user set (ADR 0044), on a workflow or on all sending of a project: since when, and
 * the API caller who set it.
 */
export interface UserPause {
  at: number;
  by: CallerPrincipalRef;
}

/** What a change did (ADR 0057), by kind, with the IDs and values it names. */
export type ChangeDetail =
  | { kind: "version_saved"; workflowId: string; version: number }
  | { kind: "approval_requested"; workflowId: string; version: number; sendApprovalId: string }
  | {
      kind: "activated" | "published";
      workflowId: string;
      /** The live version before; null when none was live. */
      liveVersionBefore: number | null;
      liveVersionAfter: number;
      activationEpoch: number;
      /** The approval that made it live; null when none did. */
      sendApprovalId: string | null;
    }
  | { kind: "approval_declined"; workflowId: string; version: number; sendApprovalId: string }
  /** A cancelled schedule stopped this workflow in its current epoch. */
  | { kind: "stopped"; workflowId: string; activationEpoch: number }
  /** The user paused or resumed a workflow's sending (ADR 0044), in its activation epoch then. */
  | { kind: "paused" | "resumed"; workflowId: string; activationEpoch: number }
  /** The user paused or resumed all sending of the project (ADR 0044): no workflow, no epoch. */
  | { kind: "paused" | "resumed"; workflowId: null; activationEpoch: null }
  | {
      kind: "tracking_changed";
      /** Null for the project's own settings. */
      workflowId: string | null;
      tracking: TrackingSettings;
    }
  /**
   * A webhook endpoint's change (ADR 0059), by its ID and the names of the settings it changed,
   * never their values: a change record keeps no name the user chose (ADR 0057), and a URL is one.
   */
  | {
      kind: "webhook_endpoint_updated";
      webhookEndpointId: string;
      fields: WebhookEndpointSetting[];
    }
  | {
      kind:
        "webhook_endpoint_created" | "webhook_endpoint_deleted" | "webhook_endpoint_secret_rotated";
      webhookEndpointId: string;
    };

/** What an endpoint's caller sets (ADR 0059); the rest is the store's or the secret's. */
export const WEBHOOK_ENDPOINT_SETTINGS = [
  "name",
  "url",
  "eventTypes",
  "frequency",
  "enabled",
] as const;
export type WebhookEndpointSetting = (typeof WEBHOOK_ENDPOINT_SETTINGS)[number];
export type WebhookEndpointSettings = Pick<WebhookEndpointRecord, WebhookEndpointSetting>;

/**
 * One append-only record of a change someone made to what a project does (ADR 0057), written
 * by the transaction that makes the change.
 */
export type ChangeRecord = ChangeDetail & { id: string; createdAt: number; by: PrincipalRef };

/**
 * What a workspace change did (ADR 0057): a change made in the control plane, to a project's API
 * keys or to the workspace's members. It names a key by its ID, prefix, and last four characters,
 * never the key or its hash, and a member by user ID and role, never by address.
 */
export type WorkspaceChangeDetail =
  | {
      kind: "api_key_created" | "api_key_revoked";
      apiKeyId: string;
      prefix: string;
      last4: string;
    }
  | { kind: "member_added" | "member_role_changed"; userId: string; role: WorkspaceRole }
  | { kind: "member_removed"; userId: string }
  | { kind: "send_approval_setting_changed"; required: boolean }
  /** ADR 0070: an invitation sent or sent again, revoked, or accepted (by the invitee). */
  | { kind: "invitation_issued"; invitationId: string; role: WorkspaceRole }
  | { kind: "invitation_revoked"; invitationId: string }
  | { kind: "invitation_accepted"; invitationId: string; userId: string; role: WorkspaceRole };

/**
 * One append-only record of a workspace change (ADR 0057), written in the batch of the write that
 * makes it. Only sessions make them today, so `by` is a user.
 */
export type WorkspaceChangeRecord = WorkspaceChangeDetail & {
  id: string;
  createdAt: number;
  by: PrincipalRef;
};

/**
 * A recorded click, with the index of its link, or a recorded open, which has none (ADR 0046),
 * applied once per event ID: no IP address, user agent, or URL.
 */
export type EngagementRecord = {
  eventId: string;
  messageId: string;
  /** When the tracker answered the click or served the pixel. */
  at: number;
  class: EngagementClass;
  /** The tracker's or the store's reason; null for `direct`. */
  reason: string | null;
  classifierVersion: string;
  /** When the store applied it. */
  recordedAt: number;
} & ({ kind: "click"; linkIndex: number } | { kind: "open"; linkIndex: null });
