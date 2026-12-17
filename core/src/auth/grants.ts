// SPDX-License-Identifier: AGPL-3.0-only
import type {
  AuthorizationServerStore,
  Clock,
  ControlStore,
  GrantRecord,
  IdGenerator,
  VerifiedGrant,
} from "../ports";
import type { WorkspaceRole } from "../records";
import type { ApiAccessEntitlement } from "../extensions/api-access";
import { checkApiAccess } from "./api-access";
import { API_SCOPES, isApiScope, type ApiScope } from "./api-scopes";

/**
 * The API scopes each workspace role may give a grant (ADR 0051): at consent,
 * and again at every dispatch, against the user's current role.
 */
export const GRANT_SCOPES_OF_ROLE: Record<WorkspaceRole, readonly ApiScope[]> = {
  member: ["read", "write", "send"],
  admin: API_SCOPES,
};

/** What a user chose on the consent page; the scopes are as submitted, not yet checked. */
export interface GrantConsent {
  userId: string;
  clientId: string;
  projectId: string;
  apiScopes: readonly string[];
}

export interface GrantConsentDeps {
  control: ControlStore;
  ids: IdGenerator;
  clock: Clock;
  /** How long a grant lasts after consent, whatever its use. */
  lifetimeMs: number;
  /** Whether the chosen project's workspace may be reached through the API (ADR 0076). */
  apiAccess: ApiAccessEntitlement;
}

/**
 * Why a consent creates no grant: a client ID that is empty or too long;
 * scopes that are empty, unknown, or repeated; a project that does not exist
 * or is in a workspace the user is not a member of; a scope the user's role
 * there does not allow; or, after all of those, an organization that needs a
 * paid subscription, or API access that cannot be read (ADR 0076).
 */
export type GrantConsentRefusal =
  | "invalid_client"
  | "invalid_scopes"
  | "not_found"
  | "scope_not_allowed"
  | "subscription_required"
  | "api_access_unavailable";

/** The longest client ID a grant keeps: a CIMD URL, which the authorization server bounds too. */
export const MAX_GRANT_CLIENT_ID_LENGTH = 2048;

/**
 * Creates the grant of a consent (ADR 0051), once the user's current
 * membership in the project's workspace allows every chosen scope and the
 * workspace is entitled to API access (ADR 0076). Each consent creates a new
 * grant; none replaces another.
 */
export async function consentToGrant(
  deps: GrantConsentDeps,
  consent: GrantConsent,
): Promise<
  | { ok: true; grant: GrantRecord }
  | { ok: false; reason: Exclude<GrantConsentRefusal, "subscription_required"> }
  | { ok: false; reason: "subscription_required"; organizationId: string | null }
> {
  if (!(Number.isFinite(deps.lifetimeMs) && deps.lifetimeMs > 0)) {
    throw new Error("a grant's lifetime must be a finite, positive number of milliseconds");
  }
  if (consent.clientId === "" || consent.clientId.length > MAX_GRANT_CLIENT_ID_LENGTH) {
    return { ok: false, reason: "invalid_client" };
  }
  const scopes = consent.apiScopes;
  if (scopes.length === 0 || !scopes.every(isApiScope) || new Set(scopes).size !== scopes.length) {
    return { ok: false, reason: "invalid_scopes" };
  }
  const found = await deps.control.findProjectRole(consent.projectId, consent.userId);
  if (found === null) return { ok: false, reason: "not_found" };
  const allowed = GRANT_SCOPES_OF_ROLE[found.role];
  if (!scopes.every((scope) => allowed.includes(scope))) {
    return { ok: false, reason: "scope_not_allowed" };
  }
  const now = deps.clock.now();
  const entitled = await checkApiAccess(deps.apiAccess, found.project.workspaceId, now);
  if (entitled.outcome === "unavailable") return { ok: false, reason: "api_access_unavailable" };
  if (entitled.outcome === "subscription_required") {
    return { ok: false, reason: "subscription_required", organizationId: entitled.organizationId };
  }
  const grant: GrantRecord = {
    id: deps.ids.next("grt"),
    userId: consent.userId,
    clientId: consent.clientId,
    workspaceId: found.project.workspaceId,
    projectId: found.project.projectId,
    apiScopes: scopes,
    createdAt: now,
    expiresAt: now + deps.lifetimeMs,
    revokedAt: null,
    lastUsedAt: null,
  };
  await deps.control.insertGrant(grant);
  return { ok: true, grant };
}

