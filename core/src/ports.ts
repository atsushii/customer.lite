// SPDX-License-Identifier: AGPL-3.0-only
// Platform-neutral ports (ADR 0009). Adapters implement them per target.

import type { SavedAudience } from "./audiences/conditions";
import type { ApiScope } from "./auth/api-scopes";
import type { ActorScope, OrganizationScope, ProjectScope, WorkspaceScope } from "./auth/scope";
import type { OrganizationAllowanceSources } from "./budget/allowance";
import type { WorkflowDefinition } from "./engine/definition";
import type { AlertOccurrence, ProvisioningAlertOccurrence } from "./extensions/operator-alerts";
import type { MessageListQuery, MessageListRead } from "./messages/list";
import type { WaitingReason } from "./messages/states";
import type { RunListQuery, RunListRead } from "./runs/list";
import type { SendingDomainCounts, SendingDomainLimits } from "./sending-domains/limits";
import type { PagePosition, PageRead } from "./page";
import type { MessageCount, MessageCountQuery } from "./reports/message-counts";
import type { MessageEvent, WebhookBatchJob } from "./webhooks/batch";
import type { TrackingJob } from "./tracking/engagement";
import type {
  FirstRun,
  RunCount,
  StepEnd,
  StepReach,
  WorkflowReportQuery,
} from "./reports/workflow-report";
import type {
  AdminOrganizationRecord,
  ApiKeyRecord,
  ChangeRecord,
  CustomerRecord,
  EngagementRecord,
  EventRecord,
  InvitationRecord,
  LedgerKind,
  MemberRecord,
  MemberWorkspaceRecord,
  MessageRecord,
  ProjectRecord,
  ProviderRegions,
  RunRecord,
  SendApprovalLinkRecord,
  SendApprovalRecord,
  SendConfirmationRecord,
  OperatorRecordedSendingDomainStatus,
  ProvisioningJobKind,
  SendingDomainManager,
  SendingDomainRemovalReason,
  SendingDomainStatus,
  SendingDomainWaitingReason,
  StepLogEntry,
  UserPause,
  VersionedSenderReplica,
  WorkflowRecord,
  WorkflowVersionRecord,
  WorkspaceChangeRecord,
  WorkspaceRecord,
  WorkspaceRole,
  TrackingSettings,
  WebhookEndpointRecord,
} from "./records";

export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
}

export interface IdGenerator {
  /** A new unique ID with the given prefix, for example `att_…`. */
  next(prefix: string): string;
  /** 256 random bits, base64url-encoded without padding, for a one-time secret (ADR 0033). */
  secret(): string;
}

/**
 * The keys stored secrets are encrypted with (ADR 0021): `SECRET_KEK_<kid>`, 32 bytes each. Every
 * key still set decrypts what it encrypted; `encryptingKid` (`SECRET_KEK_ID`) encrypts new ones.
 */
export interface SecretProvider {
  readonly encryptingKid: string;
  /** The key of `kid`, or null when no key is set under it. */
  getKey(kid: string): Promise<Uint8Array | null>;
}

/**
 * The additional data a stored secret is bound to (ADR 0021): its project, what it is for, and
 * the record that holds it, so its ciphertext cannot be moved to another project or record.
 */
export interface SecretBinding {
  projectId: string;
  purpose: string;
  recordId: string;
}

/** Why a ciphertext did not decrypt: its kid's key is not set, or it is not one this binding and key made. */
export type SecretDecryptFailure = "key_unavailable" | "invalid";

/**
 * Encrypts stored secrets with AES-256-GCM (ADR 0021). A ciphertext starts with the kid of the
 * key that made it, so a key ring decrypts it while that key is set.
 */
export interface SecretCipher {
  encrypt(plaintext: string, binding: SecretBinding): Promise<string>;
  decrypt(
    ciphertext: string,
    binding: SecretBinding,
  ): Promise<{ ok: true; plaintext: string } | { ok: false; reason: SecretDecryptFailure }>;
}

/** Keyed signing (ADR 0009, ADR 0059): HMAC-SHA256 of `message` under `key`, 32 bytes. */
export interface Signer {
  hmacSha256(key: Uint8Array, message: Uint8Array): Promise<Uint8Array>;
}

/**
 * What stopped an outbound request before the receiver answered (ADR 0059). `network`: the
 * request failed on its way (DNS, TLS, or the connection), perhaps after the receiver got it;
 * `url_refused`: nothing was sent.
 */
export type OutboundHttpErrorClass = "timeout" | "network" | "url_refused";

/**
 * The outcome of one outbound request: the receiver's HTTP status, whatever it is, or the class
 * of the error that stopped the request. An answer the platform gives in the receiver's place,
 * such as Cloudflare's 530 for a host it cannot resolve, is `network`. Never the error's text,
 * the URL, or a body.
 */
export type OutboundHttpResult =
  { status: number; errorClass: null } | { status: null; errorClass: OutboundHttpErrorClass };

/**
 * Posts to the user's own HTTPS endpoints (ADR 0009, ADR 0059). Each request is one attempt,
 * never retried. It checks the URL with `readWebhookUrl` before every attempt (`url_refused`
 * when refused, with nothing sent), never follows a redirect, which answers its 3xx status, and
 * gives up after a timeout (`timeout`). The response body is never read. It never throws.
 */
export interface OutboundHttp {
  post(request: {
    url: string;
    headers: Readonly<Record<string, string>>;
    body: string;
  }): Promise<OutboundHttpResult>;
}

/**
 * The DNS record types the control plane checks (ADR 0039), and `A`, asked for at a name whose
 * record is missing to tell a record proxied by the DNS host apart.
 */
export type DnsRecordType = "TXT" | "CNAME" | "MX" | "A";

/**
 * What one DNS lookup found (ADR 0039). `found` holds the records of the type asked for, in the
 * resolver's order: for `TXT` the text of each record with its character strings joined, for
 * `CNAME` each target name as the resolver wrote it (any case, perhaps with a trailing dot), for
 * `MX` each exchange name written the same way, without its preference, for `A` each address
 * owned by the name itself. `throughCname` is true when a TXT answer was reached through a CNAME,
 * so the records are owned by another name; it is always false for `CNAME`, `MX`, and `A`, which
 * never follow one.
 * `none` is NXDOMAIN or a name without records of that type (NODATA); `unavailable` is anything
 * that is not an answer (a resolver error, SERVFAIL, a timeout, or a response it cannot read).
 */
export type DnsLookup =
  | { outcome: "found"; values: readonly string[]; throughCname: boolean }
  | { outcome: "none" }
  | { outcome: "unavailable" };

/**
 * Looks up public DNS records (ADR 0039, ADR 0024): one query per call, never retried. It never
 * throws for a DNS answer or a resolver failure, and never logs the name, which is personal data
 * (ADR 0032).
 */
export interface DnsResolver {
  lookup(name: string, type: DnsRecordType): Promise<DnsLookup>;
}

/**
 * Why a record is asked for: ownership while `pending_ownership`, DKIM to verify, the custom
 * MAIL FROM's MX and SPF TXT, which it requires, and DMARC recommended.
 */
export type DnsRecordPurpose = "ownership" | "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";

/** A record as the user is asked to publish it (ADR 0039, "Records shown to the user"). */
export interface ExpectedDnsRecord {
  purpose: DnsRecordPurpose;
  type: DnsRecordType;
  name: string;
  value: string;
}

/**
 * What our DNS check saw of a record; `unchecked` when the resolver gave no answer. `proxied`: the
 * record is missing and its name answers addresses instead, as a record the DNS host proxies
 * does (Cloudflare's orange cloud), so the user is told to set it to DNS only (ADR 0039's
 * amendment of 2026-11-29). DMARC is never `proxied`.
 */
export type DnsRecordState = "present" | "missing" | "mismatch" | "proxied" | "unchecked";

export interface ObservedDnsRecord extends ExpectedDnsRecord {
  state: DnsRecordState;
}

/**
 * Observes each expected record, in order, and never throws (ADR 0039). The runner and the
 * actions depend on this rather than on `DnsResolver`, so that `DNS_RESOLVER=fake` can answer
 * every record the control plane expects as present: a resolver cannot know a workspace's random
 * token, while a check is given it. `checkDnsRecordsWith` is the check over a real resolver,
 * which stays a plain lookup.
 */
export type DnsRecordCheck = (
  expected: readonly ExpectedDnsRecord[],
) => Promise<ObservedDnsRecord[]>;

/** A delivery queue job carries IDs only, no personal data, and a payload version. */
export interface DeliveryJob {
  v: 1;
  kind: "deliver";
  workspaceId: string;
  projectId: string;
  messageId: string;
}

/** What the outbox carries: a delivery job for the queue, or an alert occurrence for `OperatorAlerts`. */
export type OutboxEntry = DeliveryJob | AlertOccurrence;

/**
 * A lease grant as a project store keeps it (ADR 0013): what it lends, until when, and its source,
 * which every reservation from it settles against.
 */
export type InstalledLease = Pick<LeaseGrant, "grantId" | "amount" | "expiresAt" | "source">;

/** One send attempt of a message, which holds at most one reservation. */
export interface SendAttemptRef {
  messageId: string;
  attemptId: string;
}

/** How a send attempt's reservation settles (ADR 0013, ADR 0063). */
export type ReservationSettlement = "release" | "consume" | "return";

/** The states of a reservation (ADR 0013). Only `held` and `consumed` count against their lease. */
export type ReservationState = "held" | "consumed" | "released" | "returned";

/** A settlement as the store writes it: the reservation's new state and its lease's changes. */
export interface ReservationChange {
  state: ReservationState;
  reserved: number;
  consumed: number;
}

/**
 * The release of a store's `waiting:plan_limit` messages (ADR 0013): `pending` once units are
 * there again (the budget's wake, a lease installed, a unit freed), when the store's wake releases
 * one batch; `released` once it has, until a claim gets past the budget, which makes it `pending`
 * again for the next batch; `idle` once a claim finds the budget exhausted again.
 */
export type PlanLimitedRelease = "idle" | "pending" | "released";

/** A project store's state of its requests to the send budget (ADR 0013). */
export interface SendBudgetState {
  /** The lease request in flight, so a retried or concurrent request returns the same grant. */
  pendingLeaseKey: string | null;
  /** The pending key when the budget answered it `exhausted`, until a lease is installed. */
  exhaustedLeaseKey: string | null;
  planLimitedRelease: PlanLimitedRelease;
  /** When the store's wake last asked the budget again on its own (`dueBudgetCheck`). */
  checkedAt: number | null;
}

/** An expired lease's consumed count, as a project store reports it to `WorkspaceBudget`. */
export interface LeaseReport {
  grantId: string;
  consumed: number;
}

/**
 * Project-scoped repositories. Every method reads or writes only the project the
 * transaction was opened for; no method takes a project ID.
 */
