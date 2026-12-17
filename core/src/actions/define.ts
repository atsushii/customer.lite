// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import {
  checkApiAccess,
  ORGANIZATION_HEADER,
  PROJECT_HEADER,
  SCOPE_PERMISSION_NAMES,
  WORKSPACE_HEADER,
  type ActorScope,
  type OrganizationScope,
  type ApiScope,
  type Credential,
  type ProjectKeyWorkspaceScope,
  type ProjectScope,
  type WorkspaceScope,
} from "../auth";
import type { ProjectCommands } from "../commands";
import type {
  ApiKeyStore,
  ApprovalDelivery,
  ApprovalRecipient,
  ApprovalRecipients,
  AuthorizationServerStore,
  Clock,
  ControlStore,
  CreditGrantStore,
  EmailProvider,
  IdGenerator,
  InstallationAdmins,
  InvitationStore,
  OutboundHttp,
  ProjectExecutor,
  ProvisioningStore,
  RawWebhookRequest,
  SecretCipher,
  SenderSetupStore,
  Signer,
  SignInMethod,
  WorkspaceChangeStore,
  WorkspaceStore,
} from "../ports";
import type { AbuseScreening } from "../extensions/abuse-screening";
import { unrestrictedApiAccess, type ApiAccessEntitlement } from "../extensions/api-access";
import type { FunnelCounts } from "../extensions/funnel-counts";
import type { CreditSales } from "../extensions/payments";
import type { OrganizationBilling } from "../extensions/organization-billing";
import type { InvitationDelivery } from "../invitations/delivery";
import type { ProviderRegions, WorkspaceRole } from "../records";
import type { SendPreview } from "../send-confirmations/preview";
import type { SendConfirmationClaim } from "../send-confirmations/token";
import type { SendingDomainLimits } from "../sending-domains/limits";
import { sendConfirmationOutputSchema, type SendPreviewView } from "./views";

/** Stable error codes; REST and MCP return the same ones. */
export const errorStatus = {
  validation_error: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  /** A confirming call's token is not valid for it (ADR 0050); the body carries a fresh preview. */
  confirmation_invalid: 409,
  /** A session's write without a JSON body (the CSRF rule of ADR 0040); never on MCP. */
  unsupported_media_type: 415,
  rate_limited: 429,
  sender_not_verified: 422,
  no_approvers: 422,
  workspace_limit_reached: 422,
  /** A project has its most webhook endpoints (ADR 0059). */
  endpoint_limit_reached: 422,
  /** A sending domain that may not be added: a public suffix, a MAIL FROM name, or refused by screening (ADR 0039). */
  sending_domain_refused: 422,
  /** A workspace has its most sending domains, or its most not yet verified (ADR 0039). */
  domain_limit_reached: 422,
  /** A sending domain still sends: active workflows or unsent messages use it (ADR 0039). */
  domain_in_use_by_sends: 409,
  approval_delivery_failed: 502,
  /** The system mail of an invitation did not reach the mail service (ADR 0070); it stays listed, to send again. */
  invitation_delivery_failed: 502,
  /** The installation cannot keep webhook signing secrets: `SECRET_KEK_ID` is not set (ADR 0059). */
  webhooks_unavailable: 503,
  /** The installation does not sell what the action needs, a plan or credits: no processor, not set up to sell it, or cannot grant it yet (ADR 0063). */
  payments_unavailable: 503,
  /** The installation provisions sending domains by hand: `PROVIDER_PROVISIONING` is `manual` (ADR 0039). */
  provisioning_unavailable: 503,
  /** The payment processor refused to start a checkout or could not be reached; nothing was sold. */
  payment_processor_failed: 502,
  /**
   * The project's organization is in no paid period, so a project API key or an OAuth grant
   * cannot reach it, and no key is created for it (ADR 0076); or the organization is in none, so
   * it buys no credit pack (ADR 0076, amendment of 2026-12-06). Only the managed service answers it.
   */
  subscription_required: 402,
} as const;
export type ErrorCode = keyof typeof errorStatus;

export interface ValidationIssue {
  path: string;
  message: string;
}

/** For `approval_delivery_failed`: how many of the links a call sent reached their approver. */
export interface ApprovalDeliveryCounts {
  delivered: number;
  total: number;
}

/**
 * For `confirmation_invalid`: a fresh preview and its token. Absent from the
 * refusal, both, when the project may not be issued a token now.
 */
export interface SendConfirmationRetry {
  preview: SendPreviewView;
  confirmation: { token: string; expiresAt: number };
}

