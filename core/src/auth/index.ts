// SPDX-License-Identifier: AGPL-3.0-only
import { sha256Hex } from "../hash";
import { logError } from "../log";
import type {
  Clock,
  ControlStore,
  DeliveryJob,
  GrantVerifier,
  ProjectRef,
  SessionVerifier,
  SignInMethod,
} from "../ports";
import { WORKSPACE_ROLES, type WorkspaceRole } from "../records";
import { CREDENTIAL_PREFIXES } from "./credential-prefixes";
import {
  mintActorScope,
  mintOrganizationScope,
  mintProjectKeyWorkspaceScope,
  mintProjectScope,
  mintWorkspaceScope,
} from "./mint";
import type {
  ActorScope,
  OrganizationScope,
  ProjectKeyWorkspaceScope,
  ProjectScope,
  WorkspaceScope,
} from "./scope";

export type {
  ActorScope,
  OrganizationScope,
  ProjectKeyWorkspaceScope,
  ProjectScope,
  WorkspaceScope,
} from "./scope";
export { CREDENTIAL_PREFIXES } from "./credential-prefixes";

import { API_SCOPES, type ApiScope } from "./api-scopes";

export { API_SCOPES, isApiScope, SCOPE_PERMISSION_NAMES, type ApiScope } from "./api-scopes";
export { checkApiAccess, checkOrganizationApiAccess } from "./api-access";
export {
  consentToGrant,
  GRANT_CODE_EXCHANGE_MS,
  GRANT_SCOPES_OF_ROLE,
  GRANT_USE_RESOLUTION_MS,
  isGrantListed,
  isGrantRowLive,
  isGrantTokenLive,
  liveGrantOfToken,
  MAX_GRANT_CLIENT_ID_LENGTH,
  recordGrantUse,
  revokeGrant,
  type GrantConsent,
  type GrantConsentDeps,
  type GrantConsentRefusal,
  type GrantTokenRecord,
} from "./grants";

/** Whether `role` is `least` or above it. */
export function hasRole(role: WorkspaceRole, least: WorkspaceRole): boolean {
  return WORKSPACE_ROLES.indexOf(role) >= WORKSPACE_ROLES.indexOf(least);
}

/** The session cookie (ADR 0040): the auth adapter sets it, and REST reads it for session actions. */
export const SESSION_COOKIE_NAME = "__Host-cl_session";

/** The header a session sends to select the workspace of a `workspace` action (ADR 0041). */
export const WORKSPACE_HEADER = "Customer-Lite-Workspace";

/** The header a session sends to select the project of a `project` action (ADR 0041). */
export const PROJECT_HEADER = "Customer-Lite-Project";

/** The header a session sends to select the organization of an `organization` action (ADR 0068). */
export const ORGANIZATION_HEADER = "Customer-Lite-Organization";

/**
 * What authenticated a request: a project API key, a session cookie (ADR
 * 0041), or an OAuth grant's access token on `/mcp` (ADR 0051).
 */
export type Credential = "api_key" | "session" | "oauth_grant";

/** A request authenticated by a project API key: its project and the API scopes the key grants; no role. */
export interface ProjectKeyCaller {
  principal: "project_key";
  credential: "api_key";
  /** Names the key, not its secret: the same for every request it authenticates. */
  keyId: string;
  scope: ProjectScope;
  apiScopes: readonly ApiScope[];
}

/**
 * A request authenticated by a session (ADR 0041): the signed-in user, and the
 * workspace and project IDs its `Customer-Lite-Workspace` and
 * `Customer-Lite-Project` headers select, unverified until a `workspace` or
 * `project` action resolves one against the user's membership.
 */
export interface UserCaller {
  principal: "user";
  credential: "session";
  userId: string;
  /** How the session was signed in, which an acceptance of the Terms records (ADR 0071). */
  signInMethod: SignInMethod | null;
  selectedWorkspaceId: string | undefined;
  selectedProjectId: string | undefined;
  /**
   * The organization ID its `Customer-Lite-Organization` header selects (ADR 0068), unverified
   * until an `organization` action confirms the user is one of its admins.
   */
  selectedOrganizationId?: string | undefined;
}