/**
 * An access token's row as the authorization server stores it (ADR 0051):
 * `grantId` is its reference, which names the grant whose consent issued it.
 * Times are milliseconds since the epoch.
 */
export interface GrantTokenRecord {
  grantId: string | null;
  userId: string | null;
  clientId: string;
  /** The resources (RFC 8707) it was issued for. */
  audiences: readonly string[];
  expiresAt: number;
  /** Marked revoked by the authorization server, as dashboard sign-out does. */
  revoked: boolean;
}

/**
 * Whether a grant still stands at `now` (ADR 0051): not revoked and not past
 * its end. A time that is not a number never counts as live.
 */
export function isGrantRowLive(grant: GrantRecord, now: number): boolean {
  return grant.revokedAt === null && grant.expiresAt > now;
}

/**
 * Whether an access token's row is live at `now` (ADR 0051): it names a grant,
 * is not revoked, is not past its end, and was issued for `resource`.
 */
export function isGrantTokenLive(
  token: GrantTokenRecord,
  resource: string,
  now: number,
): token is GrantTokenRecord & { grantId: string } {
  return (
    token.grantId !== null &&
    !token.revoked &&
    token.expiresAt > now &&
    token.audiences.includes(resource)
  );
}

/**
 * The one rule of a grant's liveness (ADR 0051): the grant an access token
 * stands for, when the token is live and so is its grant, and the grant is of
 * the token's user and client; otherwise null.
 */
export async function liveGrantOfToken(
  control: ControlStore,
  token: GrantTokenRecord | null,
  resource: string,
  now: number,
): Promise<VerifiedGrant | null> {
  if (token === null || !isGrantTokenLive(token, resource, now)) return null;
  const grant = await control.findGrant(token.grantId);
  if (grant === null || !isGrantRowLive(grant, now)) return null;
  if (grant.userId !== token.userId || grant.clientId !== token.clientId) return null;
  return {
    grantId: grant.id,
    userId: grant.userId,
    project: { workspaceId: grant.workspaceId, projectId: grant.projectId },
    apiScopes: grant.apiScopes,
    lastUsedAt: grant.lastUsedAt,
  };
}

/**
 * How long after consent a grant is listed without a live token (ADR 0051):
 * the code's lifetime, 60 seconds, plus 60, the time between consent and the
 * client's code exchange.
 */
export const GRANT_CODE_EXCHANGE_MS = 120_000;

/**
 * Whether a grant is listed as one the user can still use at `now` (ADR 0051):
 * it stands, and it has a live token or its code may still be exchanged. A
 * grant whose tokens the authorization server ended is never listed.
 */
export function isGrantListed(grant: GrantRecord, hasLiveToken: boolean, now: number): boolean {
  return (
    isGrantRowLive(grant, now) && (hasLiveToken || now - grant.createdAt < GRANT_CODE_EXCHANGE_MS)
  );
}

/**
 * Revokes a grant (ADR 0051): ends it first, which every use of its tokens
 * checks, so they are refused from then on whatever follows; then deletes its
 * tokens. A failed deletion is answered, not thrown: the revocation stands,
 * and the daily cron deletes the token rows of ended grants.
 */
export async function revokeGrant(
  control: ControlStore,
  authorizationServer: AuthorizationServerStore,
  grantId: string,
  now: number,
): Promise<{ tokensDeleted: true } | { tokensDeleted: false; error: unknown }> {
  await control.endGrant(grantId, now);
  try {
    await authorizationServer.deleteTokensOf(grantId);
    return { tokensDeleted: true };
  } catch (error) {
    return { tokensDeleted: false, error };
  }
}

/** How coarse a grant's last use is (ADR 0051): at most one write per grant in this time. */
export const GRANT_USE_RESOLUTION_MS = 5 * 60_000;

/**
 * Records that a grant was used at `now`, when its recorded use is missing or
 * more than `GRANT_USE_RESOLUTION_MS` old. The last use is a hint for the user,
 * so the verifier logs a failed write and still admits the call.
 */
export async function recordGrantUse(
  control: ControlStore,
  grant: VerifiedGrant,
  now: number,
): Promise<void> {
  const usedSince = now - GRANT_USE_RESOLUTION_MS;
  if (grant.lastUsedAt !== null && grant.lastUsedAt >= usedSince) return;
  await control.recordGrantUse(grant.grantId, now, usedSince);
}