export interface ProjectTx {
  audiences: {
    get(id: string): Promise<(SavedAudience & { fingerprint: string }) | null>;
    named(name: string): Promise<boolean>;
    insert(record: SavedAudience & { fingerprint: string }): Promise<void>;
    list(after: PagePosition | null, limit: number): Promise<SavedAudience[]>;
    customerKey(id: string): Promise<string | null>;
    observe(names: string[], since: number): Promise<boolean>;
    observedSince(name: string): Promise<number | null>;
    lastEvent(id: string, name: string): Promise<number | null>;
  };
  occurrences: {
    get(id: string): Promise<import("./records").OnceOccurrence | null>;
    put(occurrence: import("./records").OnceOccurrence): Promise<void>;
    listDue(at: number, limit: number): Promise<string[]>;
    listFailures(
      after: PagePosition | null,
      limit: number,
    ): Promise<import("./records").ScheduleFailure[]>;
    /** Append one page of eligible recipients at its stable selection position. */
    addChunk(id: string, position: number, recipients: string[]): Promise<void>;
    /** Remove and return the earliest chunk in the same transaction as dispatch. */
    takeChunk(id: string): Promise<string[]>;
    /** Delete at most limit whole chunks. A full batch calls for another sweep. */
    discardChunks(id: string, limit: number): Promise<boolean>;
    cancelPending(workflowId: string, keepId: string | null, now: number): Promise<void>;
  };
  customers: {
    get(id: string): Promise<CustomerRecord | null>;
    put(customer: CustomerRecord): Promise<void>;
    /** The newest created customers first (ties by ID, descending), after `after`, at most `limit`. */
    list(page: {
      limit: number;
      after: PagePosition | null;
      createdBy?: number;
    }): Promise<CustomerRecord[]>;
    /**
     * The newest created customer (ties by ID, descending) whose email, in `normalizeEmail`'s
     * form, is `email`, which is in that form; null if none has it.
     */
    getByEmail(email: string): Promise<CustomerRecord | null>;
  };
  events: {
    /** Returns false if an event with this ID already exists. */
    insertIfAbsent(event: EventRecord): Promise<boolean>;
    /** The event with this ID; null if the project has none. */
    get(id: string): Promise<EventRecord | null>;
    /**
     * The newest received events first (ties by ID, descending), of one customer
     * if `customerId` is not null, after `after`, at most `limit`.
     */
    list(page: {
      customerId: string | null;
      limit: number;
      after: PagePosition | null;
    }): Promise<EventRecord[]>;
    /** How many customers have an event of this name received at or after `at`. */
    countCustomersSince(name: string, at: number): Promise<number>;
  };
  workflows: {
    get(id: string): Promise<WorkflowRecord | null>;
    put(workflow: WorkflowRecord): Promise<void>;
    /** Newest first by the requested time, then by descending ID. Only creation order supports paging. */
    list(
      limit: number,
      order: "updated" | "created",
      after: PagePosition | null,
    ): Promise<WorkflowRecord[]>;
    searchNames(query: string, limit: number): Promise<Array<Pick<WorkflowRecord, "id" | "name">>>;
    listActive(): Promise<WorkflowRecord[]>;
    getVersion(workflowId: string, version: number): Promise<WorkflowVersionRecord | null>;
    /** The workflow's versions, the newest first, at most `limit`. */
    listVersions(workflowId: string, limit: number): Promise<WorkflowVersionRecord[]>;
    putVersion(version: WorkflowVersionRecord): Promise<void>;
  };
  runs: {
    get(id: string): Promise<RunRecord | null>;
    /** Returns false if a run with this ID already exists. */
    insertIfAbsent(run: RunRecord): Promise<boolean>;
    put(run: RunRecord): Promise<void>;
    /** A stable page of the stopped activation, including ended runs with unclaimed mail. */
    listActivation(
      workflowId: string,
      epoch: number,
      after: PagePosition | null,
      limit: number,
    ): Promise<RunRecord[]>;
    /** Waiting, unquarantined runs with `wakeAt <= now`, oldest first. */
    listDue(now: number, limit: number): Promise<RunRecord[]>;
    /**
     * The newest started runs first (ties by ID, descending) that match the query's filter, among
     * at most `scanLimit` runs of that order after `after` (see ./runs/list).
     */
    list(query: RunListQuery): Promise<RunListRead>;
    /**
     * The workflow's runs started in the period, counted by version, status, reason, and the step a
     * waiting run waits at (ADR 0047).
     */
    countStarted(query: WorkflowReportQuery): Promise<RunCount[]>;
    /** For each version and step, how many of those runs have a step-log entry at the step; the trigger is left out. */
    countReached(query: WorkflowReportQuery): Promise<StepReach[]>;
    /** For each version and step, how many of those runs exited or failed there, by reason. */
    countEnded(query: WorkflowReportQuery): Promise<StepEnd[]>;
    /** When each of the workflow's `versions` first ran, of those with a retained run. */
    firstRuns(workflowId: string, versions: readonly number[]): Promise<FirstRun[]>;
  };
  /** Workflow entries enforce the re-entry policy with a unique index (ADR 0017). */
  entries: {
    /** Records an active entry; returns false if the customer already has one for the workflow. */
    tryEnter(entry: {
      runId: string;
      workflowId: string;
      customerId: string;
      activationEpoch: number;
    }): Promise<boolean>;
    leave(runId: string): Promise<void>;
  };
  messages: {
    get(id: string): Promise<MessageRecord | null>;
    /** Returns false if a message with this ID (one per run and step) already exists. */
    insertIfAbsent(message: MessageRecord): Promise<boolean>;
    put(message: MessageRecord): Promise<void>;
    /**
     * The newest created messages first (ties by ID, descending) that match the query's filter,
     * among at most `scanLimit` messages of that order after `after` (see ./messages/list).
     */
    list(query: MessageListQuery): Promise<MessageListRead>;
    /** Queued and held messages owned by these runs; excludes provider attempts in progress. */
    listUnclaimed(runIds: string[], limit: number): Promise<MessageRecord[]>;
    /** Unquarantined messages with `deadlineAt <= now`, oldest first. */
    listDue(now: number, limit: number): Promise<MessageRecord[]>;
    /** How many of the workflow's messages are `waiting` with this reason. */
    countWaiting(workflowId: string, reason: WaitingReason): Promise<number>;
    /**
     * Unquarantined `waiting:paused` messages whose workflow is not paused, at most `limit`, by
     * workflow and, within one, the first to wait first (ADR 0044): those a resume releases.
     */
    listPausedToRelease(limit: number): Promise<MessageRecord[]>;
    /**
     * How many unquarantined `waiting:paused` messages have a workflow that is not paused, those
     * whose release failed included: what a resume of the project's sending releases (ADR 0044).
     * Unlike `listPausedToRelease`, which lists one round and leaves those backing off to their
     * deadline, it counts every round.
     */
    countPausedToRelease(): Promise<number>;
    /**
     * Unquarantined `waiting:plan_limit` messages, at most `limit`, by workflow and, within one,
     * the first to wait first: those a wake of the budget releases (ADR 0013).
     */
    listPlanLimitedToRelease(limit: number): Promise<MessageRecord[]>;
    /**
     * Counts the messages the query's period places, by their cohort time,
     * `COALESCE(firstAttemptedAt, createdAt)`, or by their run's start, split as it asks
     * (ADR 0047, see ./reports/message-counts).
     */
    count(query: MessageCountQuery): Promise<MessageCount[]>;
    /**
     * How many messages from an address on `domain` (in the normal form of `normalizeSendingDomain`,
     * matched exactly and in any case) are still to be sent: `queued`, `sending`, or `waiting` for
     * anything but a user's pause. What removing that sending domain would leave unsent (ADR 0039).
     */
    countUnsentFrom(domain: string): Promise<number>;
  };
  stepLogs: {
    append(entry: StepLogEntry): Promise<void>;
    listByRun(runId: string): Promise<StepLogEntry[]>;
  };
  providerEvents: {
    /** Returns false if this provider event ID was already applied. */
    insertIfAbsent(event: {
      providerEventId: string;
      messageId: string;
      type: string;
      receivedAt: number;
    }): Promise<boolean>;
  };
  /** Recorded clicks (ADR 0046). */
  engagements: {
    /** Returns false, writing nothing, if this event ID was already applied. */
    insertIfAbsent(record: EngagementRecord): Promise<boolean>;
    /** The message's recorded clicks from `from` to `to`, both included, oldest first. */
    clicksBetween(
      messageId: string,
      from: number,
      to: number,
    ): Promise<{ linkIndex: number; at: number }[]>;
    /** How many clicks, or opens, the message has recorded. */
    count(messageId: string, kind: EngagementRecord["kind"]): Promise<number>;
    /** The message's recorded clicks and opens, oldest first. */
    listByMessage(messageId: string): Promise<EngagementRecord[]>;
  };
  ledger: {
    /** At most one row per `(messageId, kind)`; returns false on a duplicate. */
    insertIfAbsent(row: { messageId: string; kind: LedgerKind; at: number }): Promise<boolean>;
    /**
     * Billable messages (ADR 0012): those with a charge and no reversal. A
     * reversal cancels only an existing charge, so a reversal written before
     * its charge, or without one, never bills below zero.
     */
    billableCount(): Promise<number>;
  };
  suppressions: {
    has(address: string): Promise<boolean>;
    add(entry: { address: string; reason: string; at: number }): Promise<void>;
  };
  /** Send approvals and their per-approver links (ADR 0033). */
  sendApprovals: {
    get(id: string): Promise<SendApprovalRecord | null>;
    put(approval: SendApprovalRecord): Promise<void>;
    /** The most recently requested approval of this workflow version whose stored status is `pending`. */
    latestPending(workflowId: string, version: number): Promise<SendApprovalRecord | null>;
    getLink(linkId: string): Promise<SendApprovalLinkRecord | null>;
    listLinks(approvalId: string): Promise<SendApprovalLinkRecord[]>;
    putLink(link: SendApprovalLinkRecord): Promise<void>;
    deleteLink(linkId: string): Promise<void>;
    /** Approval links minted on the given UTC day (`floor(ms / 86_400_000)`). */
    linksMintedOn(day: number): Promise<number>;
    countLinksMinted(day: number, count: number): Promise<void>;
  };
  /**
   * Send confirmation tokens (ADR 0050), by the hash of the token. Like every
   * command, the one that uses a token relies on the executor serializing a
   * project's commands; an executor over a store with concurrent transactions
   * (Postgres) must keep that guarantee, for example with an advisory lock per
   * project. `markUsed` is a conditional update besides, as defence in depth.
   */
  sendConfirmations: {
    get(tokenHash: string): Promise<SendConfirmationRecord | null>;
    put(confirmation: SendConfirmationRecord): Promise<void>;
    /** Marks an unused token used at `at`; false, with nothing written, if it is used already or unknown. */
    markUsed(tokenHash: string, at: number): Promise<boolean>;
    /** Tokens issued after `at`. */
    countIssuedAfter(at: number): Promise<number>;
    /** Deletes the tokens that expired at or before `at`. */
    deleteExpiredBy(at: number): Promise<void>;
  };
  senderReplica: {
    /**
     * The replica last written. With none ever written: version -1, no tenant,
     * and no verified domain, so the store fails closed and any write replaces it.
     */
    get(): Promise<VersionedSenderReplica>;
    /** Replaces the whole replica. Whether a write is new enough is core's decision (`replaceSenderReplica`). */
    replace(replica: VersionedSenderReplica): Promise<void>;
  };
  /** The project's own settings, kept in its store so the send path reads them in its transaction. */
  projectSettings: {
    /** The project's tracking settings as last set; null until they are set. */
    getTracking(): Promise<TrackingSettings | null>;
    setTracking(tracking: TrackingSettings): Promise<void>;
  };
  /**
   * The user's pause of all sending of the project (ADR 0044), kept in its store so `claimSend`
   * reads it in its transaction.
   */
  sendingPause: {
    /** The pause; null while the project's sending is not paused. */
    get(): Promise<UserPause | null>;
    set(pause: UserPause | null): Promise<void>;
  };
  /** The project's changes and who made them (ADR 0057), append-only. */
  changes: {
    insert(change: ChangeRecord): Promise<void>;
    /**
     * The newest changes first (ties by ID, descending), after `after`, reading at most `limit`
     * rows. A row this build cannot read is left out, so the read says where it stopped.
     */
    list(page: { limit: number; after: PagePosition | null }): Promise<PageRead<ChangeRecord>>;
  };
  /** The project's webhook endpoints (ADR 0059), at most `MAX_WEBHOOK_ENDPOINTS`. */
  webhookEndpoints: {
    get(id: string): Promise<WebhookEndpointRecord | null>;
    /** The endpoint a `webhookEndpoints.create` call with this idempotency key created; null if none. */
    getByIdempotencyKey(idempotencyKey: string): Promise<WebhookEndpointRecord | null>;
    /** Every endpoint, the oldest created first (ties by ID). */
    list(): Promise<WebhookEndpointRecord[]>;
    /** Inserts the endpoint, or replaces the one with its ID. */
    put(endpoint: WebhookEndpointRecord): Promise<void>;
    /** Returns false, writing nothing, if there is no endpoint with this ID. */
    delete(id: string): Promise<boolean>;
    /** When the project last claimed a test send (`webhookEndpoints.test`); null if never. */
    lastTestAt(): Promise<number | null>;
    setLastTestAt(at: number): Promise<void>;
  };
  /**
   * The project's share of its workspace's send budget (ADR 0013, ADR 0063): the leases installed
   * from `WorkspaceBudget`, the one lease request in flight, and a reservation per send attempt
   * that drew a unit. A root without a budget writes none of it. Every operation is this
   * project's own.
   */
  sendBudget: {
    /** The store's budget state; all null and `idle` before it was first written. */
    state(): Promise<SendBudgetState>;
    /** Writes the given fields of the store's budget state. */
    updateState(change: Partial<SendBudgetState>): Promise<void>;
    /**
     * Installs the grant of the pending request `key` and ends that request (its pending and
     * exhausted keys). False, writing nothing, when `key` is not the pending one: already
     * installed, or never this project's.
     */
    installLease(key: string, lease: InstalledLease): Promise<boolean>;
    /**
     * Reserves one unit for the attempt from the lease unexpired at `now` with units left that
     * expires first. False, writing nothing, when no lease has one.
     */
    reserve(attempt: SendAttemptRef, now: number): Promise<boolean>;
    /** The attempt's reservation and its lease's expiry; null when the attempt reserved nothing. */
    reservation(
      attempt: SendAttemptRef,
    ): Promise<{ state: ReservationState; leaseExpiresAt: number } | null>;
    /** Writes the attempt's reservation's new state and adds the changes to its lease's counts. */
    applySettlement(attempt: SendAttemptRef, change: ReservationChange): Promise<void>;
    /**
     * Leases expired at `now` whose count the budget has not recorded (never reported, or fewer
     * since), the first to expire first, at most `limit`. The count is the lease's units consumed
     * or still held: at most what Send events will consume, so the budget takes back the rest at
     * once, and lower as held ones are released or given back.
     */
    leasesToReport(now: number, limit: number): Promise<LeaseReport[]>;
    /** Records that the budget holds `consumed` for the lease, the lowest count it was told. */
    recordReported(report: LeaseReport): Promise<void>;
  };
  /** Registers a wake atomically with the transaction's writes; the executor runs its wake handler no earlier than `at`. */
  wakeAt(at: number): Promise<void>;
  /**
   * Writes an outbox entry atomically with the transaction's writes; after
   * commit it is handed at least once to the delivery queue or, for an alert,
   * to `OperatorAlerts`.
   */
  outbox(entry: OutboxEntry): Promise<void>;
  /**
   * Writes one message event for one endpoint to the webhook outbox (ADR 0059), atomically with
   * the transaction's writes, and registers a wake `WEBHOOK_BATCH_WAIT_MS` later unless one is
   * due by then, so a burst of events registers one wake. Only that wake hands the rows to the
   * `webhooks` queue, as batches; no command's drain reads them.
   */
  webhookOutbox(row: { endpointId: string; event: MessageEvent }): Promise<void>;
}

/** What a project command receives besides its transaction and input. */
export interface CommandEnv {
  scope: ProjectScope;
  clock: Clock;
  ids: IdGenerator;
}

export type ProjectCommand<I, O> = (tx: ProjectTx, input: I, env: CommandEnv) => Promise<O>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CommandRegistry = Record<string, ProjectCommand<any, any>>;
export type CommandInput<C> = C extends ProjectCommand<infer I, unknown> ? I : never;
export type CommandOutput<C> = C extends ProjectCommand<never, infer O> ? O : never;

/**
 * Runs a named command atomically for one project. Commands for one project are
 * serialized; a command awaits only ProjectTx methods; a throw rolls back
 * everything, including outbox and wake writes. A store bound to a workspace
 * refuses a scope that pairs its project with another (`PROJECT_STORE_SCOPE_MISMATCH`).
 */
export interface ProjectExecutor<R extends CommandRegistry> {
  execute<N extends keyof R & string>(
    scope: ProjectScope,
    command: N,
    input: CommandInput<R[N]>,
  ): Promise<CommandOutput<R[N]>>;
}

/**
 * Empties project stores at a workspace's purge (ADR 0064): everything in the store goes, and it
 * keeps only its tombstone, which it checks on every entry before it migrates, runs, or writes
 * anything. A tombstoned store answers a sender replica as applied, refuses every other command
 * (`PROJECT_STORE_PURGED`), and fires no wake.
 */
export interface ProjectStorePurger {
  /**
   * Resolves once the store holds its tombstone; a store purged already changes nothing. Rejects
   * when the store did not report its tombstone, so the purge runs it again.
   */
  purge(scope: ProjectScope, purgedAt: number): Promise<void>;
}

/**
 * The `deliveries` queue: the drain of a project store's outbox hands it the store's committed
 * delivery jobs. One send carries the jobs of one project, the store's own, and an implementation
 * may rely on it. It rejects when the send fails; the jobs stay in the outbox for a later drain.
 */
export interface DeliveryQueue {
  send(jobs: DeliveryJob[]): Promise<void>;
}

/**
 * The `webhooks` queue (ADR 0059): the drain of a project store's webhook outbox hands it batches,
 * one queue message each, in one send of at most 100 messages and 240,000 bytes of bodies. One send
 * carries the batches of one project, the store's own, and an implementation may rely on it. It
 * rejects when the send fails, or when the installation has no queue bound.
 */