/**
 * A request authenticated by an OAuth grant's access token (ADR 0051): it acts
 * as the grant's user, on the grant's one project, with the grant's API scopes
 * ∩ the user's current role, which dispatch reads on every call. It is not a
 * session, so `user`-only actions refuse it. Its tenant is fixed: the
 * workspace and project headers are kept as sent only so that dispatch can
 * answer `not_found` to one that names another tenant (ADR 0041).
 */
export interface GrantCaller {
  principal: "user";
  credential: "oauth_grant";
  userId: string;
  grantId: string;
  scope: ProjectScope;
  apiScopes: readonly ApiScope[];
  selectedWorkspaceId: string | undefined;
  selectedProjectId: string | undefined;
}

/** An authenticated API request. It has exactly one principal (ADR 0041). */
export type ApiCaller = ProjectKeyCaller | UserCaller | GrantCaller;

/**
 * The credential a request was authenticated by, as a send confirmation binds
 * it (ADR 0050): the API key's ID, or the session's user ID. A grant's ID joins
 * them with the grant credential (ADR 0051), so a token previewed through one
 * credential is confirmed only through the same one.
 */
export function credentialIdentity(caller: ApiCaller): string {
  switch (caller.credential) {
    case "api_key":
      return `api_key:${caller.keyId}`;
    case "session":
      return `session:${caller.userId}`;
    case "oauth_grant":
      return `oauth_grant:${caller.grantId}`;
  }
}

const API_KEY_PATTERN = new RegExp(`^${CREDENTIAL_PREFIXES.secret}[A-Za-z0-9_-]{16,128}$`);

export function hashApiKey(apiKey: string): string {
  return sha256Hex(apiKey);
}

/**
 * What an `Authorization` header presents (RFC 6750, RFC 7235): a bearer
 * token; the `Bearer` scheme with no token; or another scheme, or none (an
 * empty header). The scheme is matched case-insensitively, and only spaces
 * separate it from the token (RFC 6750's `1*SP`): a tab or other whitespace is
 * not the `Bearer` scheme. The one parser of the header: every bearer
 * credential, of any kind, is read through it.
 */
export type AuthorizationReading =
  { kind: "token"; token: string } | { kind: "no_token" } | { kind: "not_bearer" };

export function readAuthorization(authorization: string): AuthorizationReading {
  const match = /^Bearer(?: +(.*))?$/i.exec(authorization);
  if (match === null) return { kind: "not_bearer" };
  const token = (match[1] ?? "").replace(/ +$/, "");
  return token === "" ? { kind: "no_token" } : { kind: "token", token };
}

/**
 * How coarse a key's last-used time is (ADR 0026): a request writes it only
 * when the recorded use is this old or older, so while writes succeed a busy
 * key costs at most one write per interval, and an idle one none.
 */
export const API_KEY_USE_INTERVAL_MS = 5 * 60_000;

/**
 * Authenticates a bearer token as a project's secret key (`cl_sk_…`), or
 * returns null. A secret key grants every API scope. It also records the key's
 * use, awaited, once the recorded one is `API_KEY_USE_INTERVAL_MS` old, so a
 * key costs at most one write per interval while writes succeed. A failed
 * write is logged and does not refuse the request; the next request tries
 * again.
 */
export async function authenticateApiKey(
  control: ControlStore,
  clock: Clock,
  apiKey: string,
): Promise<ProjectKeyCaller | null> {
  if (!API_KEY_PATTERN.test(apiKey)) return null;
  const found = await control.findApiKey(hashApiKey(apiKey));
  if (found === null) return null;
  const now = clock.now();
  const unlessUsedAfter = now - API_KEY_USE_INTERVAL_MS;
  if (found.lastUsedAt === null || found.lastUsedAt <= unlessUsedAfter) {
    await control
      .recordApiKeyUse({
        projectId: found.project.projectId,
        keyId: found.keyId,
        at: now,
        unlessUsedAfter,
      })
      .catch((error: unknown) => logError("recording an API key's use failed", error));
  }
  return {
    principal: "project_key",
    credential: "api_key",
    keyId: found.keyId,
    scope: mintProjectScope(found.project),
    apiScopes: API_SCOPES,
  };
}