export class ActionError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly issues?: ValidationIssue[],
    readonly delivery?: ApprovalDeliveryCounts,
    readonly sendConfirmation?: SendConfirmationRetry,
  ) {
    super(message);
  }
}

/**
 * A grant's refusal for an API scope it lacks (ADR 0051): `forbidden`, naming
 * the permission as the consent page does and how to get it, in words an
 * assistant can pass on to its user. It carries the scope so that a surface
 * may answer it as an `insufficient_scope` step-up.
 */
export class MissingScopeError extends ActionError {
  constructor(readonly scope: ApiScope) {
    const name = SCOPE_PERMISSION_NAMES[scope];
    super(
      "forbidden",
      `this connection lacks the "${name}" permission (the ${scope} scope): reconnect the assistant and tick "${name}" when asked`,
    );
  }
}

/**
 * Refuses API access to the workspace now (ADR 0076): `subscription_required` while its
 * organization is in no paid period where the installation requires one, and an internal error,
 * logged, while that cannot be read, so nothing is reached then.
 */
export async function requireApiAccess(
  deps: Pick<ActionDeps, "apiAccess" | "clock">,
  workspaceId: string,
): Promise<void> {
  // The default requires nothing, so it needs no clock either.
  if (deps.apiAccess === unrestrictedApiAccess) return;
  const checked = await checkApiAccess(deps.apiAccess, workspaceId, deps.clock.now());
  if (checked.outcome === "subscription_required") {
    throw new ActionError(
      "subscription_required",
      "this project's organization has no paid subscription in force: an admin of the organization subscribes under Billing in the dashboard",
    );
  }
  if (checked.outcome === "unavailable") {
    throw new Error("the API access of the workspace could not be read");
  }
}

/**
 * `workflows.upsert` refused because the workflow's latest version (0 when it
 * does not exist) is not the one the save expected. It carries the latest
 * version, which the error body reports, so the caller can read it and save again.
 */
export class WorkflowVersionConflictError extends ActionError {
  constructor(
    readonly expectedLatestVersion: number,
    readonly latestVersion: number,
  ) {
    super(
      "conflict",
      `the workflow's latest version is ${latestVersion}, not ${expectedLatestVersion}; read it and save again`,
    );
  }
}

export interface ActionDeps {
  executor: ProjectExecutor<ProjectCommands>;
  controlStore: ControlStore;
  emailProvider: EmailProvider;
  ids: IdGenerator;
  clock: Clock;
  sendApproval: SendApprovalDeps;
  sendConfirmation: SendConfirmationDeps;
  workspaces: WorkspaceDeps;
  /** The control plane's project API keys (ADR 0026), for the `apiKeys.*` actions. */
  apiKeys: ApiKeyStore;
  /** The control plane's workspace changes (ADR 0057), which `changes.list` reads. */
  workspaceChanges: WorkspaceChangeStore;
  /** What the `invitations.*` actions need (ADR 0070). */
  invitations: InvitationDeps;
  /** What the `webhookEndpoints.*` actions need beside the project store (ADR 0059). */
  webhooks: WebhookDeps;
  /** MCP OAuth's token and client rows (ADR 0051), which the `grants.*` actions read and end. */
  authorizationServer: AuthorizationServerStore;
  /**
   * How the installation sells credit packs (the payments extension point, ADR 0063); null, the
   * default, where it has no payment processor, and then `credits.checkout` answers
   * `payments_unavailable` and the payment webhook `not_found`. The cloud composition root sets it.
   */
  creditSales: CreditSales | null;
  /**
   * Where purchased credits are granted (ADR 0063); null until the control plane stores them,
   * and then `credits.checkout` answers `payments_unavailable`, so nothing is sold that cannot be
   * granted.
   */
  creditGrants: CreditGrantStore | null;
  /**
   * How the installation sells subscriptions to organizations (the organization billing extension
   * point, ADR 0068); `noOrganizationBilling`, the default, where it sells none, and then every
   * billing action answers `payments_unavailable`. Every composition root sets the default until
   * the control plane keeps organizations' billing records.
   */
  organizationBilling: OrganizationBilling;
  /**
   * Whether a workspace may be reached with a project API key or an OAuth grant, and be given a
   * key, and whether an organization may buy credit packs (ADR 0076): `unrestrictedApiAccess` on a
   * self-hosted installation; the managed service requires the organization's paid period
   * (`paidSubscriptionEntitlement`).
   */
  apiAccess: ApiAccessEntitlement;
  /**
   * The sign-up funnel counts (ADR 0080), which `workspaces.create`, `billing.checkout`, and a
   * subscription's reconciliation count steps into: `noFunnelCounts` on a self-hosted
   * installation, the managed service's implementation in its root.
   */
  funnelCounts: FunnelCounts;
}