export interface WebhookQueue {
  send(batches: readonly WebhookBatchJob[]): Promise<void>;
}

/** The `tracking` queue (ADR 0046): the tracker hands each recorded click and open to the project's store through it. */
export interface TrackingQueue {
  send(job: TrackingJob): Promise<void>;
}

/**
 * A queue's message as the consumers see it, on every root (ADR 0079, decision 1). The root keeps
 * the Queues rules: a message neither acknowledged nor retried is acknowledged when the consumer
 * resolves, and when it rejects, every message of the batch not yet acknowledged or retried is
 * retried.
 */
export interface QueueMessage {
  readonly body: unknown;
  /** The delivery this is of the message, the first being 1. */
  readonly attempts: number;
  ack(): void;
  /** Retries the message after `delaySeconds`, or after the queue's retry delay when unset. */
  retry(options?: { delaySeconds?: number }): void;
}

/**
 * The tracker's edge deduplication (ADR 0046): best effort, per location, with
 * the store as the authority. `claim` is true the first time `key` is seen
 * within `windowSeconds`, and marks it.
 */
export interface EngagementDedupe {
  claim(key: string, windowSeconds: number): Promise<boolean>;
}

export interface ProjectRef {
  workspaceId: string;
  projectId: string;
}

/**
 * A person who may approve sends for a workspace (ADR 0033): one of its admins
 * (ADR 0041), or an address of a self-hosted installation's `ADMIN_EMAILS`. Only
 * the ID goes into a link row or an API response that names the approver; the
 * address is personal data that only the approval mail carries.
 */
export interface Approver {
  /** The user's ID (or `adm_…` for an approver of `ADMIN_EMAILS`). */
  id: string;
  /** In normal form: trimmed and lower case. */
  email: string;
}

/**
 * A signed-in person (ADR 0040): the columns of the control plane's `users`
 * table that core relies on. They are a stable contract whatever writes the table.
 */
export interface UserRecord {
  id: string;
  /** As the user signed in with it, in `normalizeEmail`'s form. */
  email: string;
  emailVerified: boolean;
}

/**
 * Fixed cross-project lookups held in the control plane, an API key's last use
 * (ADR 0026), and the OAuth grants core owns there (ADR 0051), which only
 * core's consent writes.
 */
export interface ControlStore {
  /**
   * The unrevoked API key with this hash (ADR 0026): its stored ID, its project,
   * and its recorded last use; null if none, or if its workspace is closed (ADR 0064).
   */
  findApiKey(keyHash: string): Promise<ApiKeyMatch | null>;
  /**
   * Records a use of an unrevoked key of the project (ADR 0026), unless the
   * recorded use is later than `unlessUsedAfter`: of concurrent requests that
   * read the same old time, only the first changes the row. Only `core/auth`
   * calls it; it is the one write to `api_keys` outside `ApiKeyStore`.
   */
  recordApiKeyUse(use: ApiKeyUse): Promise<void>;
  /**
   * The project, open or closed: the paths that only stop mail (unsubscribe links, provider
   * events) or that the store's copy of the state decides use it (ADR 0064). Null once the
   * workspace's purge has started, so a late event, click, or batch finds nothing, as after the
   * purge, rather than a purged store that refuses it.
   */
  findProject(projectId: string): Promise<ProjectRef | null>;
  /** The project while its workspace is open (ADR 0064); null if unknown or closed. Only `core/auth` calls it. */
  findOpenProject(projectId: string): Promise<ProjectRef | null>;
  /** The addresses of the workspace's admins whose address is verified, for system mail; none for an unknown workspace. */
  adminAddressesOf(workspaceId: string): Promise<string[]>;
  /**
   * The addresses of the organization's admins whose address is verified, for its billing mail
   * (ADR 0068); none for an unknown organization.
   */
  organizationAdminAddressesOf(organizationId: string): Promise<string[]>;
  /**
   * The workspace's approvers (ADR 0041): its current admins whose address is verified, in no
   * promised order; none for an unknown workspace. Whether sign-in admits them is not read here.
   */
  approversOf(workspaceId: string): Promise<Approver[]>;
  /** Whether the workspace requires send approval (ADR 0044); false for an unknown workspace. */
  sendApprovalRequired(workspaceId: string): Promise<boolean>;
  findUser(userId: string): Promise<UserRecord | null>;
  /**
   * The user's current role in the workspace; null if not a member, or the workspace does not
   * exist or is closed (ADR 0064). Only `core/auth` calls it.
   */
  findMembershipRole(workspaceId: string, userId: string): Promise<WorkspaceRole | null>;
  /**
   * Whether the user is an admin of the organization (ADR 0068), with or without workspaces;
   * false for an unknown organization. Membership in its workspaces does not count. Only
   * `core/auth` calls it.
   */
  isOrganizationAdmin(organizationId: string, userId: string): Promise<boolean>;
  /**
   * The organizations the user is an admin of (ADR 0068), oldest first, each with its workspaces,
   * oldest first, whether or not the user is a member of them; none for an unknown user.
   */
  adminOrganizationsOf(userId: string): Promise<AdminOrganizationRecord[]>;
  /**
   * The project, with its workspace, and the user's current role in that
   * workspace, in one read; null if the project does not exist, the user is
   * not a member of its workspace, or the workspace is closed (ADR 0064), so all
   * cost the same. Only `core/auth` calls it.
   */
  findProjectRole(
    projectId: string,
    userId: string,
  ): Promise<{ project: ProjectRef; role: WorkspaceRole } | null>;
  /** Records a grant a user consented to (ADR 0051). Only core's consent writes one. */
  insertGrant(grant: GrantRecord): Promise<void>;
  /** The grant, whether revoked or expired; null if unknown. */
  findGrant(grantId: string): Promise<GrantRecord | null>;
  /** The known grants among these IDs, in no order; unknown IDs are left out. */
  findGrants(grantIds: readonly string[]): Promise<GrantRecord[]>;
  /** Revokes the grant at `at` unless it is revoked already; nothing for an unknown ID. */
  endGrant(grantId: string, at: number): Promise<void>;
  /**
   * The actor's grants that stand at `at` (neither revoked nor expired), on
   * projects of open workspaces they are still a member of (ADR 0064), each with its
   * workspace's name, newest first.
   */
  listMemberGrants(actor: ActorScope, at: number): Promise<MemberGrantRecord[]>;
  /**
   * Records a use of the grant at `at`, unless its recorded use is at or after
   * `usedSince` (ADR 0051): one conditional write, so concurrent uses write once.
   */
  recordGrantUse(grantId: string, at: number, usedSince: number): Promise<void>;
}

/**
 * The mail that tells an organization's admins it has no open workspace left (ADR 0068), cloud
 * mode's billing mail: which organization a closure left with none open, and the mark that mails
 * it once per such closure. Only the cloud-mode target has it (ADR 0079, decision 16).
 */
export interface NoWorkspaceMailStore {
  /**
   * The workspace's organization when none of the organization's workspaces is open, as once its
   * last open workspace is closed; null while one is open, or for an unknown workspace.
   */
  organizationWithNoOpenWorkspace(workspaceId: string): Promise<string | null>;
  /**
   * Marks the mail for the organization's workspaces' latest closure, and answers that mark; null,
   * marking nothing, while one of its workspaces is open, when it has none, or when that closure is
   * already marked, so of two calls only one mails.
   */
  claimNoWorkspaceMail(organizationId: string): Promise<number | null>;
  /** Gives back the mark `claimNoWorkspaceMail` answered, if it still holds, for a later close. */
  releaseNoWorkspaceMail(organizationId: string, mark: number): Promise<void>;
}

/**
 * Credits an organization's workspaces may send beyond its period's allowance until they expire
 * (ADR 0063; the organization's since ADR 0068's amendment of 2026-11-29), from a purchase or
 * from the operator.
 */
export interface CreditGrant {
  /**
   * `creditGrantIdOf(organizationId, idempotencyKey)`: derived, so the same request always has the
   * same ID, even sent again after a restore of the control plane lost its grant. A grant moved
   * from its workspace to its organization (control migration 0027) keeps the ID derived from its
   * workspace.
   */
  id: string;
  organizationId: string;
  /** A whole number of emails, at least 1. */
  amount: number;
  /** Milliseconds since the Unix epoch. */
  grantedAt: number;
  /** Milliseconds since the Unix epoch, a whole number. */
  expiresAt: number;
  source: "purchase" | "operator";
  /** For a purchase, the processor's payment reference, which a refund or dispute names; else null. */
  paymentReference: string | null;
  /**
   * Unique in the installation, namespaced by source (`purchase:<processor>:<checkout>`), so an
   * operator's key can never take a purchase's.
   */
  idempotencyKey: string;
  /**
   * The units a refund or dispute of its payment voided, from 0 to `amount` (ADR 0063, amendment
   * of 2026-12-09): it never goes down, and the budget lends at most `amount - voided` of the grant
   * in all. Units used before the void are not reclaimed, so it can void fewer than this.
   */
  voided: number;
}

/** A credit grant before it is recorded: its ID is derived from its organization and key, and nothing of it is voided. */
export type NewCreditGrant = Omit<CreditGrant, "id" | "voided">;

/**
 * Credit grants as the payment webhook makes them (ADR 0063): recorded in the control plane, then
 * pushed to the organization's budget. Core's `pushedCreditGrants` implements it over
 * `BudgetSourceStore` and `WorkspaceBudgetControl`; a root without a budget has none, so it sells
 * nothing.
 */
export interface CreditGrantStore {
  /**
   * Records the grant, atomically with the check of its idempotency key, unless one with the key is
   * recorded: `duplicate` when that one has the same organization and amount, else `conflict`. A
   * key the organization already holds answers so whatever the state of its workspaces. A new key
   * is refused, recording nothing, when the organization does not exist or has no open workspace
   * (none neither closed nor being purged: `organization_unavailable`, ADR 0064, ADR 0068).
   * Resolves `granted` or `duplicate` only once the grant is durable and pushed to the
   * organization's budget (`WorkspaceBudgetControl.pushCreditGrant`, ADR 0063), pushing it again
   * on `duplicate`. The store gives the grant its `id`, derived from its organization and key, so
   * the budget counts one purchase once, also when a restore of the control plane lost the grant
   * and the event is resent; the budget then keeps the amount and expiry it counted first. Throws
   * when it cannot push, so the payment webhook fails and the processor sends the event again.
   * Throws before recording on a grant the budget would refuse (an amount or expiry outside the
   * bounds above), so no recorded grant can fail every push.
   */
  grant(
    grant: NewCreditGrant,
  ): Promise<"granted" | "duplicate" | "conflict" | "organization_unavailable">;
  /**
   * The grant of the purchase the processor's payment paid for (`BudgetSourceStore.purchaseGrantOf`);
   * null when none is recorded.
   */
  purchaseGrantOf(processor: string, paymentReference: string): Promise<CreditGrant | null>;
  /**
   * Raises the grant's voided units to the total `voided` (ADR 0063, amendment of 2026-12-09),
   * unless as many or more are recorded, then pushes the units it may still lend to its
   * organization's budget (`WorkspaceBudgetControl.capCreditGrant`), also when nothing grew, so a
   * resent event completes a push that failed. Resolves the voided units recorded, whether this
   * call raised them, whether the push reached the budget, so a void recorded but not pushed is
   * still reported once, and the unused units the push withdrew (`capCreditGrant`; 0 when none, or
   * when it did not reach the budget). Throws when it cannot record.
   */
  raiseVoidedUnits(
    grant: CreditGrant,
    voided: number,
  ): Promise<{ voided: number; grew: boolean; capped: boolean; withdrawn: number }>;
}

/** A credit-pack checkout the control plane recorded when it was started (ADR 0064, amendment of 2026-11-28). */
export interface RecordedCheckout {
  /** The payment processor's name. */
  processor: string;
  /** The processor's ID of the checkout. */
  checkoutId: string;
  /** The organization it sells credits to (ADR 0068, amendment of 2026-11-29). */
  organizationId: string;
  /** How many packs it sells, which the processor's payment must be for. */
  packs: number;
  /**
   * The credits its payment grants: `packs` times the pack's size when it was started. The
   * webhook grants these, never what the processor's event says (ADR 0068, amendment of
   * 2026-12-06).
   */
  credits: number;
  /** When it stops being payable, in milliseconds since the epoch. */
  expiresAt: number;
}

/**
 * The credit-pack checkouts the service started, so closing the last open workspace of an
 * organization can expire those still open (ADR 0064, amendment of 2026-11-28; ADR 0068,
 * amendment of 2026-11-29), and the payment webhook grants only a checkout recorded here, with
 * its organization and credits (ADR 0068, amendment of 2026-12-06). Each is kept for a while
 * after it can no longer be paid, so a late or resent event still finds it. A checkout is open at
 * `now` while its `expiresAt` is later. An organization is open while one of its workspaces is
 * neither closed nor being purged.
 */
export interface CreditCheckoutStore {
  /**
   * Whether the organization has an open workspace now; false for an unknown one. A read ahead
   * of a checkout, which `record` checks again.
   */
  organizationHasOpenWorkspace(organizationId: string): Promise<boolean>;
  /**
   * Records the checkout while its organization has an open workspace, atomically with that
   * check, so a close of its last one that runs at the same time either finds it or it is
   * refused: `recorded`, also for one recorded already, or `organization_unavailable`, recording
   * nothing, for an organization with no open workspace or unknown.
   */
  record(checkout: RecordedCheckout): Promise<"recorded" | "organization_unavailable">;
  /**
   * At most `limit` open checkouts of the processor whose organization has no open workspace.
   * Given `workspaceId`, as at that workspace's close, only those of its organization: none while
   * a workspace of it is open, or for an unknown workspace.
   */
  openOfOrganizationsWithNoOpenWorkspace(
    processor: string,
    now: number,
    limit: number,
    of?: { workspaceId: string },
  ): Promise<RecordedCheckout[]>;
  /** The recorded checkout of the processor with this ID, open or not; null when none is. */
  find(processor: string, checkoutId: string): Promise<RecordedCheckout | null>;
  /**
   * Records that a checkout can no longer be paid from `at`: its `expiresAt` becomes `at` where
   * that is earlier, so it is no longer open, and it is kept until `removeExpired` forgets it.
   */
  markEnded(processor: string, checkoutId: string, at: number): Promise<void>;
  /** Forgets every checkout that stopped being open at or before `endedBy`. */
  removeExpired(endedBy: number): Promise<void>;
}

/**
 * The operator's email allowance as the control plane holds it (ADR 0063): its organization's
 * since ADR 0068, read and set by the organization, so one change is seen by all its workspaces.
 */