/** The headers `authenticateRequest` reads: the credentials, and the tenant a session selects. */
export interface AuthHeaders {
  authorization?: string | undefined;
  cookie?: string | undefined;
  /** The `Customer-Lite-Workspace` header. */
  workspace?: string | undefined;
  /** The `Customer-Lite-Project` header. */
  project?: string | undefined;
  /** The `Customer-Lite-Organization` header. */
  organization?: string | undefined;
}

/**
 * A session read refused for now (ADR 0040), with the seconds to wait before
 * trying again when they are known. A surface answers it `rate_limited`.
 */
export class SessionRateLimitedError extends Error {
  override readonly name = "SessionRateLimitedError";
  constructor(readonly retryAfterSeconds: number | null) {
    super("the session read is rate limited");
  }
}

/**
 * Authenticates a request's session cookie (ADR 0040, ADR 0041), or returns
 * null. The workspace and project headers are kept as sent; an empty one is
 * not sent. A read refused for now throws `SessionRateLimitedError`.
 */
export async function authenticateSession(
  sessions: SessionVerifier,
  headers: AuthHeaders,
): Promise<UserCaller | null> {
  const session = await sessions.verify(headers.cookie);
  if (session === null) return null;
  if ("rateLimited" in session) {
    throw new SessionRateLimitedError(session.rateLimited.retryAfterSeconds);
  }
  return {
    principal: "user",
    credential: "session",
    userId: session.userId,
    signInMethod: session.signInMethod,
    selectedWorkspaceId: headers.workspace || undefined,
    selectedProjectId: headers.project || undefined,
    selectedOrganizationId: headers.organization || undefined,
  };
}

/**
 * Why a request has no caller (ADR 0051): it presented no credential
 * (`missing`), or it presented a bearer token that is not valid
 * (`invalid_token`, RFC 6750). Core gives only the reason; each surface builds
 * its own `WWW-Authenticate` challenge from it.
 */
export type AuthenticationRefusal = "missing" | "invalid_token";

/** The caller of a request, or why it has none. */
export type Authentication<C extends ApiCaller = ApiCaller> =
  { caller: C } | { refusal: AuthenticationRefusal };

/** The credential verifiers a surface wires besides project keys, which every surface accepts. */
export interface Verifiers {
  /** Session cookies: REST only (ADR 0040). */
  sessions?: SessionVerifier | undefined;
  /** OAuth grants' access tokens: `/mcp` only, where `MCP_OAUTH` is on (ADR 0051). */
  grants?: GrantVerifier | undefined;
}

const GRANT_TOKEN_PATTERN = new RegExp(
  `^${CREDENTIAL_PREFIXES.grantAccessToken}[A-Za-z0-9_-]{32,128}$`,
);

/**
 * Authenticates a grant's access token (ADR 0051), or returns null: the
 * verifier's grant, once the grant's user is still a member of its project's
 * workspace. The membership is read on every request and nothing is written,
 * so a grant whose user left answers `invalid_token` until they rejoin.
 */
async function authenticateGrant(
  control: ControlStore,
  grants: GrantVerifier,
  token: string,
  headers: AuthHeaders,
): Promise<GrantCaller | null> {
  if (!GRANT_TOKEN_PATTERN.test(token)) return null;
  const grant = await grants.verify(token);
  if (grant === null) return null;
  const role = await control.findMembershipRole(grant.project.workspaceId, grant.userId);
  if (role === null) return null;
  return {
    principal: "user",
    credential: "oauth_grant",
    userId: grant.userId,
    grantId: grant.grantId,
    scope: mintProjectScope(grant.project),
    apiScopes: grant.apiScopes,
    selectedWorkspaceId: headers.workspace || undefined,
    selectedProjectId: headers.project || undefined,
  };
}

/**
 * The caller of an API request (ADR 0025, ADR 0041, ADR 0051), whose
 * `credential` says what authenticated it, or the refusal when its credentials
 * are missing or invalid. A request with an `Authorization` header, even an
 * empty one, is a bearer token's, whatever cookie it carries, so a bad token
 * never falls back to the session. The token's form selects the credential:
 * `cl_oat_` a grant, where `grants` is given (on `/mcp` only), anything else a
 * project key. A `Bearer` value that does not authenticate is `invalid_token`;
 * another scheme, or an empty header, presented no bearer token: `missing`.
 * Otherwise it is the session cookie's, where `sessions` is given; without it,
 * as on MCP, no cookie authenticates. A cookie is not a bearer token, so one
 * that does not verify is `missing`, like no credential at all.
 */