/** What the `webhookEndpoints.*` actions need beside the project store (ADR 0059). */
export interface WebhookDeps {
  /**
   * Encrypts signing secrets (ADR 0021); null where `SECRET_KEK_ID` is not set, and then
   * `create`, `rotateSecret`, and `test` answer `webhooks_unavailable`.
   */
  cipher: SecretCipher | null;
  /** The installation's own hosts (of APP_ORIGIN, API_ORIGIN, MCP_ORIGIN, and TRACKING_ORIGIN), which no endpoint may point to. */
  ownHosts: readonly string[];
  /** Where `test` posts, with the same URL rule as every delivery. */
  http: OutboundHttp;
  /** Signs `test`'s request, as the consumer signs every batch. */
  signer: Signer;
  /**
   * Whether the installation has a `webhooks` queue (its `WebhookQueue`) to send message events
   * through. Without one, `create`, `rotateSecret`, and `test` answer `webhooks_unavailable`.
   */
  queueBound: boolean;
}

/** The invitations of the control plane, and how their links reach invitees (ADR 0070). */
export interface InvitationDeps {
  store: InvitationStore;
  delivery: InvitationDelivery;
}

/** The tokens of preview-then-confirm (ADR 0050), from configuration. */
export interface SendConfirmationDeps {
  /** How long a token is valid (`SEND_CONFIRMATION_TTL`). */
  ttlMs: number;
  /** Tokens one project may be issued per hour (`SEND_CONFIRMATION_RATE_LIMIT`). */
  issuedPerHour: number;
}

/** The control plane's workspaces (ADR 0041), for the `workspaces.*` actions. */
export interface WorkspaceDeps {
  store: WorkspaceStore;
  /** How many workspaces one user may create (`MAX_WORKSPACES_PER_USER`). */
  maxPerUser: number;
  installationAdmins: InstallationAdmins;
  /**
   * Whether `members.add` may add a signed-in user directly (ADR 0041): only
   * while sign-in lets in listed addresses, not anyone, since direct adding
   * needs no consent and tells whether an address has signed in.
   */
  directMemberAdd: boolean;
  /**
   * The addresses a list lets sign in (ADR 0040), in normal form, or null when anyone may. While
   * a list restricts sign-in, a user it does not name, let in by an invitation, may not create a
   * workspace or issue an invitation (ADR 0070).
   */
  signInList: ReadonlySet<string> | null;
  /**
   * The workspaces' sender setup, which `projects.create` replicates to the
   * new project's store (ADR 0035), and the installation's provider Regions.
   */
  senderSetup: SenderSetupStore;
  providerRegions: ProviderRegions | null;
  sendingDomains: SendingDomainDeps;
}

/** What the `sendingDomains.*` actions need (ADR 0039). */
export interface SendingDomainDeps {
  /** The limits on a workspace's sending domains, from configuration. */
  limits: SendingDomainLimits;
  /** What `sendingDomains.add` asks about each domain, only through core's fail-closed `screenSendingDomain`. */
  screening: AbuseScreening;
  /** The control plane's sending domains and provisioning jobs, which the actions read and write. */
  store: ProvisioningStore;
  /**
   * The runner that provisions what the actions write, or null where none does
   * (`PROVIDER_PROVISIONING` is `manual`, or `fake` in cloud mode): then `add`, `verify`, and
   * `remove` answer `provisioning_unavailable`, and `list` and `get` still work. Read only by the
   * writes, so a provisioning setting the Worker refuses fails them, never the reads.
   */
  provisioning: () => {
    /**
     * Wakes the Region's runner once a job is written (ADR 0039: "Requests never call the
     * provider"); the cron backstop runs the job anyway, so a wake that fails only delays it.
     */
    wake: (region: string) => Promise<void>;
    /** `MAIL_FROM_LABEL`: the label of the MAIL FROM name an add records, `<label>.<domain>`. */
    mailFromLabel: string;
  } | null;
}

/**
 * How send approval links are chosen and delivered (ADR 0033), selected
 * together by `SEND_APPROVAL_DELIVERY`: the recipient type pairs the source
 * with a delivery that can reach it (an address for `email`).
 */