export interface EmailAllowance {
  /** Incremented by every change, from 0 for an organization whose allowance was never set. */
  version: number;
  /** Emails per UTC month; null when the operator set none. */
  allowance: number | null;
}

/** One change of the operator's allowance, as the audit trail keeps it (ADR 0063). */
export interface EmailAllowanceChange extends EmailAllowance {
  changedAt: number;
}

/** What recording a credit grant did: the grant recorded under its key, or why nothing was. */
export type CreditGrantRecordOutcome =
  | { outcome: "granted" | "duplicate"; grant: CreditGrant }
  | { outcome: "conflict" }
  | { outcome: "organization_unavailable" };

/**
 * The control plane's record of the send budget sources (ADR 0063, ADR 0068): each
 * organization's credit grants and allowance, the operator's with every change of it and
 * the paid one computed from its subscription. The control plane is authoritative; core pushes
 * what it holds to `WorkspaceBudgetControl`, and pushes it again on a resync. Only cloud mode has
 * a budget, so only the managed service's control plane implements it.
 */
export interface BudgetSourceStore {
  /**
   * Records the grant, atomically with the check of its idempotency key, unless one with the key
   * is recorded: `duplicate`, with the grant recorded first, when that one has the same
   * organization and amount, else `conflict`, whatever the state of its workspaces, so a purchase
   * granted before a close and resent after it keeps its grant. A new key is refused, recording
   * nothing, when the organization does not exist or none of its workspaces is open (each closed
   * or being purged, or none left: `organization_unavailable`, ADR 0064, ADR 0068).
   */
  recordCreditGrant(grant: Omit<CreditGrant, "voided">): Promise<CreditGrantRecordOutcome>;
  /**
   * The grant recorded for a purchase that the processor named `processor` took as
   * `paymentReference` (its key starts `purchase:<processor>:`), whatever its organization: a
   * refund or dispute names the payment only, and the grant's organization is the one its voiding
   * reaches (ADR 0063, amendment of 2026-12-09). The earliest recorded when several are; null when
   * none is.
   */
  purchaseGrantOf(processor: string, paymentReference: string): Promise<CreditGrant | null>;
  /**
   * Raises the grant's voided units to `voided`, a whole number from 0 to its amount, unless as
   * many or more are recorded; never lowers them (ADR 0063, amendment of 2026-12-09). Resolves the
   * voided units recorded after it and whether it raised them; null, changing nothing, when no
   * grant has the ID.
   */
  raiseCreditGrantVoided(
    creditGrantId: string,
    voided: number,
    at: number,
  ): Promise<{ voided: number; grew: boolean } | null>;
  /**
   * Sets the organization's operator allowance and records the change, with the version
   * increment, in one write; a value equal to the current one changes nothing. The state of its
   * workspaces does not matter, as an organization outlives them (ADR 0068). Null, changing
   * nothing, when the organization does not exist.
   */
  setEmailAllowance(
    organizationId: string,
    allowance: number | null,
    changedAt: number,
  ): Promise<EmailAllowance | null>;
  /**
   * The organization's operator allowance, its changes, oldest first, and the IDs of its
   * workspaces, which share it, in ID order (a closed one and one being purged among them, a
   * purged one not); null when the organization does not exist.
   */
  emailAllowanceOf(organizationId: string): Promise<{
    current: EmailAllowance;
    changes: EmailAllowanceChange[];
    workspaceIds: string[];
  } | null>;
  /** The workspace's organization; null when the workspace does not exist or has none. */
  organizationOf(workspaceId: string): Promise<string | null>;
  /**
   * The organization's grants not expired at `now`, those expiring first first (by ID when two
   * expire together), whatever the state of its workspaces (they stay with the organization until
   * they expire); null when the organization does not exist.
   */
  creditGrantsOf(organizationId: string, now: number): Promise<CreditGrant[] | null>;
  /**
   * What the organization's effective allowance is computed from (ADR 0068,
   * `effectiveAllowanceAt`), read at once: the operator's allowance, and the facts of its latest
   * subscription that was not refused as a second one, with its invoices whose price is recorded;
   * null when the organization does not exist.
   */
  allowanceSourcesOf(organizationId: string): Promise<OrganizationAllowanceSources | null>;
  /**
   * Moves the organization's allowance push version forward and answers it (ADR 0068): to the
   * greater of `now` and the last version plus one, in one conditional write, so it only goes up,
   * also after a control-plane restore. Null when the organization does not exist. Taking the
   * version is the organization's turn: the caller reads the allowance's sources after it, so a
   * later version always carries a later read. It also marks a push due at `now`, so a push that
   * fails or never finishes is retried by `dueAllowancePushes` until `recordAllowancePushed`. The
   * one other writer of the version is `OrganizationBillingStore.recordUpgradeInvoice`, which
   * moves it by one and marks a push due in the write that records the invoice.
   */
  advanceAllowanceVersion(organizationId: string, now: number): Promise<number | null>;
  /**
   * Records that the push of `version` was answered, and when the next push is due (null: none
   * until a change). Ignored unless `version` is still the organization's latest, so an earlier
   * push that finishes last cannot move the due time of a later one.
   */
  recordAllowancePushed(
    organizationId: string,
    version: number,
    nextPushAt: number | null,
  ): Promise<void>;
  /** At most `limit` organizations whose push is due at `now`, the longest due first. */
  dueAllowancePushes(now: number, limit: number): Promise<string[]>;
  listOrganizationIds(): Promise<string[]>;
  listWorkspaceIds(): Promise<string[]>;
}

/** A grant as `ControlStore.listMemberGrants` gives it: with its workspace's name. */
export interface MemberGrantRecord extends GrantRecord {
  workspaceName: string;
}

/**
 * The authorization server's own rows of MCP OAuth (ADR 0051): its tokens,
 * which say whether a grant can still be used, and its clients, whose metadata
 * names them. Implemented by the auth adapter; core reads and ends them only
 * through this.
 */
export interface AuthorizationServerStore {
  /** The grants among these IDs that have an access or refresh token neither revoked nor past its end at `now`. */
  grantsWithLiveTokens(grantIds: readonly string[], now: number): Promise<Set<string>>;
  /** The names the clients' metadata gives, by client ID; a client with no stored name is left out. */
  clientNames(clientIds: readonly string[]): Promise<Map<string, string>>;
  /** Deletes every access and refresh token of the grant; nothing for a grant with none. */
  deleteTokensOf(grantId: string): Promise<void>;
}

/**
 * An OAuth grant (ADR 0051): one user's consent for one client to act on one
 * project with these API scopes. Nothing in it changes after consent but
 * `revokedAt` and the coarse `lastUsedAt`, and it is never deleted, so a grant
 * ID always names its user.
 * Times are milliseconds since the epoch.
 */
export interface GrantRecord {
  id: string;
  userId: string;
  /** The client's ID: for a CIMD client, the URL of its metadata document. */
  clientId: string;
  workspaceId: string;
  projectId: string;
  apiScopes: readonly ApiScope[];
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  /** When a token of it last verified, to `GRANT_USE_RESOLUTION_MS`; null if never. */
  lastUsedAt: number | null;
}

/**
 * The addresses of `ADMIN_EMAILS`, in `normalizeEmail`'s form: their users are
 * the installation admins of a self-hosted installation, `admin` of every
 * workspace (ADR 0041). Empty when the variable is unset, and always in cloud
 * mode, which refuses it. A user counts as one only while their address is
 * listed and verified.
 */
export type InstallationAdmins = readonly string[];

/**
 * The control plane's workspaces and memberships (ADR 0041), and the names of
 * their organizations (ADR 0068), as the `workspaces.*`, `members.*` and
 * `organizations.rename` actions read and write them. Each method is
 * scoped by the signed-in user or by a verified workspace, never by a
 * workspace ID from input.
 *
 * The member writes keep two rules, each in the same statement as the write:
 * - **The acting admin.** The scope's user must still be an `admin` of the
 *   workspace when the write runs, not only when the request was admitted
 *   (`actor_not_admin` otherwise, nothing written).
 * - **The last admin.** A workspace always keeps an admin, however many
 *   demotions and removals run at once (`last_admin`, nothing written). The
 *   adapter must serialize them per workspace: D1 runs one statement at a time;
 *   Postgres runs the write in a `SERIALIZABLE` transaction (ADR 0079, decision 15).
 * - **The installation admins.** A member whose address `installationAdmins`
 *   lists is never demoted or removed (`installation_admin`, nothing written);
 *   once it is no longer listed, theirs is an ordinary membership.
 */
export interface WorkspaceStore {
  /**
   * Creates the workspace with the actor as its `admin`, in one write, unless
   * the actor has already created `maxPerUser` workspaces. The count, the key
   * check, and the insert are one conditional statement, so concurrent calls
   * cannot pass the cap. With an idempotency key the actor used before, nothing
   * is written; `duplicate` gives the workspace that key created, found by the
   * actor and key alone, and the actor's current role in it (null if they are
   * no longer a member).
   *
   * In the same write, every installation admin who has signed in becomes an
   * `admin` of the new workspace too, and the workspace gets its one project,
   * `projectId`, created at `createdAt` with no idempotency key of its own. A
   * `duplicate` gives that workspace's oldest project, which is null only for a
   * workspace created before workspaces got their project; `callerRole` is null for a closed
   * workspace too (ADR 0064), as for one the caller is no longer in.
   *
   * In the same write, the workspace joins its `organization`, the billing account of ADR 0068: a
   * `new` one, created with it, with the actor as its only admin; or an `existing` one, only if
   * the actor is one of its admins at write time, which is part of the same conditional statement,
   * and whose admins are not changed. When nothing is written, a repeated key answers `duplicate`
   * first; then an unknown organization, one the actor is not an admin of when the store reads it
   * after the write, and an ID that is not an organization's answer `organization_not_found`; the
   * cap answers `limit_reached`. That read only names the reason: an admin added or removed in
   * between can change the reason given, never what was written. `created` and `duplicate` give
   * the workspace's organization; `duplicate`'s is null for a workspace an older build created
   * with no link to one, until a migration links it.
   */
  create(
    actor: ActorScope,
    workspace: {
      id: string;
      name: string;
      createdAt: number;
      idempotencyKey: string | null;
      projectId: string;
      organization: { kind: "new" | "existing"; id: string };
    },
    maxPerUser: number,
    installationAdmins: InstallationAdmins,
  ): Promise<
    | {
        status: "created";
        workspace: MemberWorkspaceRecord;
        project: ProjectRecord;
        organizationId: string;
      }
    | {
        status: "duplicate";
        workspace: WorkspaceRecord;
        callerRole: WorkspaceRole | null;
        project: ProjectRecord | null;
        organizationId: string | null;
      }
    | { status: "limit_reached" }
    | { status: "organization_not_found" }
  >;
  /** The open workspaces the actor is a member of (ADR 0064), oldest first, with the actor's role in each. */
  listForActor(actor: ActorScope): Promise<MemberWorkspaceRecord[]>;
  /** The workspace, or null if it does not exist. */
  get(scope: WorkspaceScope): Promise<WorkspaceRecord | null>;
  /** The workspace's members, oldest first. */
  listMembers(scope: WorkspaceScope): Promise<MemberRecord[]>;
  /**
   * Creates the workspace's project, unless it has one: a workspace has one
   * project until suppression is replicated across its projects (ADR 0041).
   * `create` already gives every new workspace its project, so this is for a
   * workspace created before that.
   * Concurrent calls create at most one project, and the acting-admin check
   * holds at write time: a caller who is no longer an admin writes nothing.
   * With an idempotency key that created this workspace's project, nothing is
   * written and `duplicate` gives that project; a key is never matched across
   * workspaces.
   */
  createProject(
    scope: WorkspaceScope,
    project: { id: string; createdAt: number; idempotencyKey: string | null },
  ): Promise<
    | { status: "created" | "duplicate"; project: ProjectRecord }
    | { status: "has_project" }
    | { status: "actor_not_admin" }
  >;
  /** The workspace's projects, oldest first. */
  listProjects(scope: WorkspaceScope): Promise<ProjectRecord[]>;
  /**
   * Makes the user with this address (`normalizeEmail`'s form) a member with
   * `role`, and gives the membership: the new one, or, with nothing written,
   * the one they already had, whatever its role. `user_not_found` if no user
   * has signed in with the address. An add that makes a member also revokes,
   * in the same transaction, a pending invitation to the workspace for the
   * address (ADR 0070).
   *
   * This and the other member writes (`setMemberRole`, `removeMember`) record a
   * write that changes a membership as the workspace change `change` (ADR
   * 0057), by the scope's user, in the same transaction; one that changes
   * nothing records nothing.
   */
  addMember(
    scope: WorkspaceScope,
    member: { email: string; role: WorkspaceRole; createdAt: number },
    change: ChangeStamp,
  ): Promise<
    | { status: "member"; member: MemberRecord }
    | { status: "user_not_found" }
    | { status: "actor_not_admin" }
  >;
  /**
   * Sets a member's role; demoting the last admin or an installation admin is refused. Setting
   * the role a member has answers `updated` and records no change.
   */
  setMemberRole(
    scope: WorkspaceScope,
    userId: string,
    role: WorkspaceRole,
    installationAdmins: InstallationAdmins,
    change: ChangeStamp,
  ): Promise<
    | { status: "updated"; member: MemberRecord }
    | { status: "not_found" }
    | { status: "last_admin" }
    | { status: "installation_admin" }
    | { status: "actor_not_admin" }
  >;
  /**
   * If the user is an installation admin, makes them `admin` of every workspace
   * of the installation (ADR 0041), at each of their sign-ins: adds the
   * memberships they lack, at `createdAt`, and promotes a `member` one. It only
   * adds and promotes, so the last-admin rule holds. Writes nothing for any
   * other user. With the method below, the only writes across workspaces.
   */
  ensureInstallationAdminMemberships(
    userId: string,
    installationAdmins: InstallationAdmins,
    createdAt: number,
  ): Promise<void>;
  /**
   * Undoes the method above for an installation admin who never got a session
   * (a failed bootstrap): deletes their memberships, except one that is the
   * only admin of a workspace with other members, which stays.
   */
  removeInstallationAdminMemberships(
    userId: string,
    installationAdmins: InstallationAdmins,
  ): Promise<void>;
  /**
   * Removes a member; removing the last admin or an installation admin is refused. A removal also
   * revokes, in the same transaction, a pending invitation to the workspace for the removed
   * member's address (ADR 0070), so a link they still hold does not undo it, and deletes the
   * invitations they accepted, so a later membership of theirs lets no one sign in.
   */
  removeMember(
    scope: WorkspaceScope,
    userId: string,
    installationAdmins: InstallationAdmins,
    change: ChangeStamp,
  ): Promise<{
    status: "removed" | "not_found" | "last_admin" | "installation_admin" | "actor_not_admin";
  }>;
  /**
   * Sets whether the workspace requires send approval (ADR 0044), while the scope's user is still
   * an `admin` of it, and records the change in the same write. Setting the value it has changes
   * and records nothing, and answers `updated`. A user who is not an admin of it, including of a
   * workspace that does not exist, answers `actor_not_admin`.
   */
  setSendApprovalRequired(
    scope: WorkspaceScope,
    required: boolean,
    change: ChangeStamp,
  ): Promise<{ status: "updated"; workspace: WorkspaceRecord } | { status: "actor_not_admin" }>;
  /**
   * Renames the organization (ADR 0068, amendment of 2026-11-29 on organization names), in one
   * write conditional on the scope's user still being one of its admins: `not_found` when they
   * no longer are, or the organization is gone, and nothing is written. Renaming it to its
   * current name answers `renamed`. It is here, with the store that writes a new workspace's
   * organization rows and shares their admin check.
   */
  renameOrganization(scope: OrganizationScope, name: string): Promise<"renamed" | "not_found">;
}