export async function authenticateRequest(
  control: ControlStore,
  clock: Clock,
  headers: AuthHeaders,
  verifiers: Verifiers = {},
): Promise<Authentication> {
  // The token's prefix selects the credential: `cl_oat_` a grant, where a verifier is wired.
  const authenticateBearer = (token: string): Promise<ApiCaller | null> =>
    token.startsWith(CREDENTIAL_PREFIXES.grantAccessToken)
      ? verifiers.grants
        ? authenticateGrant(control, verifiers.grants, token, headers)
        : Promise.resolve(null)
      : authenticateApiKey(control, clock, token);
  if (headers.authorization !== undefined) {
    const reading = readAuthorization(headers.authorization);
    // RFC 6750 §3.1: only a presented bearer token can be an invalid one.
    if (reading.kind === "not_bearer") return { refusal: "missing" };
    const caller = reading.kind === "token" ? await authenticateBearer(reading.token) : null;
    return caller ? { caller } : { refusal: "invalid_token" };
  }
  if (headers.cookie === undefined || verifiers.sessions === undefined) {
    return { refusal: "missing" };
  }
  const caller = await authenticateSession(verifiers.sessions, headers);
  return caller ? { caller } : { refusal: "missing" };
}

/** The signed-in user an `actor` action acts for. */
export function actorScopeOf(caller: UserCaller): ActorScope {
  return mintActorScope(caller.userId);
}

/**
 * Why a session's selected workspace or project was not resolved: no header,
 * an unknown tenant or one the user is not a member of, or a role too low.
 */
export type SelectionRefusal = "not_selected" | "not_found" | "role_too_low";

/**
 * The workspace a session selected, once the user's current membership in it
 * is confirmed with at least the `least` role, so a removal or a demotion
 * applies on the next request (ADR 0041). An unknown workspace and one the user
 * is not a member of give the same `not_found`.
 */
export async function workspaceScopeOfUser(
  control: ControlStore,
  caller: UserCaller,
  least: WorkspaceRole,
): Promise<{ ok: true; scope: WorkspaceScope } | { ok: false; reason: SelectionRefusal }> {
  if (caller.selectedWorkspaceId === undefined) return { ok: false, reason: "not_selected" };
  const role = await control.findMembershipRole(caller.selectedWorkspaceId, caller.userId);
  if (role === null) return { ok: false, reason: "not_found" };
  if (!hasRole(role, least)) return { ok: false, reason: "role_too_low" };
  return { ok: true, scope: mintWorkspaceScope(caller.selectedWorkspaceId, caller.userId) };
}

/**
 * The workspace of a project key's own project (ADR 0041's `workspace` row, built by ADR 0039's
 * amendment of 2026-11-28). A key reaches no other workspace, so a workspace header it sends is
 * ignored, as a project header is for project actions; dispatch admits it only to an action whose
 * API scope is `read`.
 */
export function workspaceScopeOfProjectKey(caller: ProjectKeyCaller): ProjectKeyWorkspaceScope {
  return mintProjectKeyWorkspaceScope(caller.scope.workspaceId);
}

/**
 * The workspace of a grant's project (ADR 0041, ADR 0051), once the user's current role there is
 * confirmed to be at least `least`, as `projectScopeOfGrant` confirms it, and that role: a header
 * naming another tenant, or a membership gone, gives `not_found`.
 */
export async function workspaceScopeOfGrant(
  control: ControlStore,
  caller: GrantCaller,
  least: WorkspaceRole,
): Promise<
  { ok: true; scope: WorkspaceScope; role: WorkspaceRole } | { ok: false; reason: SelectionRefusal }
> {
  const resolved = await projectScopeOfGrant(control, caller, least);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    scope: mintWorkspaceScope(caller.scope.workspaceId, caller.userId),
    role: resolved.role,
  };
}