export interface SendApprovalDeps<R extends ApprovalRecipient = ApprovalRecipient> {
  recipients: ApprovalRecipients<R>;
  delivery: ApprovalDelivery<R>;
  /**
   * The approval links after which a project mints none until the next UTC day; each is one mail
   * with `email` delivery (ADR 0033).
   */
  dailyLinkCap: number;
}

/**
 * Pairs a recipients source with a delivery that can reach its recipients, and
 * hides their recipient type for `ActionDeps`. `R` is checked here: caller
 * recipients and `email` delivery do not compile. Hiding it is sound because the
 * actions hand the delivery only recipients read from the same source.
 */
export function pairSendApproval<R extends ApprovalRecipient>(
  deps: SendApprovalDeps<R>,
): SendApprovalDeps {
  return deps as unknown as SendApprovalDeps;
}

/**
 * Commands only an `endpoint` action may run: checking a send approval link's
 * secret, viewing, and deciding a send approval are authenticated by the
 * approval link (ADR 0033), and a one-click unsubscribe by the unsubscribe link
 * (ADR 0036), never by an API key or grant.
 */
export const ENDPOINT_ONLY_COMMANDS = [
  "approvalLinkSecretMatches",
  "viewSendApproval",
  "decideSendApproval",
  "unsubscribeByLink",
] as const;
type EndpointOnlyCommand = (typeof ENDPOINT_ONLY_COMMANDS)[number];

/** What an `api` action's handler gets: the action dependencies without the endpoint-only commands. */
export type ApiActionDeps = Omit<ActionDeps, "executor"> & {
  executor: ProjectExecutor<Omit<ProjectCommands, EndpointOnlyCommand>>;
};

export type HttpMethod = "GET" | "POST" | "PUT";

/**
 * Who may call an `api` action (ADR 0041): a project API key, a signed-in
 * user (a session), or `any` of them. Any other caller gets `forbidden`.
 */
export type ApiPrincipal = "project_key" | "user" | "any";

/**
 * What each target allows (ADR 0041's table of valid combinations, narrowed to
 * what is built): the principals an action of that target may declare, and
 * whether it declares the least workspace role. Project actions take a project
 * key, a session (`user`, as key management does), or `any` caller; workspace
 * and actor actions, a session; only actor actions act on no workspace and so
 * take no role, and so do organization actions, which only an organization's admins reach (ADR
 * 0068). A workspace action may also take `any` caller (ADR 0039's amendment of 2026-11-28): a
 * project key then reaches its own project's workspace in `read` actions only. Allowing a later
 * combination here changes the declaration types, the declaration check, and the
 * credentials dispatch admits; dispatch then fails to compile until it
 * resolves the new pair's scope.
 */
export const TARGET_RULES = {
  project: { principals: ["project_key", "user", "any"], takesRole: true },
  workspace: { principals: ["user", "any"], takesRole: true },
  actor: { principals: ["user"], takesRole: false },
  organization: { principals: ["user"], takesRole: false },
} as const satisfies Record<string, { principals: readonly ApiPrincipal[]; takesRole: boolean }>;
type TargetRules = typeof TARGET_RULES;

/** What an `api` action's handler acts on, and so the scope it receives (ADR 0041). */
export type ApiTarget = keyof TargetRules;

/** The principals an action of target `T` may declare. */
export type AllowedPrincipal<T extends ApiTarget> = TargetRules[T]["principals"][number];

/**
 * The credentials each principal is authenticated by (ADR 0041, ADR 0051): a
 * grant acts as its user but is not a session, so only `any` admits it.
 */
const CREDENTIALS = {
  project_key: ["api_key"],
  user: ["session"],
  any: ["api_key", "session", "oauth_grant"],
} as const satisfies Record<ApiPrincipal, readonly Credential[]>;

/** The credentials that authenticate principal `P`. */
export type CredentialOf<P extends ApiPrincipal> = (typeof CREDENTIALS)[P][number];

/** The role an action of target `T` declares: a workspace role if the target takes one, else null. */
type DeclaredRole<T extends ApiTarget> = T extends ApiTarget
  ? TargetRules[T]["takesRole"] extends true
    ? WorkspaceRole
    : null
  : never;

export interface TargetScopes {
  project: ProjectScope;
  workspace: WorkspaceScope;
  actor: ActorScope;
  organization: OrganizationScope;
}