/** An invitation to issue or issue again (ADR 0070): its token's hash, never the token. */
export interface InvitationToIssue {
  /** The ID a new invitation gets; a re-issue keeps the pending invitation's. */
  id: string;
  /** In `normalizeEmail`'s form. */
  email: string;
  role: WorkspaceRole;
  tokenHash: string;
  issuedAt: number;
  expiresAt: number;
}

/**
 * The issue limits of ADR 0070, each counted over what was issued after `since`: invitations the
 * workspace issued, invitations the acting user issued in any workspace, and invitations the
 * workspace issued to the address.
 */
export interface InvitationLimits {
  since: number;
  perWorkspace: number;
  perUser: number;
  perAddress: number;
}

/**
 * The control plane's invitations (ADR 0070). The admin writes are scoped by the workspace a
 * session selected and keep ADR 0041's acting-admin rule in the statement that writes
 * (`actor_not_admin`, nothing written). Each write that changes an invitation records its workspace
 * change (ADR 0057) in the same transaction; one that changes nothing records nothing.
 */
export interface InvitationStore {
  /**
   * Issues an invitation to `email`: inserts it, or, when the address has a pending invitation to
   * the workspace, gives that one the new role, token, and times (a re-issue, keeping its ID), and
   * records `invitation_issued`. The limits, the check that the address is not a member, the
   * acting-admin check, and the write are one conditional statement; a refusal writes nothing.
   * A caller who is not an admin, or a closed workspace (ADR 0064), answers `actor_not_admin`.
   * `rate_limited` names the first limit reached.
   */
  issue(
    scope: WorkspaceScope,
    invitation: InvitationToIssue,
    limits: InvitationLimits,
    change: ChangeStamp,
  ): Promise<
    | { status: "issued"; invitation: InvitationRecord }
    | { status: "already_member" }
    | { status: "rate_limited"; limit: "workspace" | "user" | "address" }
    | { status: "actor_not_admin" }
  >;
  /** The workspace's pending invitations, expired ones included, oldest issued first. */
  list(scope: WorkspaceScope): Promise<InvitationRecord[]>;
  /** Revokes the workspace's pending invitation; any other ID is `not_found`. */
  revoke(
    scope: WorkspaceScope,
    invitationId: string,
    revokedAt: number,
    change: ChangeStamp,
  ): Promise<{ status: "revoked" } | { status: "not_found" } | { status: "actor_not_admin" }>;
  /**
   * Accepts the invitation whose token hashes to `tokenHash` for the actor, at `at`, in the order
   * ADR 0070 gives: unknown is `not_found`; an actor whose verified address is not the invited one
   * is `wrong_address`, whatever else holds; then a closed workspace is `not_found`; an accepted
   * one is `accepted` again while the actor is a member, else `used`; then `revoked`, `expired`,
   * and `inviter_not_admin` (its inviter is no longer an admin of the workspace, was deleted, or
   * is off the list below). Otherwise it records the change, makes the actor a member with the
   * invited role (a member keeps theirs), and marks it accepted, in one transaction under the same
   * guard. The same write records whether the accept lets the address sign in: only when
   * `signInList` is given, does not name the address, and the actor was not yet a member. The
   * answer gives the workspace with the actor's role in it.
   */
  accept(
    actor: ActorScope,
    tokenHash: string,
    at: number,
    change: ChangeStamp,
    /**
     * While a list restricts sign-in, the addresses it names (ADR 0070): the inviter must also be
     * one of them, or the answer is `inviter_not_admin`. Null when anyone may sign in.
     */
    signInList: readonly string[] | null,
  ): Promise<
    | { status: "accepted"; workspace: MemberWorkspaceRecord }
    | {
        status:
          "not_found" | "wrong_address" | "used" | "revoked" | "expired" | "inviter_not_admin";
      }
  >;
  /**
   * Whether an address that `list` (the addresses a list lets sign in, in normal form) does not
   * name may sign in by ADR 0070, at `at`: it holds a pending invitation, not expired, to an open
   * workspace, from an inviter who is still an admin of it and whose verified address `list`
   * names; or an accepted invitation that let it in (see `accept`) is to an open workspace, its
   * user is still a member of it, and the workspace has an admin whose verified address `list`
   * names. No other membership or accepted invitation lets anyone in. Never says which, and reads across workspaces without returning any row.
   */
  admitsUnlisted(email: string, list: readonly string[], at: number): Promise<boolean>;
  /**
   * Deletes the invitations no longer needed (ADR 0070): those revoked, or expired unaccepted,
   * before `endedBefore`, and accepted ones whose user is no longer a member of the workspace.
   * An accepted one is kept while its user is a member: it is what lets an invited address sign
   * in while a list restricts sign-in.
   */
  deleteEnded(endedBefore: number): Promise<void>;
}

/**
 * Reads the signed-in user of a request (ADR 0040). It never extends a session:
 * only the auth routes do. It mints no scope; `core/auth` does (ADR 0041).
 */
export interface SessionVerifier {
  /**
   * The signed-in user of a request's `Cookie` header, or null; or, when the read is
   * refused for now, the seconds to wait before trying again (null when unknown). On a
   * self-hosted installation it also revokes the sessions of a user whose address left
   * the allowlist. It rejects when the read failed.
   */
  verify(cookieHeader: string | undefined): Promise<SessionVerification>;
}

/**
 * How a session was signed in (ADR 0040): a mailed code, Google, or the bootstrap route; null
 * for a session created before sessions recorded it (ADR 0071).
 */
export type SignInMethod = "email_code" | "google" | "bootstrap";

/** What `SessionVerifier.verify` read from a cookie. */
export type SessionVerification =
  | { userId: string; signInMethod: SignInMethod | null }
  | { rateLimited: { retryAfterSeconds: number | null } }
  | null;

/**
 * One user's acceptance of one version of the Terms of Service (ADR 0071): when, and how the
 * sign-in that accepted was made (null where none is known).
 */
export interface TermsAcceptance {
  userId: string;
  /** The Terms' published effective date, as `YYYY-MM-DD`. */
  version: string;
  /** Milliseconds since the Unix epoch. */
  acceptedAt: number;
  signInMethod: SignInMethod | null;
}

/** The control plane's record of who accepted which Terms (ADR 0071); rows go with their user. */
export interface TermsAcceptanceStore {
  /**
   * Records an acceptance and answers the one stored: a user's second acceptance of a version
   * keeps the first, which it answers.
   */
  record(acceptance: TermsAcceptance): Promise<TermsAcceptance>;
}

/** A grant an access token stands for, as `GrantVerifier` gives it (ADR 0051). */
export interface VerifiedGrant {
  grantId: string;
  userId: string;
  project: ProjectRef;
  apiScopes: readonly ApiScope[];
  /** The grant's recorded last use, so recording a new one writes only when it is stale. */
  lastUsedAt: number | null;
}

/**
 * Reads the grant of an OAuth access token (ADR 0051), implemented by the auth
 * adapter over its token rows and `ControlStore`'s grants, with core's
 * `liveGrantOfToken` deciding. Its only write is `recordGrantUse`'s coarse
 * last use. It mints no scope and checks no membership; `core/auth` does both,
 * on every request.
 */
export interface GrantVerifier {
  /** The live grant of a `cl_oat_` access token, or null when the token or its grant is not live. */
  verify(accessToken: string): Promise<VerifiedGrant | null>;
}

/**
 * The control plane's sender setup of each workspace (ADR 0034, ADR 0035): its
 * provider tenant and sending domains, the workspace's state (ADR 0064), and the
 * version that orders their replicas. Each write increments the workspace's
 * version atomically with the change. Domains are passed and returned in normal form
 * (`normalizeSendingDomain`); the store does not normalize them.
 */
export interface SenderSetupStore {
  /** The replica of the workspace's current setup, or null if the workspace does not exist. */
  replicaOf(workspaceId: string): Promise<VersionedSenderReplica | null>;
  listProjects(workspaceId: string): Promise<ProjectRef[]>;
  listWorkspaceIds(): Promise<string[]>;
  /**
   * Adds the domain as an operator row (`managed_by = operator`, ADR 0039), or changes the status
   * of the workspace's operator row of it; `write.id` is used only for a new row, and
   * `verified_at` is `write.at` of the write that verified it, null while it is `pending_dns`.
   * Refused with `conflict`, in the same write, while the workspace has a runtime row of the
   * domain, or another workspace's runtime claim holds it by the claim check's rule (a claim on
   * the domain, a claim with it as its MAIL FROM domain, or a verified claim on one of
   * `write.parents`), so the operator can neither bypass SES's verification of a runtime claim nor
   * take a claim from another workspace (ADR 0039). Operator rows elsewhere do not refuse it: the
   * operator's own domain may be recorded for several of its workspaces. Nothing is written if the workspace does not
   * exist, or once its purge has started (ADR 0064), when only removing a domain is allowed. Like
   * every write here, it records `defaultRegion` for a workspace that has no Region yet (ADR 0037).
   */
  putOperatorSendingDomain(
    workspaceId: string,
    domain: string,
    write: {
      id: string;
      status: OperatorRecordedSendingDomainStatus;
      at: number;
      /** The domain's parents (`parentDomainsOf`), whose verified claims elsewhere refuse it. */
      parents: readonly string[];
    },
    defaultRegion: string | null,
  ): Promise<"written" | "not_found" | "purge_started" | "conflict">;
  /**
   * Removes the workspace's operator row of the domain if present, leaving a runtime row, which
   * only a removal the runner carries out ends (`startSendingDomainRemoval`, ADR 0039); false,
   * with nothing written, if the workspace does not exist.
   */
  deleteOperatorSendingDomain(
    workspaceId: string,
    domain: string,
    defaultRegion: string | null,
  ): Promise<boolean>;
  /**
   * Records the tenant and its Region in one write (ADR 0037). The Region is
   * `requestedRegion`, else the recorded one, else the default. Nothing is
   * written if the workspace does not exist, if that Region is not in
   * `regions.allowedRegions` (clearing the tenant is never refused for its Region,
   * so a narrowed allowlist cannot hold up a purge), or, for a tenant other than null, once the workspace's purge has
   * started (ADR 0064), when only clearing it is allowed. With no `regions`, the caller passes no
   * `requestedRegion`, and the Region is left unchanged.
   */
  setProviderTenant(
    workspaceId: string,
    providerTenant: string | null,
    requestedRegion: string | null,
    regions: ProviderRegions | null,
  ): Promise<"written" | "not_found" | "region_not_allowed" | "purge_started">;
  /** Records `region` for the workspace if it has no Region, as a write that increments its version. */
  assignProviderRegion(workspaceId: string, region: string): Promise<void>;
  /**
   * Closes the workspace (ADR 0064): records `closedAt` as its closing time unless it is closed
   * already, which keeps the first time. Every call increments the version, so a repeat
   * replicates again. It answers the closing time and the workspace's name; null, with nothing
   * written, if the workspace does not exist.
   */
  closeWorkspace(
    workspaceId: string,
    closedAt: number,
  ): Promise<{ closedAt: number; name: string } | null>;
  /**
   * Reopens the workspace (ADR 0064) in one conditional write that increments the version:
   * `purge_started`, with nothing written, once its purge has started, so a reopen and a purge
   * cannot both succeed. An open workspace is reopened again, which only replicates.
   */
  reopenWorkspace(workspaceId: string): Promise<"reopened" | "purge_started" | "not_found">;
  /**
   * Claims the closure's admin mail (ADR 0064) in one conditional write: true for the first claim
   * while the workspace is closed, false for any later one until a reopen ends the closure, and
   * false for an open or unknown workspace. So admins are mailed once a closure, not at a repeat.
   */
  claimClosureMail(workspaceId: string): Promise<boolean>;
  /**
   * Releases the claim of the closure that began at `closedAt` when an admin's mail failed, so the
   * next close mails again; it changes nothing for another closure, or an open or unknown workspace.
   */
  releaseClosureMail(workspaceId: string, closedAt: number): Promise<void>;
}

/** What starting a workspace's purge found (ADR 0064). */
export type PurgeStart =
  | { outcome: "started"; purgeStartedAt: number }
  | { outcome: "not_closed" }
  | { outcome: "in_grace_period"; closedAt: number }
  | { outcome: "not_found" };

/**
 * The control plane's part of a workspace's purge (ADR 0064): the purge's start, the provider
 * setup the purge waits for the operator to clear, and the deletion of every row the purge
 * covers, which is its last step.
 */
export interface WorkspacePurgeStore {
  /**
   * Records `at` as the purge's start, in one conditional write, if the workspace closed at or
   * before `closedBefore`. A purge that started already keeps its first time and is `started`
   * whatever the time, so a rerun continues it. Nothing is written otherwise. With
   * `SenderSetupStore.reopenWorkspace`'s condition, a reopen and a purge cannot both succeed.
   */
  startPurge(workspaceId: string, at: number, closedBefore: number): Promise<PurgeStart>;
  /**
   * The workspace's provider tenant and its sending domains in a claim-holding status, the ones
   * that can have an identity at the provider (ADR 0039); null when the workspace does not exist.
   * Its other rows have nothing at the provider, and `deleteWorkspace` deletes them.
   */
  providerSetupOf(
    workspaceId: string,
  ): Promise<{ providerTenant: string | null; sendingDomains: string[] } | null>;
  /**
   * Deletes, in one transaction, every control-plane row keyed by the workspace or one of its
   * projects, and each of its members left with no membership, with their sign-in rows. It is
   * refused (rejects, deleting nothing) for a workspace whose purge has not started (`startPurge`).
   * A member is kept if, when it runs, they have another membership or are an admin of any
   * organization, even with no workspace left (ADR 0068). The workspace's organization and its
   * admins are kept; only the link to the workspace is deleted. A deleted user's grants in other
   * workspaces are deleted, and the columns naming them become null: `created_by`, an
   * invitation's `invited_by`, and, in cloud mode, the user of an organization's billing action.
   * Nothing else outside the workspace changes. Deleting a workspace that does not exist changes
   * nothing.
   */
  deleteWorkspace(workspaceId: string): Promise<void>;
}