/**
 * The organization a session selected, once the user is confirmed, on this request, to be one of
 * its admins (ADR 0068), so a removed admin is refused on the next request. Membership in one of
 * its workspaces, as admin or member, never gives it. An unknown organization and one the user is
 * not an admin of give the same `not_found`; there is no role to be too low.
 */
export async function organizationScopeOfUser(
  control: ControlStore,
  caller: UserCaller,
): Promise<{ ok: true; scope: OrganizationScope } | { ok: false; reason: SelectionRefusal }> {
  const organizationId = caller.selectedOrganizationId;
  if (organizationId === undefined) return { ok: false, reason: "not_selected" };
  if (!(await control.isOrganizationAdmin(organizationId, caller.userId))) {
    return { ok: false, reason: "not_found" };
  }
  return { ok: true, scope: mintOrganizationScope(organizationId, caller.userId) };
}

/**
 * The project a session selected, once the control plane gives its workspace
 * and the user's current membership there is confirmed with at least the
 * `least` role (ADR 0041). The workspace is the project's, never the workspace
 * header's. An unknown project and one in a workspace the user is not a member
 * of give the same `not_found`. It gives the user's current role there too.
 */
export async function projectScopeOfUser(
  control: ControlStore,
  caller: UserCaller,
  least: WorkspaceRole,
): Promise<
  { ok: true; scope: ProjectScope; role: WorkspaceRole } | { ok: false; reason: SelectionRefusal }
> {
  if (caller.selectedProjectId === undefined) return { ok: false, reason: "not_selected" };
  const found = await control.findProjectRole(caller.selectedProjectId, caller.userId);
  if (found === null) return { ok: false, reason: "not_found" };
  if (!hasRole(found.role, least)) return { ok: false, reason: "role_too_low" };
  return { ok: true, scope: mintProjectScope(found.project), role: found.role };
}

/**
 * The project of a grant (ADR 0051), once the user's current role in its
 * workspace is confirmed to be at least `least`, read on every call so a
 * demotion applies on the next one. Its project is fixed: a workspace or
 * project header that names another tenant, or a membership gone since the
 * request was authenticated, gives `not_found`, as for a session.
 */
export async function projectScopeOfGrant(
  control: ControlStore,
  caller: GrantCaller,
  least: WorkspaceRole,
): Promise<
  { ok: true; scope: ProjectScope; role: WorkspaceRole } | { ok: false; reason: SelectionRefusal }
> {
  const { workspaceId, projectId } = caller.scope;
  const namesAnother =
    (caller.selectedWorkspaceId !== undefined && caller.selectedWorkspaceId !== workspaceId) ||
    (caller.selectedProjectId !== undefined && caller.selectedProjectId !== projectId);
  if (namesAnother) return { ok: false, reason: "not_found" };
  const role = await control.findMembershipRole(workspaceId, caller.userId);
  if (role === null) return { ok: false, reason: "not_found" };
  if (!hasRole(role, least)) return { ok: false, reason: "role_too_low" };
  return { ok: true, scope: caller.scope, role };
}

const OPERATOR_TOKEN_PATTERN = new RegExp(`^${CREDENTIAL_PREFIXES.operator}[A-Za-z0-9_-]{32,128}$`);

/** Whether `token` has the form of an operator token (ADR 0035): `cl_op_` and 32 to 128 characters. */
export function isOperatorToken(token: string): boolean {
  return OPERATOR_TOKEN_PATTERN.test(token);
}

/**
 * Whether an `Authorization: Bearer cl_op_…` header carries the configured
 * operator token (ADR 0035). Both are hashed before comparing, so the time taken
 * does not reveal how much of the token matched.
 */
export function authenticateOperator(
  operatorToken: string,
  authorization: string | undefined,
): boolean {
  const reading = readAuthorization(authorization ?? "");
  const presented = reading.kind === "token" ? reading.token : undefined;
  if (presented === undefined || !isOperatorToken(presented) || !isOperatorToken(operatorToken)) {
    return false;
  }
  return sha256Hex(presented) === sha256Hex(operatorToken);
}

/**
 * Sender replication writes to each project the control plane lists under the
 * workspace it replicates (ADR 0035); `project` comes from that listing.
 */
export function scopeForSenderReplication(project: ProjectRef): ProjectScope {
  return mintProjectScope(project);
}