/**
 * The declaration of an `api` action with target `T` and principal `P` (ADR
 * 0019): REST, MCP, OpenAPI, and the docs are generated from it. Input is the
 * merge of path parameters, query (GET), and JSON body, validated by one
 * schema. The handler's result is parsed with the output schema, which also
 * drops any field it does not declare.
 */
export interface ApiActionOf<
  I extends z.ZodType,
  O extends z.ZodType,
  T extends ApiTarget,
  P extends AllowedPrincipal<T> = AllowedPrincipal<T>,
> {
  kind: "api";
  name: `${string}.${string}`;
  description: string;
  method: HttpMethod;
  path: string;
  /** Who may call it: one of the principals `TARGET_RULES` allows its target. */
  principal: P;
  target: T;
  /** The API scope a project key or an OAuth grant needs; null when no key may call it. */
  scope: "api_key" extends CredentialOf<P> ? ApiScope : null;
  /**
   * The least workspace role a session, or an OAuth grant's user, needs,
   * checked against the current membership on every request; null for `actor`
   * and `organization` actions, which act on no workspace (an organization
   * action needs an admin of its organization instead, ADR 0068). A project key's reach is its `scope`,
   * not a role; a grant's is both.
   */
  role: DeclaredRole<T>;
  annotations: { readOnly: boolean; idempotent: boolean; destructive: boolean };
  errors: readonly ErrorCode[];
  input: I;
  output: O;
  /** A typical call's input, which the API reference shows as a REST request and an MCP call. */
  example?: z.input<I>;
  /**
   * For a strict input: what a refused unknown top-level field is told of where
   * its data goes, so a caller does not believe it was stored. Undefined for a
   * field it has nothing to say of.
   */
  unknownFieldHint?: (key: string) => string | undefined;
  /**
   * Present on an action that can start sends (ADR 0050): dispatch then
   * previews a call without a `confirmation` token and commits only a call with
   * a valid one. Its input gains `confirmation`, its output becomes
   * `sendConfirmationOutputSchema` around `output`, and it may answer
   * `confirmation_invalid` and `rate_limited`.
   */
  startsSends?: StartsSends<I, O, T>;
  /**
   * `confirmation` is the token a confirming call presented, which the handler
   * passes to the command that commits the sends; that command uses it in its
   * transaction, or refuses (`confirmationRefused`). Null on every other call.
   */
  handler(
    ctx: ApiActionContext<T, P> & { confirmation: SendConfirmationClaim | null },
    input: z.output<I>,
  ): Promise<z.input<O>>;
}

/**
 * Who a handler acts for, as dispatch admitted them (ADR 0041): a project key
 * by its stored ID, a signed-in user, or a user's OAuth grant (ADR 0051), whose
 * membership was confirmed for the scope. The credential says what a response may give a key and not a
 * session; a write that must hold only while the user keeps their role checks
 * it again with `userId`.
 */
export type ActingCaller =
  | { credential: "api_key"; keyId: string }
  | { credential: "session"; userId: string }
  | { credential: "oauth_grant"; grantId: string; userId: string };

/**
 * Who an actor action's handler acts for: always a session's user, as `TARGET_RULES` admits only
 * `user` there, with how the session was signed in, which an acceptance of the Terms records
 * (ADR 0071).
 */
export interface ActorActingCaller {
  credential: "session";
  userId: string;
  signInMethod: SignInMethod | null;
}

/**
 * Who a project action's handler acts for, and what dispatch found they may do there (ADR 0057),
 * so that a handler reads no role of its own: a session's user's current role in the project's
 * workspace, and a grant's, with the grant's scopes that role allows (ADR 0051). A project key
 * has no role: its reach is its scopes.
 */
export type ProjectActingCaller =
  | { credential: "api_key"; keyId: string }
  | { credential: "session"; userId: string; role: WorkspaceRole }
  | {
      credential: "oauth_grant";
      grantId: string;
      userId: string;
      role: WorkspaceRole;
      /**
       * The grant's permission (ADR 0026): its consented scopes that `role` allows, which
       * dispatch narrows on every call, so a demoted admin's grant holds no `admin`.
       */
      permission: readonly ApiScope[];
    };

/**
 * The callers an action of target `T` and principal `P` runs for: a `user` action's is always a
 * session's, and a project action's carries what the caller may do there.
 */
export type ActingCallerOf<P extends ApiPrincipal, T extends ApiTarget = ApiTarget> = Extract<
  T extends "project" ? ProjectActingCaller : T extends "actor" ? ActorActingCaller : ActingCaller,
  { credential: CredentialOf<P> }