export interface OutgoingEmail {
  to: string;
  from: string;
  subject: string;
  text: string;
  /**
   * The HTML part, sent beside `text` as `multipart/alternative` (ADR 0054). Absent
   * means a text-only email.
   */
  html?: string;
  /**
   * Message headers the adapter passes to the provider unchanged; today only
   * the RFC 8058 `List-Unsubscribe` pair of marketing mail (ADR 0036). Absent means none.
   */
  headers?: Readonly<Record<string, string>>;
}

/** Send-time tags attached to every send so provider events can be correlated. */
export interface SendTags {
  projectId: string;
  messageId: string;
  attemptId: string;
}

/** Which sending stream a message belongs to; providers keep their reputation apart per stream. */
export type SendStream = "transactional" | "marketing";

/**
 * Provider-neutral facts about a send besides the email and its tags (ADR 0034).
 * An adapter maps them to its own settings (SES: configuration set and `TenantName`).
 */
export interface SendContext {
  stream: SendStream;
  /** The workspace's tenant at the provider; null when it has none. */
  providerTenant: string | null;
  /** The provider Region to send through (ADR 0037); null means the adapter's default Region. */
  providerRegion: string | null;
}

/**
 * The outcome of one send attempt. `providerReason` is the adapter's own code
 * (for example `throttled`, `provider_5xx`); it never carries credentials,
 * addresses, or the provider's message text.
 */
export type SendResult =
  | { status: "accepted"; providerMessageId: string }
  /** A definite refusal of this message: retryable (throttling) or permanent. */
  | { status: "rejected"; retryable: boolean; providerReason: string }
  /** A definite refusal before acceptance that is not about this message: sending paused, credentials, configuration. */
  | { status: "unavailable"; providerReason: string }
  /** The provider may or may not have accepted the message; it is never resent (ADR 0007). */
  | { status: "unknown"; providerReason: string };

export type ProviderEventType =
  | "send"
  | "delivered"
  | "delayed"
  | "hard_bounce"
  | "soft_bounce"
  | "complaint"
  | "reject"
  | "rendering_failure";

export interface NormalizedProviderEvent {
  providerEventId: string;
  type: ProviderEventType;
  providerMessageId: string;
  occurredAt: number;
  tags: SendTags;
  /**
   * Set on a `hard_bounce` the provider raised without attempting delivery,
   * because the address is on one of its suppression lists: the workspace's
   * provider tenant's own (`tenant`), one shared by every tenant of the
   * provider account (`account`), or one the provider keeps across all its
   * customers (`global`) (ADR 0034). An adapter reports any send the provider
   * dropped for such a list this way, whatever the provider called the event
   * (SES also reports account-list drops as complaints).
   */
  suppressionList?: "tenant" | "account" | "global";
}

export interface RawWebhookRequest {
  headers: Record<string, string>;
  body: string;
}

export interface EmailProvider {
  readonly name: string;
  readonly capabilities: { idempotencyKeys: boolean; statusLookup: boolean };
  /** Exactly one attempt, never retried by the adapter. */
  send(email: OutgoingEmail, tags: SendTags, context: SendContext): Promise<SendResult>;
  /** Verifies the provider's event delivery before anything parses it. */
  verifyWebhook(request: RawWebhookRequest): Promise<boolean>;
  normalizeEvents(body: string): NormalizedProviderEvent[];
}

/**
 * What a provider tenant is associated with (ADR 0039): a sending domain's
 * identity, or a stream's sending configuration, which the adapter names
 * (SES: the stream's configuration set in the Region, the one the send path uses).
 */
export type ProvisioningResource =
  { kind: "domain"; domain: string } | { kind: "stream"; stream: SendStream };

/** Tags on a provider tenant or domain. Keys and values are IDs, never personal data. */
export type ProvisioningTags = Readonly<Record<string, string>>;

/** The state of one of the provider's checks of a domain (SES: `VerificationStatus`, DKIM `Status`). */
export type ProviderCheckStatus =
  "pending" | "success" | "failed" | "temporary_failure" | "not_started";

/** A domain's DKIM as the provider set it up (Easy DKIM, ADR 0039). */
export interface ProviderDkim {
  status: ProviderCheckStatus;
  /** Each token is published as the CNAME `<token>._domainkey.<domain>` → `<token>.<signingHostedZone>`. */
  tokens: readonly string[];
  /** The provider's zone for the CNAME targets; it varies by Region and domain. */
  signingHostedZone: string;
}

/** What creating a domain at the provider returns. */
export interface ProviderDomainCreated {
  /** Whether the provider would send from the domain now. */
  verifiedForSending: boolean;
  dkim: ProviderDkim;
}

/** A domain's custom MAIL FROM domain, as the provider reports it (ADR 0039). */
export interface ProviderMailFrom {
  domain: string;
  /** The provider's check of the MAIL FROM domain's MX and SPF records (SES: `MailFromDomainStatus`). */
  status: ProviderCheckStatus;
  /**
   * Whether the provider refuses a message when the MAIL FROM domain's MX fails, rather
   * than send it with the provider's own MAIL FROM (SES: `BehaviorOnMxFailure`
   * `REJECT_MESSAGE`). `setMailFrom` always sets it; false means someone else changed it.
   */
  rejectOnMxFailure: boolean;
}

/** A domain at the provider, as `getDomain` reads it. */
export interface ProviderDomain extends ProviderDomainCreated {
  verification: ProviderCheckStatus;
  /** The custom MAIL FROM domain; null when none is set. */
  mailFrom: ProviderMailFrom | null;
  tags: ProvisioningTags;
}

/** A provider tenant, as `getTenant` reads it. */
export interface ProviderTenant {
  tags: ProvisioningTags;
}

/** The tenants a domain is associated with. */
export interface DomainTenants {
  /** Tenant names, at most one page of them. */
  tenants: readonly string[];
  /**
   * True when the provider says the list goes on, so `tenants` cannot be taken as all of
   * them: the caller treats the domain as associated with a tenant it has not seen.
   */
  more: boolean;
}

/**
 * A provider call that did not take its normal course (ADR 0039). `providerReason`
 * is the adapter's code, never the provider's message text, an ARN, or an account ID.
 */
export type ProvisioningFailure =
  /** The provider refused the call for its rate limit; nothing changed. */
  | { status: "throttled"; providerReason: string }
  /** The installation cannot make the call now: credentials, permissions, configuration, or a quota; nothing changed. */
  | { status: "unavailable"; providerReason: string }
  /** A definite refusal of this request, such as an invalid name; nothing changed. */
  | { status: "rejected"; providerReason: string }
  /** The call may or may not have taken effect: a timeout, connection error, 5xx, or unreadable response. */
  | { status: "unknown"; providerReason: string };

/**
 * The answers an operation may have besides `ok` and the failures, each naming the
 * state the call met, with what the answer carries.
 */
export interface ProvisioningAnswers {
  already_exists: Record<never, never>;
  not_found: Record<never, never>;
  /**
   * `getDomain` only: the credential may not read the domain, which may exist. On
   * adoption the runner reads it as a domain outside this installation's reach; a
   * refusal of any other call, or of credentials that do not work at all, is `unavailable`.
   */
  access_denied: { providerReason: string };
}
export type ProvisioningAnswer = keyof ProvisioningAnswers;

/** The outcome of one provider call: `ok` with its result, one of the operation's answers `A`, or a failure. */
export type ProvisioningOutcome<T, A extends ProvisioningAnswer = never> =
  | { status: "ok"; value: T }
  | (A extends ProvisioningAnswer ? { status: A } & ProvisioningAnswers[A] : never)
  | ProvisioningFailure;

/**
 * Creates and reads a workspace's tenant and sending domains at the email
 * provider (ADR 0039), apart from `EmailProvider`: other credentials, other
 * limits, and never on the send path. Each operation is exactly one provider
 * call, never retried by the adapter, and keyed by name, so repeating a call
 * whose outcome was `unknown` is safe: a create that took effect answers
 * `already_exists`, an association is the same state written twice, a delete
 * answers `not_found`. A Region the installation does not allow makes no call
 * and is `unavailable`.
 */
export interface ProviderProvisioning {
  readonly name: string;
  createTenant(
    region: string,
    tenant: string,
    tags: ProvisioningTags,
  ): Promise<ProvisioningOutcome<null, "already_exists">>;
  getTenant(
    region: string,
    tenant: string,
  ): Promise<ProvisioningOutcome<ProviderTenant, "not_found">>;
  /** `not_found`: the tenant, the domain, or the stream's configuration is missing. */
  associate(
    region: string,
    tenant: string,
    resource: ProvisioningResource,
  ): Promise<ProvisioningOutcome<null, "already_exists" | "not_found">>;
  /** `not_found`: there was no such association. */
  disassociate(
    region: string,
    tenant: string,
    resource: ProvisioningResource,
  ): Promise<ProvisioningOutcome<null, "not_found">>;
  /** `not_found`: the domain is not at the provider. */
  listTenantsOf(
    region: string,
    domain: string,
  ): Promise<ProvisioningOutcome<DomainTenants, "not_found">>;
  createDomain(
    region: string,
    domain: string,
    tags: ProvisioningTags,
  ): Promise<ProvisioningOutcome<ProviderDomainCreated, "already_exists">>;
  /** `access_denied`: see `ProvisioningAnswers`. */
  getDomain(
    region: string,
    domain: string,
  ): Promise<ProvisioningOutcome<ProviderDomain, "not_found" | "access_denied">>;
  /**
   * Sets the domain's custom MAIL FROM domain, refusing messages when its MX fails
   * (`rejectOnMxFailure`). A repeat writes the same state, and after the provider's check
   * failed it starts the check again, as ADR 0039's repair relies on; another name
   * replaces the old one. `not_found`: the domain is not at the provider.
   */
  setMailFrom(
    region: string,
    domain: string,
    mailFromDomain: string,
  ): Promise<ProvisioningOutcome<null, "not_found">>;
  /** `rejected` while a tenant is still associated with the domain: disassociate first. */
  deleteDomain(region: string, domain: string): Promise<ProvisioningOutcome<null, "not_found">>;
}

/**
 * The name of each `ProviderProvisioning` operation, as fakes and pacing records name a
 * call. Derived from the interface, whose members are all calls but `name`, so a new
 * operation cannot be left out.
 */
export type ProvisioningOperation = Exclude<keyof ProviderProvisioning, "name">;

/** What our last DNS check saw of a record, as the domain row keeps it for the API and dashboard. */
export interface RecordedDnsState {
  purpose: DnsRecordPurpose;
  name: string;
  state: DnsRecordState;
}

/** A domain's DNS check job, as `ProvisioningStore.dnsCheckOf` reads it. */
export interface DnsCheckJob {
  dueAt: number;
  /** Until when a runner holds it, or null: while held, its result comes without a move. */
  leasedUntil: number | null;
}

/** A sending domain's row as the provisioning runner reads it (ADR 0039). */
export interface ProvisionedDomain {
  id: string;
  /** In the normal form of `normalizeSendingDomain`. */
  domain: string;
  status: SendingDomainStatus;
  managedBy: SendingDomainManager;
  ownershipToken: string | null;
  mailFromDomain: string | null;
  removalReason: SendingDomainRemovalReason | null;
  failureReason: string | null;
  waitingReason: SendingDomainWaitingReason | null;
  claimedAt: number | null;
  /** The end of the current window: `pending_ownership`'s 72 hours, or the provider's in `pending_dns`. */
  expiresAt: number | null;
  verifiedAt: number | null;
  lastCheckedAt: number | null;
  identityCreatedAt: number | null;
  lastUnknownCreateAt: number | null;
  dkimMissingChecks: number;
  /** The DKIM the provider set up, recorded at create or adoption; null before. */
  dkim: { tokens: readonly string[]; signingHostedZone: string } | null;
  /** What the last DNS check saw of each record it looked at. */
  recordStates: readonly RecordedDnsState[];
  /**
   * Since when our check finds a required record of this verified domain missing, mismatched, or
   * proxied (ADR 0039's amendment of 2026-11-29): the warning the API and dashboard show. Null
   * while every record is seen, and on a domain that is not verified.
   */
  dnsWarningSince: number | null;
}

/** The workspace of a provisioning job, as its step reads it. */
export interface ProvisioningWorkspace {
  id: string;
  providerTenant: string | null;
  providerRegion: string;
  senderVersion: number;
  replicatedSenderVersion: number;
  closed: boolean;
}

/**
 * A provisioning job the runner holds a lease on (ADR 0039), with its workspace and, for a domain
 * job, its domain row. Every write of its step is conditional on `id` and `leaseOwner`, so a job a
 * removal replaced, or one whose lease another tick took, records nothing.
 */
export interface ClaimedProvisioningJob {
  id: string;
  workspaceId: string;
  /** The job's domain, or null for a workspace job. */
  domainId: string | null;
  kind: ProvisioningJobKind;
  /** Where a job of several calls or phases is; core's own encoding. */
  step: string | null;
  /** The `sender_version` a `replicate` job, or a `remove_domain` of a domain that left `verified`, waits for. */
  version: number | null;
  attempts: number;
  /** Runs in a row whose outcome the runner did not learn (a lost lease, a thrown step), apart from `attempts`. */
  unsettledAttempts: number;
  firstAttemptedAt: number | null;
  /** `remove_domain`: until when it waits for the replicas, after which it goes on with an alert. */
  waitUntil: number | null;
  /** When the job last raised its repeating alert (`remove_domain`'s daily one). */
  alertedAt: number | null;
  leaseOwner: string;
  /** True when an earlier lease ran out with the job unfinished, so its call's outcome is not known. */
  leaseExpired: boolean;
  workspace: ProvisioningWorkspace;
  domain: ProvisionedDomain | null;
}

/** A provisioning job, by what its writes are conditional on. */
export type ProvisioningJobRef = Pick<
  ClaimedProvisioningJob,
  "id" | "workspaceId" | "domainId" | "leaseOwner"
>;

/** The job a step writes in place of its own, keeping its ID; attempts start again. */
export interface NextProvisioningJob {
  kind: ProvisioningJobKind;
  step: string | null;
  nextAt: number;
  /** For `remove_domain`: wait for the workspace's `sender_version` as this commit leaves it. */
  waitForReplicasUntil?: number;
}

