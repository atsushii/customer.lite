// SPDX-License-Identifier: AGPL-3.0-only
import type {
  OutgoingEmail,
  ProviderEventType,
  SendTags,
  WorkspaceRole,
} from "@customer-lite/core";

/**
 * What a composition root gives the acceptance suite (ADR 0079, decision 27). The suite
 * drives the root only through these members, so the same tests run on every root:
 * `apps/workers` implements the harness on workerd, and `apps/node` will on Postgres.
 *
 * The suite sends a client's address in `cf-connecting-ip`, as every sign-in from a fresh
 * address; a root that reads it from another header points its setting there.
 */
export interface AcceptanceHarness {
  /** Serves a request as the root's `api` entry does, with the settings below. */
  fetch(request: Request): Promise<Response>;
  /** The clock the root reads, which only the suite moves. */
  clock: { now(): number; advance(ms: number): void };
  settings: {
    /** `OPERATOR_TOKEN`: the bearer token of the operator endpoints (ADR 0035). */
    operatorToken: string;
    /** Sets settings by their environment variable names; the root clears them after every test. */
    override(values: Readonly<Record<string, string>>): void;
  };
  /** Writes control-plane rows directly, as an installation's sign-in and setup would have, at once. */
  seedControlPlane(rows: ControlPlaneRows): Promise<void>;
  /**
   * The OAuth client metadata documents (ADR 0051) the root's network serves: the suite publishes
   * its client's document here, then makes grants through the root's own OAuth flow. A root
   * therefore takes the fetch it reads client metadata with as an option, as `apps/workers`'
   * `clientMetadataFetch` is, since its guarded network would refuse the suite's client host.
   */
  oauthClients: { publish(clientId: string, metadata: Readonly<Record<string, unknown>>): void };
  /** Whether the project has a project store: one that a request created or that holds data. */
  hasProjectStore(projectId: string): Promise<boolean>;
  /** Whether the control plane holds an OAuth grant (ADR 0051) of the user on the project, live or not. */
  hasGrant(userId: string, projectId: string): Promise<boolean>;
  /**
   * Stands in for the platform's scheduler. The root processes queued delivery work on its own,
   * as it would in production (Queues on workerd, its job pollers on Node), and the suite polls
   * the API for the result; the driver only fires wakes and keeps the clock still under a send.
   */
  driver: {
    /**
     * Waits for the delivery work the root has already started and for the provider webhooks
     * it emits, so the clock never moves under a send. A root may also drain its queues here.
     */
    finishStartedDeliveries(): Promise<void>;
    /** Fires the project's wake if it is due, as the platform does once the clock passes it. */
    fireDueWake(projectId: string): Promise<void>;
  };
  /** What the root sent out, oldest first; it may keep earlier tests' records, so filter by IDs. */
  recorders: {
    /** Each email the fake email provider was asked to send. */
    sentMail(): readonly SentMail[];
    /** Each system mail the root sent (sign-in codes, invitations). */
    systemMail(): readonly SystemMail[];
    /** Each outbound webhook request, as the receiver got it. */
    outboundRequests(): readonly OutboundRequest[];
  };
  /** The fake email provider that every root wires for tests (`EMAIL_PROVIDER` unset). */
  fakeProvider: {
    /**
     * The webhook the fake provider posts for these events, signed with the root's secret
     * or with `signedWith`, to repeat an event as an at-least-once provider may.
     */
    webhook(
      events: ReadonlyArray<{ type: ProviderEventType; tags: SendTags }>,
      options?: { signedWith?: string },
    ): Promise<{ headers: Record<string, string>; body: string }>;
  };
  /** What this root can run; the suite's not-applicable cases are derived from what is missing. */
  capabilities: ReadonlySet<AcceptanceCapability>;
}

/** A capability some roots lack: `fake-provider-provisioning` is `PROVIDER_PROVISIONING=fake`. */
export type AcceptanceCapability = "fake-provider-provisioning";

/** Control-plane rows as the stores keep them; times are epoch milliseconds. */
export interface ControlPlaneRows {
  workspaces?: Array<{ id: string; createdAt: number; sendApprovalRequired: boolean }>;
  projects?: Array<{ id: string; workspaceId: string; createdAt: number }>;
  apiKeys?: Array<{
    id: string;
    keyHash: string;
    projectId: string;
    prefix: string;
    last4: string;
    createdAt: number;
  }>;
  /** A user's membership of a workspace, for a user signed in through the root. */
  memberships?: Array<{
    workspaceId: string;
    userId: string;
    role: WorkspaceRole;
    createdAt: number;
  }>;
  /**
   * A domain as `sendingDomains.add` writes it (ADR 0039): managed by the runtime, waiting for
   * its ownership TXT record, with nothing yet provisioned.
   */
  pendingSendingDomains?: Array<{
    id: string;
    workspaceId: string;
    domain: string;
    ownershipToken: string;
    mailFromDomain: string;
    expiresAt: number;
  }>;
}

export interface SentMail {
  email: OutgoingEmail;
  tags: SendTags;
}

export interface SystemMail {
  to: string;
  text: string;
}

export interface OutboundRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}