>;

/**
 * The scope an action of target `T` and principal `P` receives: a workspace action a project key
 * may call can get the key's own workspace, which names no user.
 */
export type ScopeOf<T extends ApiTarget, P extends ApiPrincipal> = T extends "workspace"
  ? "api_key" extends CredentialOf<P>
    ? WorkspaceScope | ProjectKeyWorkspaceScope
    : WorkspaceScope
  : TargetScopes[T];

/** What an action's functions run with: the scope its target resolves to, the dependencies, and the caller. */
export interface ApiActionContext<
  T extends ApiTarget,
  P extends AllowedPrincipal<T> = AllowedPrincipal<T>,
> {
  scope: ScopeOf<T, P>;
  deps: ApiActionDeps;
  caller: ActingCallerOf<P, T>;
}

/** How an action that can start sends is previewed, and how a retry of its confirmation is answered. */
export interface StartsSends<I extends z.ZodType, O extends z.ZodType, T extends ApiTarget> {
  /** What the call would send, computed in the project store; null when it starts no sends, and it runs at once. */
  preview(ctx: ApiActionContext<T>, input: z.output<I>): Promise<SendPreview | null>;
  /**
   * The reference a retry of the confirming call is answered from, taken from
   * its result; null when the call used no token, and nothing is recorded. It
   * is recorded after the commit, in a command of its own (ADR 0050, As built):
   * a call that used its token but failed after the commit (its approval links
   * were not delivered) records none, so a retry is refused and confirms anew.
   */
  resultReference(output: z.input<O>): string | null;
  /**
   * The current view of what a retried confirming call committed, from the
   * reference its first success recorded; not the first response replayed, so
   * one-time secrets in it are not returned again.
   */
  replay(ctx: ApiActionContext<T>, input: z.output<I>, reference: string): Promise<z.input<O>>;
}

/** The refusal of a committing command that found no valid token for its call (ADR 0050). */
export function confirmationRefused(): ActionError {
  return new ActionError(
    "confirmation_invalid",
    "the confirmation token is not valid for this call: it is used, expired, or was issued for " +
      "another input, credential, action, or preview",
  );
}

/**
 * A user-facing action: one `ApiActionOf` per target and allowed principal, so
 * checking `target` (and `principal`) narrows the scope, role, and the scope
 * its handler takes.
 */
export type ApiAction<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
  T extends ApiTarget = ApiTarget,
> = T extends ApiTarget ? ApiActionOfPrincipal<I, O, T, AllowedPrincipal<T>> : never;
type ApiActionOfPrincipal<
  I extends z.ZodType,
  O extends z.ZodType,
  T extends ApiTarget,
  P extends AllowedPrincipal<T>,
> = P extends AllowedPrincipal<T> ? ApiActionOf<I, O, T, P> : never;

/** An HTTP-only endpoint with its own verification; never API-key, OAuth, or session auth. */
export interface EndpointAction {
  kind: "endpoint";
  name: `${string}.${string}`;
  description: string;
  method: HttpMethod;
  path: string;
  auth: "provider_signature" | "payment_signature" | "approval_link" | "unsubscribe_link";
  handler(
    ctx: { deps: ActionDeps; params: Record<string, string> },
    request: RawWebhookRequest,
  ): Promise<{ status: number; body: unknown }>;
}

export type Action = ApiAction | EndpointAction;

export function isApiAction(action: Action): action is ApiAction {
  return action.kind === "api";
}

/** The sentence a workspace action a project key may not call ends with (ADR 0041's `workspace` row). */
const KEY_READS_ONLY_SENTENCE =
  "Needs a workspace member's session or MCP connection with this role and scope; a project API key gets forbidden, since it may only read its workspace.";

/** The sentence a session-only action's description ends with (ADR 0041); MCP never accepts a session. */
const SESSION_ONLY_SENTENCE =
  "Needs a signed-in user's session; an API key or an MCP connection gets forbidden.";

/**
 * What a caller must present and hold to call an `api` action (ADR 0041): the
 * one reading of its `principal`, `target`, `scope`, and `role` that dispatch,
 * the declaration, the docs, OpenAPI, and the MCP tool list share.
 */