/** The fields of a domain row a step changes; absent ones are kept. */
export interface ProvisionedDomainChange {
  status?: SendingDomainStatus;
  removalReason?: SendingDomainRemovalReason | null;
  failureReason?: string | null;
  waitingReason?: SendingDomainWaitingReason | null;
  expiresAt?: number | null;
  verifiedAt?: number | null;
  lastCheckedAt?: number;
  dkimMissingChecks?: number;
  recordStates?: readonly RecordedDnsState[];
  dnsWarningSince?: number | null;
  /** Clears the provider facts once the identity is confirmed deleted. */
  identityDeleted?: true;
  /** Deletes the row once its job is done: a removal by the user ends with nothing kept. */
  deleteRow?: true;
}

/** The facts about the provider a step records even when its job is no longer current (ADR 0039). */
export interface ProviderFacts {
  identityCreatedAt?: number;
  lastUnknownCreateAt?: number;
  dkim?: { tokens: readonly string[]; signingHostedZone: string };
}

/** What one step of a job records, in one conditional write (ADR 0039, "A step's result is written only if its job is still current"). */
export interface ProvisioningStepCommit {
  /** When the step ran. */
  at: number;
  /** The domain's status the step read; nothing is written if it changed. */
  expectedStatus?: SendingDomainStatus;
  /**
   * With `expectedStatus`, the removal reason the step read: nothing is written if it changed (a
   * user's removal of a domain being revoked or expired, which then deletes it).
   */
  expectedRemovalReason?: SendingDomainRemovalReason | null;
  domain?: ProvisionedDomainChange;
  /** Written whether or not the job is still current. */
  facts?: ProviderFacts;
  /** The job that replaces this one, or null when the job is done and deleted. */
  next: NextProvisioningJob | null;
  /**
   * Increments the workspace's `sender_version` and writes its `replicate` job for the new version
   * (`replicateJobId` names it when none exists): set when the domain enters or leaves `verified`.
   */
  versioned?: { replicateJobId: string };
  /** `tenant`: records the workspace's provider tenant, which is a versioned write. */
  providerTenant?: string;
  /**
   * `tenant` done: writes a `create_domain` job due at `at` for each `provisioning` domain of the
   * workspace without a job; the store makes their IDs.
   */
  startWaitingDomains?: { at: number };
  /** `tenant` failed: each `provisioning` domain without a job goes to `failed` with this reason. */
  failWaitingDomains?: { failureReason: string };
  alerts: readonly ProvisioningAlertOccurrence[];
}

/** What a commit did: `stale` when its job was replaced or released, so only its facts were written. */
export interface ProvisioningCommitResult {
  outcome: "committed" | "stale";
  /** The outbox IDs of the alerts it wrote, to raise after the commit. */
  alertIds: readonly number[];
}

/** A retry of the same job later: nothing but the job and the facts change. */
export interface ProvisioningRetry {
  nextAt: number;
  attempts: number;
  /** The runs in a row whose outcome was not learnt; absent, a provider answered, and they start again. */
  unsettledAttempts?: number;
  firstAttemptedAt: number | null;
  providerReason: string | null;
  /** The step to retry from, when it differs from the job's. */
  step?: string | null;
  alertedAt?: number;
  facts?: ProviderFacts;
  alerts?: readonly ProvisioningAlertOccurrence[];
}

/**
 * The claim step's answer (ADR 0039): the claim, a claim another workspace holds, a claim the
 * workspace's limits leave no room for, or a job no longer current.
 */
export type OwnershipClaim = "claimed" | "held_elsewhere" | "limit_reached" | "stale";

/** An unraised occurrence in the control plane's alert outbox. */
export interface StoredProvisioningAlert {
  id: number;
  occurrence: ProvisioningAlertOccurrence;
}

/** What `sendingDomains.add` writes (ADR 0039), as `ProvisioningStore.addSendingDomain` takes it. */
export interface SendingDomainAdd {
  /** In the normal form of `normalizeSendingDomain`. */
  domain: string;
  /** `<MAIL_FROM_LABEL>.<domain>`, recorded on the row (ADR 0039's amendment of 2026-11-28). */
  mailFromDomain: string;
  /** The new row's ID; unused when an `expired` or `failed` row starts again. */
  id: string;
  ownershipToken: string;
  /** The `check_ownership` job's ID. */
  jobId: string;
  /** The workspace's `replicate` job, when recording its Region makes the write versioned. */
  replicateJobId: string;
  at: number;
  /** The end of `pending_ownership`'s 72 hours. */
  expiresAt: number;
  /** The UTC day the add counts in (`floor(at / 86_400_000)`). */
  day: number;
  limits: SendingDomainLimits;
  /** The Region recorded for a workspace that has none (ADR 0037); null where none is configured. */
  defaultRegion: string | null;
}

/**
 * What `addSendingDomain` did: `added` (a new row, or one started again), `unchanged` (a row
 * neither `removing`, `expired`, nor `failed`), or why it wrote nothing: the row is `removing`;
 * the domain is the MAIL FROM name of one of the workspace's domains, or its MAIL FROM name is one
 * of them (`mail_from_conflict`); a limit; or no such workspace.
 */
export type SendingDomainAddResult =
  | { outcome: "added" | "unchanged"; domain: ProvisionedDomain; region: string | null }
  | {
      outcome:
        "removing" | "mail_from_conflict" | "domain_limit_reached" | "rate_limited" | "not_found";
    };

/** What starting a domain's removal did (ADR 0039, `sendingDomains.remove` and the operator's `DELETE`). */
export type SendingDomainRemovalStart =
  /** A claim-holding row is `removing`, its job replaced by `remove_domain`; repeated, it stays so. */
  | "removing"
  /** A row that held no claim (`pending_ownership`, `expired`, `failed`) was deleted with its job. */
  | "deleted"
  | "not_found";

/**
 * The control plane's provisioning state (ADR 0039): the job table, the domain rows' lifecycle, the
 * claim, and the alert outbox. The runner of a Region claims its jobs here; each step's outcome is
 * one conditional write, so a removal that replaced a job while its call was in flight is never
 * undone. Every read and write past the claim names the job's workspace, or a domain within it.
 */
export interface ProvisioningStore {
  /**
   * Leases the job due first among the workspaces whose recorded Region is `region`: due at or
   * before `now`, not leased, or leased until before `now` (`leaseExpired`). A closed workspace's
   * jobs are taken only if they are `remove_domain` or `replicate` (ADR 0039, workspace closure).
   */
  claimNextJob(input: {
    region: string;
    now: number;
    leaseOwner: string;
    leaseUntil: number;
  }): Promise<ClaimedProvisioningJob | null>;
  /** When the next job of the Region the runner may take is due, leased or not; null when none. */
  nextJobAt(region: string): Promise<number | null>;
  /** Writes the step's outcome if the job is still current, and its facts in any case. */
  commitStep(
    job: ProvisioningJobRef,
    commit: ProvisioningStepCommit,
  ): Promise<ProvisioningCommitResult>;
  /** Releases the job to run again at `retry.nextAt`, if it is still current; facts in any case. */
  retryJob(job: ProvisioningJobRef, retry: ProvisioningRetry): Promise<ProvisioningCommitResult>;
  /**
   * Answers only yes or no (the claim check, an exception of the Tenant model): whether a
   * workspace other than `workspaceId` holds a claim on `domain` or on `mailFromDomain`, or a
   * verified claim on one of `parents`, which counts operator rows as claims (`held`); and whether
   * one holds a claim on a subdomain of `domain` or an unverified one on a parent (`overlap`, an
   * operator alert only). Neither answer names a workspace or a row.
   */
  claimsElsewhere(input: {
    workspaceId: string;
    domain: string;
    mailFromDomain: string;
    parents: readonly string[];
  }): Promise<{ held: boolean; overlap: boolean }>;
  /**
   * Takes the claim of the job's `pending_ownership` domain, moving it to `provisioning` with
   * `next` as its job (null: the job is deleted, for a domain that waits for its workspace's
   * `tenant` job, which `tenantJobId` writes if the workspace has none). The partial unique index
   * decides a race; a claim held elsewhere, by the same rule as `claimsElsewhere`'s `held`, is
   * refused with nothing written. So is a claim that would pass `limits` on the workspace's runtime
   * claims (`limit_reached`), counted in the same write, so domains proven together cannot pass
   * them together.
   */
  claimOwnership(
    job: ProvisioningJobRef,
    claim: {
      domainId: string;
      at: number;
      mailFromDomain: string;
      parents: readonly string[];
      next: NextProvisioningJob | null;
      tenantJobId: string | null;
      alerts: readonly ProvisioningAlertOccurrence[];
      limits: SendingDomainLimits;
    },
  ): Promise<{ outcome: OwnershipClaim; alertIds: readonly number[] }>;
  /**
   * Ends a `replicate` run that took `version` everywhere: records it as the workspace's
   * `replicated_sender_version` (never lowering it), and deletes the job if its version is still
   * the workspace's; otherwise the job runs again at `rerunAt` for the newer version.
   */
  finishReplication(
    job: ProvisioningJobRef,
    finished: { version: number; rerunAt: number },
  ): Promise<"done" | "again" | "stale">;
  /**
   * Starts the removal of the workspace's runtime domain `domainId` (ADR 0039): a claim-holding row
   * goes to `removing` with reason `removed`, its job replaced by `remove_domain` under `jobId`
   * (due at `at`), and if it was `verified` the write is versioned and the job waits for the
   * replicas until `replicaWaitUntil`. A replaced `create_domain` that was leased or attempted
   * records `last_unknown_create_at` at `at`. A row already `removing` keeps its job and takes
   * reason `removed`. A row that holds no claim is deleted with its job. An operator row is not
   * touched (`not_found`).
   */
  startRemoval(
    workspaceId: string,
    domainId: string,
    write: { jobId: string; replicateJobId: string; at: number; replicaWaitUntil: number },
  ): Promise<SendingDomainRemovalStart>;
  /** The workspace's runtime row of the normalized `domain`, or null. */
  runtimeDomainOf(workspaceId: string, domain: string): Promise<ProvisionedDomain | null>;
  /** The workspace's sending domains, its runtime and operator rows, by name (the `sendingDomains.*` actions). */
  sendingDomainsOf(workspaceId: string): Promise<ProvisionedDomain[]>;
  /**
   * The workspace's row of the domain with this ID, or of this normalized name, runtime or
   * operator, with the workspace's recorded Region; null when it has none.
   */
  sendingDomainOf(
    workspaceId: string,
    by: { id: string } | { domain: string },
  ): Promise<{ domain: ProvisionedDomain; region: string | null } | null>;
  /**
   * Adds a runtime domain for `sendingDomains.add` (ADR 0039) in one conditional write: a new row,
   * or the workspace's `expired` or `failed` row of it started again, in `pending_ownership` with
   * `add.ownershipToken`, its `check_ownership` job due at `add.at`, and the day's adds counted.
   * The limits are checked in the same write, so concurrent adds cannot pass them together. A row
   * in another status is returned unchanged and counts as no add. A workspace without a Region
   * gets `add.defaultRegion`, as a versioned write (ADR 0037).
   */
  addSendingDomain(workspaceId: string, add: SendingDomainAdd): Promise<SendingDomainAddResult>;
  /**
   * The workspace's runtime domains as the limits count them, and its adds on UTC day `day`
   * (`sendingDomains.add` reads them before it screens); null for an unknown workspace.
   */
  sendingDomainCounts(
    workspaceId: string,
    day: number,
  ): Promise<(SendingDomainCounts & { addsToday: number }) | null>;
  /** Counts an add the screen refused on UTC day `day` as one of the day's adds. */
  countRefusedAdd(workspaceId: string, day: number): Promise<void>;
  /**
   * The domain's DNS check, the job `sendingDomains.verify` may bring forward: `check_ownership`, or
   * `check_verification` in its DNS phase. When it is due, and whether a runner holds it now; null
   * when the domain has no such job, as while a step that calls the provider is its job.
   */
  dnsCheckOf(workspaceId: string, domainId: string): Promise<DnsCheckJob | null>;
  /**
   * Moves the domain's DNS check (`check_ownership`, or `check_verification` in its DNS phase) to be
   * due at `at`, unless it is leased or due already (`sendingDomains.verify`); whether it moved. A
   * lease that ran out needs no move: a job is only claimed once due, so it is due already. No
   * job that calls the provider is moved: each such step keeps its paced schedule.
   */
  bringCheckForward(workspaceId: string, domainId: string, at: number): Promise<boolean>;
  /**
   * Writes an occurrence that no job raised (`provisioning:screening:failed`) to the alert outbox,
   * for the runner of the workspace's Region to raise, once per workspace and incident key: an
   * occurrence whose incident window already has the workspace's row writes none, so a burst is
   * handed to raising once a window. Raising still dedupes incidents itself (ADR 0038). A workspace without a Region gets `defaultRegion` first, as
   * `addSendingDomain` does. Answers the workspace's Region, or null.
   */
  recordAlert(
    occurrence: ProvisioningAlertOccurrence,
    region: { defaultRegion: string | null; replicateJobId: string },
  ): Promise<string | null>;
  /** Up to `limit` unraised outbox rows of the Region's workspaces that occurred before `before`, oldest first. */
  unraisedAlerts(region: string, before: number, limit: number): Promise<StoredProvisioningAlert[]>;
  /** Marks outbox rows as raised. */
  markAlertsRaised(ids: readonly number[], at: number): Promise<void>;
  /**
   * Claims the one admin mail of a domain's DNS warning (ADR 0039's amendment of 2026-11-29): true
   * once while the warning stands, so a repeat check mails no one again; false otherwise.
   */
  claimDnsWarningMail(workspaceId: string, domainId: string, at: number): Promise<boolean>;
  /** Releases the claim of the mail claimed at `at` when no admin got it, so the next check mails again. */
  releaseDnsWarningMail(workspaceId: string, domainId: string, at: number): Promise<void>;
}

/** A cap on calls of some operations within a window (ADR 0039's amendment of 2026-11-29). */
export interface ProvisioningCallLimit {
  operations: readonly ProvisioningOperation[];
  windowMs: number;
  max: number;
}

/**
 * The pacing of a Region's provider calls (ADR 0039): when the last call started, the interval
 * the next waits for (widened by throttling), and the recent calls the call limits count. The
 * runner writes it before each call, so a wake or a restart cannot shorten the interval.
 */
export interface ProvisioningPacing {
  lastCallAt: number | null;
  intervalMs: number;
  recentCalls: readonly { at: number; operation: ProvisioningOperation }[];
}