/**
 * A workspace's purge empties each project the control plane lists under the workspace whose
 * purge it started (ADR 0064); `project` comes from that listing.
 */
export function scopeForWorkspacePurge(project: ProjectRef): ProjectScope {
  return mintProjectScope(project);
}

/**
 * A project read by an action on its workspace, which shows the project's own settings
 * (ADR 0046): `project` is one the control plane lists under a workspace the caller's
 * membership was confirmed in, or the one it just created for the caller.
 */
export function scopeForWorkspaceProject(project: ProjectRef): ProjectScope {
  return mintProjectScope(project);
}

/**
 * The send budget wakes the projects that registered as waiting with their own scope (ADR 0013);
 * `project` comes from that registry, and the project's store refuses one it is not bound to.
 */
export function scopeForBudgetWake(project: ProjectRef): ProjectScope {
  return mintProjectScope(project);
}

/**
 * The scheduler on Postgres fires a project's wake in the scope of its workspace binding (ADR
 * 0079, decision 11): `project` comes from `runtime.project_bindings`, which the executor writes
 * from the first command's scope, and the executor refuses one the project is not bound to.
 */
export function scopeForScheduledWake(project: ProjectRef): ProjectScope {
  return mintProjectScope(project);
}

/** Delivery jobs are produced by core's outbox, so their project is trusted. */
export function scopeForDeliveryJob(job: DeliveryJob): ProjectScope {
  return mintProjectScope({ workspaceId: job.workspaceId, projectId: job.projectId });
}

/**
 * Provider events arrive without project authentication. The project comes from
 * the send-time tags and must exist; the command that applies the events then
 * confirms each one against the stored message row before any write.
 */
export async function scopeForProviderEvent(
  control: ControlStore,
  taggedProjectId: string,
): Promise<ProjectScope | null> {
  const project: ProjectRef | null = await control.findProject(taggedProjectId);
  return project ? mintProjectScope(project) : null;
}

/**
 * Send approval links arrive without project authentication and name their
 * project in the path (ADR 0033). The project must exist in the control plane,
 * and its workspace must be open (ADR 0064), so an unknown or closed one never
 * reaches a project store; the decide command then checks the link's secret
 * before it reads anything else.
 */
export async function scopeForApprovalLink(
  control: ControlStore,
  projectId: string,
): Promise<ProjectScope | null> {
  const project = await control.findOpenProject(projectId);
  return project ? mintProjectScope(project) : null;
}

/**
 * One-click unsubscribe links arrive without project authentication and name
 * their project in the path (ADR 0036). As with approval links, the project
 * must exist in the control plane, so an unknown one never reaches a project
 * store; the unsubscribe command then checks the token against the stored
 * message before it reads or writes anything else. A closed workspace's link
 * still works, because it only stops mail (ADR 0064).
 */
export async function scopeForUnsubscribeLink(
  control: ControlStore,
  projectId: string,
): Promise<ProjectScope | null> {
  const project = await control.findProject(projectId);
  return project ? mintProjectScope(project) : null;
}

/**
 * Recorded clicks come from the `tracking` queue (ADR 0046), which only the
 * tracker writes, from a token it verified. The project must still exist in the
 * control plane, so a deleted one never reaches a project store; the command
 * then confirms each click against the stored message before any write.
 */
export async function scopeForTrackingEvent(
  control: Pick<ControlStore, "findProject">,
  projectId: string,
): Promise<ProjectScope | null> {
  const project = await control.findProject(projectId);
  return project ? mintProjectScope(project) : null;
}

/**
 * Webhook batches come from the `webhooks` queue (ADR 0059), which only the project stores'
 * drain writes. The project must still exist in the control plane, and in the workspace the
 * batch names, as for a delivery job, so a batch never reaches another tenant's store; null
 * otherwise, and the batch is dropped.
 */
export async function scopeForWebhookBatch(
  control: Pick<ControlStore, "findProject">,
  batch: { workspaceId: string; projectId: string },
): Promise<ProjectScope | null> {
  const project = await control.findProject(batch.projectId);
  return project !== null && project.workspaceId === batch.workspaceId
    ? mintProjectScope(project)
    : null;
}