export interface CallerRequirements {
  /** The credentials it accepts; MCP presents API keys, and grants where `MCP_OAUTH` is on, never sessions. */
  credentials: readonly Credential[];
  /** The API scope a key or a grant needs; null when neither is accepted. */
  apiScope: ApiScope | null;
  /**
   * The least workspace role a session, or a grant's user, needs; null when no
   * session is accepted or it acts on no workspace.
   */
  role: WorkspaceRole | null;
  /**
   * What a session selects in a header, the project or the workspace, and
   * whether a key, which acts on its own project, ignores that header; null
   * when no session is accepted or it acts on no project or workspace.
   */
  selection: (Selection & { keysIgnoreIt: boolean }) | null;
  /** The sentence its description ends with, or null. */
  descriptionSuffix: string | null;
}

/** The caller requirements of an `api` action, derived from its declaration. */
export function callerRequirements(action: {
  principal: ApiPrincipal;
  target: ApiTarget;
  scope: ApiScope | null;
  role: WorkspaceRole | null;
}): CallerRequirements {
  const declared: readonly Credential[] = CREDENTIALS[action.principal];
  // A project key reaches a workspace action only to read it (ADR 0041's `workspace` row).
  const keysRefused =
    action.target === "workspace" && action.scope !== "read" && declared.includes("api_key");
  const credentials: readonly Credential[] = declared.filter(
    (c) => !(keysRefused && c === "api_key"),
  );
  const keys = credentials.includes("api_key");
  const sessions = credentials.includes("session");
  const grants = credentials.includes("oauth_grant");
  return {
    credentials,
    apiScope: keys || grants ? action.scope : null,
    role: sessions ? action.role : null,
    selection:
      sessions && SELECTIONS[action.target] !== null
        ? { ...SELECTIONS[action.target]!, keysIgnoreIt: keys }
        : null,
    descriptionSuffix: keysRefused ? KEY_READS_ONLY_SENTENCE : keys ? null : SESSION_ONLY_SENTENCE,
  };
}

/**
 * What a session selects for an action of each target, and the header it
 * names it in (ADR 0041); an actor action acts on no project or workspace.
 */
export const SELECTIONS = {
  project: {
    noun: "project",
    header: PROJECT_HEADER,
    reach: "one of a workspace the user is a member of",
  },
  workspace: { noun: "workspace", header: WORKSPACE_HEADER, reach: "one the user is a member of" },
  actor: null,
  organization: {
    noun: "organization",
    header: ORGANIZATION_HEADER,
    reach: "one the user is an admin of",
  },
} as const satisfies Record<
  ApiTarget,
  { noun: string; header: string; /** Which of them a session reaches. */ reach: string } | null
>;

/** A project or workspace a session selects, and its header. */
export type Selection = NonNullable<(typeof SELECTIONS)[ApiTarget]>;

/**
 * The refusals of a session's selection header, which dispatch answers for
 * every action a session selects a project or workspace for: no header
 * (`validation_error`), one outside the user's memberships (`not_found`), and
 * a role too low (`forbidden`).
 */
function sessionSelectionErrors(requirements: CallerRequirements): readonly ErrorCode[] {
  return requirements.selection === null ? [] : ["validation_error", "not_found", "forbidden"];
}

/** The refusal of a key or grant whose organization is in no paid period (ADR 0076). */
function apiAccessErrors(requirements: CallerRequirements): readonly ErrorCode[] {
  const { credentials } = requirements;
  return credentials.includes("api_key") || credentials.includes("oauth_grant")
    ? ["subscription_required"]
    : [];
}

/**
 * The refusals of ADR 0040's CSRF rule, which REST checks on every write sent
 * with a session cookie before it looks at the action, whatever its principal:
 * a foreign or missing `Origin` (`forbidden`), and a body that is not JSON
 * (`unsupported_media_type`).
 */
export function restWriteErrors(method: HttpMethod): readonly ErrorCode[] {
  return method === "GET" ? [] : ["forbidden", "unsupported_media_type"];
}

function isApiTarget(target: string): target is ApiTarget {
  return Object.hasOwn(TARGET_RULES, target);
}

/**
 * Refuses a declaration its type would not allow, by the same rules the type
 * reads: an unknown target, a principal its target does not allow, an API
 * scope not declared exactly when a key may call it, or a role not declared
 * exactly when its target takes one. `defineApiAction` runs it once, and
 * dispatch on every call, for declarations built with a cast or typed as a
 * union, so no handler ever receives another target's scope, or one no check
 * guarded.
 */