/** Where a Region's runner keeps its pacing durably (on Cloudflare, its Durable Object's storage). */
export interface ProvisioningPacingStore {
  read(): Promise<ProvisioningPacing | null>;
  write(pacing: ProvisioningPacing): Promise<void>;
}

/**
 * Mail the system itself sends to a person (approval links, account mail),
 * never to a workspace's customers (ADR 0029). The sender is the installation's
 * configured system address, not part of the mail.
 */
export interface SystemMail {
  to: string;
  subject: string;
  text: string;
  /** An HTML alternative to `text`. */
  html?: string;
}

/**
 * The outcome of one attempt to send a system mail, in the terms of
 * `SendResult`. `providerReason` is the adapter's own code; it never carries an
 * address, the mail's content, or the service's message text.
 */
export type SystemMailResult =
  | { status: "accepted"; providerMessageId: string }
  /** The mail definitely did not reach the recipient, so sending it again cannot duplicate it. */
  | { status: "rejected"; providerReason: string }
  /** The mail may or may not have reached the recipient. */
  | { status: "unknown"; providerReason: string };

/**
 * Sends system mail (ADR 0029), apart from workspace mail: no send state
 * machine, budget, metering, or provider events.
 */
export interface SystemMailer {
  /** Exactly one attempt, never retried by the adapter. Returns a failure; never throws. */
  send(mail: SystemMail): Promise<SystemMailResult>;
}

/**
 * Who gets a link to a send approval and may decide it: an `Approver`, or the
 * `caller` pseudo-approver of `response` delivery, which has no address.
 */
export interface ApprovalRecipient {
  id: string;
}

/** One recipient's link to a send approval, with the secret that goes into its URL fragment. */
export interface ApprovalLinkToDeliver<R extends ApprovalRecipient = ApprovalRecipient> {
  linkId: string;
  recipient: R;
  secret: string;
}

/** What a recipient is asked to approve, and the link each recipient gets. */
export interface ApprovalDeliveryRequest<R extends ApprovalRecipient = ApprovalRecipient> {
  projectId: string;
  approval: SendApprovalRecord;
  workflowName: string;
  definition: WorkflowDefinition;
  links: readonly ApprovalLinkToDeliver<R>[];
}

export interface ApprovalDeliveryResult {
  /** The links that reached their recipient; only these get a mailed time. */
  deliveredLinkIds: readonly string[];
  /** The caller's link for the `approvalLink` field of the API response with `response` delivery; else null. */
  approvalLink: string | null;
}

/**
 * Hands the links of a send approval to their recipients (ADR 0033), selected
 * by `SEND_APPROVAL_DELIVERY`. Called outside any transaction. It does not
 * choose the recipients: an `ApprovalRecipients` source does, paired with it
 * where it is wired.
 */
export interface ApprovalDelivery<R extends ApprovalRecipient = ApprovalRecipient> {
  /**
   * Delivers each link to its recipient; a failure leaves the link out of `deliveredLinkIds`, never throws.
   * A property, not a method, so its parameter is checked strictly: a delivery that needs an
   * address cannot take recipients without one.
   */
  deliver: (request: ApprovalDeliveryRequest<R>) => Promise<ApprovalDeliveryResult>;
}

/**
 * The recipients of a project's approval links, who are also the only ones
 * whose links may decide (ADR 0033): the `caller` with `response` delivery,
 * else the workspace's admins, or `ADMIN_EMAILS` on a self-hosted installation.
 */
export type ApprovalRecipients<R extends ApprovalRecipient = ApprovalRecipient> = (
  scope: ProjectScope,
) => Promise<readonly R[]>;

/** The unrevoked API key a request's key hashes to: its stored ID, its project, and its last use. */
export interface ApiKeyMatch {
  keyId: string;
  project: ProjectRef;
  /** The recorded last use, at most a few minutes behind the real one; null if never used. */
  lastUsedAt: number | null;
}

/** A use of an API key to record (ADR 0026), and the recorded time that makes it unneeded. */
export interface ApiKeyUse {
  projectId: string;
  keyId: string;
  /** When the key authenticated the request. */
  at: number;
  /** A recorded use later than this is recent enough: nothing is written. */
  unlessUsedAfter: number;
}

/**
 * The ID and time of the change a recorded write records (ADR 0057). The write records it only
 * when it changes a row, in the same batch or transaction.
 */
export interface ChangeStamp {
  id: string;
  createdAt: number;
}

/** An API key to store (ADR 0026): its hash and redacted form, never its plaintext. */
export interface NewApiKey {
  id: string;
  /** A name for people; null without one. */
  name: string | null;
  keyHash: string;
  prefix: string;
  last4: string;
  createdAt: number;
  /** The `apiKeys.create` call's idempotency key, unique per project; null without one. */
  idempotencyKey: string | null;
}

/**
 * A project's API keys in the control plane (ADR 0026, ADR 0041). Each write
 * is made by `actor`, a signed-in user, and holds only while they are an
 * admin of the scope's workspace at write time: a caller demoted or removed
 * while a request is in flight writes nothing (`actor_not_admin`). A write that
 * stores or revokes a key records it as the workspace change `change` (ADR
 * 0057), by `actor`, in the same transaction; one that writes nothing records
 * nothing.
 */
export interface ApiKeyStore {
  /**
   * Stores a key of the scope's project, created by `actor`. With an
   * idempotency key that already made a key of this project, nothing is
   * written and `duplicate` gives that key; a key is never matched across
   * projects.
   */
  create(
    scope: ProjectScope,
    actor: string,
    key: NewApiKey,
    change: ChangeStamp,
  ): Promise<
    { status: "created" | "duplicate"; key: ApiKeyRecord } | { status: "actor_not_admin" }
  >;
  /** The project's keys, revoked ones included, oldest first. */
  list(scope: ProjectScope): Promise<ApiKeyRecord[]>;
  /**
   * Revokes the project's key with this ID, so it stops authenticating at
   * once. Revoking a revoked key writes nothing and gives it as it is; an ID
   * that names no key of this project is `not_found`.
   */
  revoke(
    scope: ProjectScope,
    actor: string,
    keyId: string,
    revokedAt: number,
    change: ChangeStamp,
  ): Promise<
    | { status: "revoked"; key: ApiKeyRecord }
    | { status: "not_found" }
    | { status: "actor_not_admin" }
  >;
}

/**
 * The workspace changes of the control plane (ADR 0057): those of a project's API keys, and of
 * its workspace's members.
 */
export interface WorkspaceChangeStore {
  /**
   * The changes of the scope's workspace that are of the scope's project or of no project, the
   * newest first (ties by ID, descending), after `after`, reading at most `limit` rows of each of
   * the two, whatever the number of projects. A row this build cannot read (a kind or principal
   * of a newer build) is left out, so the read says where it stopped, as the project store's does.
   */
  list(
    scope: ProjectScope,
    page: { limit: number; after: PagePosition | null },
  ): Promise<PageRead<WorkspaceChangeRecord>>;
}

/** The source a lease grant draws from (ADR 0063): the organization's allowance, or one credit grant. */
export type LeaseSource = { kind: "allowance" } | { kind: "credit"; creditGrantId: string };

/**
 * Units of an organization's send budget lent to one project store (ADR 0013, ADR 0063, ADR 0068).
 * It draws from exactly one source and expires no later than the end of its allowance period or
 * its credit grant.
 */
export interface LeaseGrant {
  grantId: string;
  amount: number;
  /** Milliseconds since the Unix epoch; no reservation is made from the lease from then on. */
  expiresAt: number;
  source: LeaseSource;
}

/** What a lease request gets: a grant, nothing because no source has units left, or nothing ever again. */
export type LeaseRequestOutcome =
  { outcome: "granted"; grant: LeaseGrant } | { outcome: "exhausted" } | { outcome: "purged" };

/**
 * What a lease report gets: recorded (also when it changed nothing), or refused because the
 * grant is not this project's or has not expired yet. A purged workspace's report records nothing
 * and is answered recorded.
 */
export type LeaseReportOutcome =
  { outcome: "recorded" } | { outcome: "refused"; reason: "unknown_grant" | "not_expired" };

/** Where an allowance comes from (ADR 0068): a paid subscription, or the operator (ADR 0063). */
export type AllowanceSource = "paid" | "operator";

/**
 * The organization's effective allowance as the control plane pushes it (ADR 0068): its source,
 * its emails, and its allowance period, which the source and start name. The budget lends from it
 * only from `start` until `end`, and nothing from any allowance after `end` until the next push.
 */
export interface AllowancePush {
  source: AllowanceSource;
  /** Emails in the allowance period; 0 when the organization has no allowance. */
  emails: number;
  /** Milliseconds since the Unix epoch. */
  start: number;
  /** Milliseconds since the Unix epoch; a refund may push it into the past. */
  end: number;
  /** The organization's push version; only a newer one is applied (ADR 0035, ADR 0068). */
  version: number;
}

/**
 * What an allowance push did: applied, which includes a version not newer than the one held
 * (changing nothing); or refused, for a push that would begin a new count after its end or with a
 * start not later than the latest the budget holds for its source. A refused push is not retried;
 * it takes its version, and the current count stops lending (ADR 0068).
 */
export type AllowancePushOutcome =
  { outcome: "applied" } | { outcome: "refused"; reason: "ended" | "earlier_start" };

/**
 * A credit grant as the control plane pushes it (ADR 0063). The control plane holds the record
 * (`CreditGrant`, recorded through `CreditGrantStore`); the push carries its `id`, `amount`, and
 * `expiresAt` unchanged. It is keyed by the grant's `id`, which is derived from its organization
 * and `idempotencyKey`: the store has already settled a repeated purchase or operator request to one
 * grant before any push, and a request resent after a restore of the control plane lost the grant
 * carries the same `id`, which the budget has counted.
 */
export interface CreditGrantPush {
  /** The control plane's `CreditGrant.id`. */
  creditGrantId: string;
  amount: number;
  /** Milliseconds since the Unix epoch. */
  expiresAt: number;
}

/** The most a credit grant lends in all once a refund or dispute voided units of it (ADR 0063, amendment of 2026-12-09). */
export interface CreditGrantCap {
  /** The control plane's `CreditGrant.id`. */
  creditGrantId: string;
  /** A whole number of at least 0: the grant's amount less its voided units. */
  amount: number;
}

/** What an organization's budget has left to lend now. */
export interface BudgetBalance {
  /** The allowance period last pushed and its units not lent; null before any push. */
  allowance: (AllowancePush & { left: number }) | null;
  /** The organization's units of unexpired credit grants not lent. */
  credits: { left: number };
}

/**
 * A workspace's send budget as its project stores use it (ADR 0013, ADR 0063, ADR 0068): one place
 * decides how many emails the stores of the workspace's organization may send. Only cloud mode has
 * one. Self-hosted installations have no budget (ADR 0013), so they have no implementation of this
 * port and their send path reserves nothing. The project is named by its own scope; the
 * implementation finds its workspace's organization, whose budget it draws on.
 */
export interface WorkspaceBudget {
  /**
   * Lends units to the project: from its organization's allowance first, then from its
   * organization's credit grant that expires first; never from another organization's. A grant
   * draws from one source only, so it is smaller rather than mixed
   * when that source runs low. The same key from the same project returns the same grant, even
   * once it has expired or its period has ended, so the project persists a fresh key before each
   * request and retries with it; a new key is a new request. Every grant is reported once it has
   * expired, else its units stay lent. Throws on an empty key or one over
   * `MAX_LEASE_KEY_LENGTH` characters.
   */
  requestLease(scope: ProjectScope, idempotencyKey: string): Promise<LeaseRequestOutcome>;
  /**
   * Reports an expired lease with the number of its units the project consumed (ADR 0013); the
   * rest go back to its source if the source still lends (its allowance period's count while the
   * budget holds it, or an unexpired credit grant), else they lapse. Repeating it is a no-op; a lower count later (a
   * suppression-drop reversal) gives back the difference; a higher one changes nothing.
   * `not_expired` is answered by the budget's clock: the project reports again later. Throws on
   * a count that is not a whole number within the lease.
   */
  reportLease(scope: ProjectScope, grantId: string, consumed: number): Promise<LeaseReportOutcome>;
  /**
   * Asks to be woken once units are there again: an allowance increase, a new allowance period,
   * a credit grant of the project's organization, or units given back. A project is woken at least once per registration; a failed
   * wake is retried, so waking is idempotent on the project's side.
   */
  registerWaiting(scope: ProjectScope): Promise<void>;
}

/**
 * An organization's send budget as the control plane uses it (ADR 0063, ADR 0064, ADR 0068): the
 * allowance and a credit grant are pushed to the organization; a purge is addressed by its
 * workspace, which the implementation resolves to its organization. Pushes are idempotent and may
 * arrive late, out of order, or twice, as the sender replica's do (ADR 0035); they throw on
 * invalid input.
 */
export interface WorkspaceBudgetControl {
  pushAllowance(organizationId: string, push: AllowancePush): Promise<AllowancePushOutcome>;
  /**
   * Adds the credit grant to the organization's budget once, for every project of its
   * workspaces; a repeated push for the same ID changes nothing, whatever its amount or expiry
   * (the first push wins), and answers `applied: false`, so `CreditGrantStore` can push again on
   * `duplicate` or a resync. Voiding a grant's unused units is `capCreditGrant`.
   */
  pushCreditGrant(organizationId: string, push: CreditGrantPush): Promise<{ applied: boolean }>;
  /**
   * Lowers what the credit grant lends in all, the units already lent included, to `amount` (ADR
   * 0063, amendment of 2026-12-09: a refund or dispute voids a purchase's unused units); never
   * raises it, so a repeated or older cap changes nothing. Units already lent stay lent, and none
   * is reclaimed: the grant lends nothing more until what is lent of it falls below the cap, so a
   * unit given back beyond it lapses. `applied: false` when the budget holds no such grant.
   * `withdrawn` is how many units the grant could still lend that this cap took away: its amount
   * before, less the larger of the cap and what is lent of it. Units lent then and given back later
   * lapse too, so it is a lower bound of the unused units voided.
   */
  capCreditGrant(
    organizationId: string,
    cap: CreditGrantCap,
  ): Promise<{ applied: boolean; withdrawn: number }>;
  balance(organizationId: string): Promise<BudgetBalance>;
  /**
   * Removes the workspace's share of its organization's budget and leaves its tombstone there
   * (ADR 0064, ADR 0068): deletes its waiting entries and closes its leases as consumed, so its
   * units stay counted. Its projects' leases are then refused as purged. The organization's credit
   * grants stay, for its other workspaces. A workspace with no organization holds nothing, so it
   * is done at once. Repeating it is a no-op.
   */
  purge(workspaceId: string): Promise<void>;
}