export function assertDeclarationAllowed(action: {
  name: string;
  target: string;
  principal: ApiPrincipal;
  scope: ApiScope | null;
  role: WorkspaceRole | null;
  startsSends?: unknown;
}): void {
  const { name, target, principal, scope, role } = action;
  if (!isApiTarget(target)) throw new Error(`${name} has an unknown target ${target}`);
  // Tokens are stored in the project store of the scope the action acts on.
  if (action.startsSends !== undefined && target !== "project") {
    throw new Error(`${name} can start sends, so it must be a project action`);
  }
  const rules = TARGET_RULES[target];
  const allowed: readonly ApiPrincipal[] = rules.principals;
  if (!allowed.includes(principal)) {
    throw new Error(
      `${name} is a ${target} action declared for ${principal}, not ${allowed.join(" or ")}`,
    );
  }
  const credentials: readonly Credential[] = CREDENTIALS[principal];
  const keys = credentials.includes("api_key");
  if ((scope !== null) !== keys) {
    throw new Error(`${name} must declare an API scope exactly when a project key may call it`);
  }
  if ((role !== null) !== rules.takesRole) {
    throw new Error(`${name} must declare a role exactly when its target takes one`);
  }
}

/** The sentence the description of an action that can start sends ends with (ADR 0050). */
const CONFIRMATION_SENTENCE =
  "Sends start only on a confirmed call: called without `confirmation`, it changes nothing and " +
  "answers `confirmation_required` with a `preview` of what would be sent and a token. Show the " +
  "preview to the user, and only if they agree call again with the same input and `confirmation` " +
  "set to the token before it expires; the result is then in `result`. A call that would start no " +
  "sends runs at once and answers `done`. A retry with a used token commits nothing again: it " +
  "returns the first result, or what the first call left when that needs no replay.";

/** The input field a confirming call presents its token in. */
const confirmationField = z
  .string()
  .max(256)
  .optional()
  .describe(
    "The token from a `confirmation_required` answer to the same call, to commit what it previewed.",
  );

/**
 * What an action that can start sends takes and returns (ADR 0050): its
 * declared input with `confirmation`, and `sendConfirmationOutputSchema`
 * around its declared output.
 */
function confirmedSchemas(name: string, input: z.ZodType, output: z.ZodType) {
  if (!(input instanceof z.ZodObject)) {
    throw new Error(`${name} can start sends, so its input must be an object schema`);
  }
  return {
    input: input.extend({ confirmation: confirmationField }),
    output: sendConfirmationOutputSchema(output),
  };
}

/** Appends `sentence` to a description unless it already ends with it. */
function withSentence(description: string, sentence: string | null): string {
  return sentence === null || description.endsWith(sentence)
    ? description
    : `${description} ${sentence}`;
}

/**
 * Declares an `api` action, after checking it with `assertDeclarationAllowed`.
 * What follows from who may call it, and from whether it can start sends, is
 * derived, so no declaration has to remember it: the sentence a session-only
 * action's description ends with (once, even if an action is defined again),
 * the refusals of a session's selection header, the refusal of a key or grant
 * without API access (ADR 0076), the CSRF refusals of every
 * write, and, for an action that can start sends, the confirmation input,
 * output, errors, and sentence of ADR 0050.
 */
export function defineApiAction<
  I extends z.ZodType,
  O extends z.ZodType,
  T extends ApiTarget,
  P extends AllowedPrincipal<T> = AllowedPrincipal<T>,
>(action: ApiActionOf<I, O, T, P>): ApiAction {
  assertDeclarationAllowed(action);
  const sends = action.startsSends !== undefined;
  const requirements = callerRequirements(action);
  const description = withSentence(
    withSentence(action.description, sends ? CONFIRMATION_SENTENCE : null),
    requirements.descriptionSuffix,
  );
  const derived: ErrorCode[] = [
    ...sessionSelectionErrors(requirements),
    ...apiAccessErrors(requirements),
    ...restWriteErrors(action.method),
    ...(sends ? (["confirmation_invalid", "rate_limited"] as const) : []),
  ];
  const errors = [...action.errors, ...derived.filter((code) => !action.errors.includes(code))];
  const schemas = sends ? confirmedSchemas(action.name, action.input, action.output) : {};
  return { ...action, description, errors, ...schemas } as unknown as ApiAction;
}

export function defineEndpointAction(action: EndpointAction): EndpointAction {
  return action;
}

/**
 * The MCP tool name of an action: `customers.upsert` becomes `customers_upsert`.
 * Many AI clients accept only `[A-Za-z0-9_-]` in tool names, and action names
 * contain no `_`, so the mapping is one-to-one.
 */
export function mcpToolName(action: { name: string }): string {
  return action.name.replace(".", "_");
}
