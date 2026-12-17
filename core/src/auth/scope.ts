// SPDX-License-Identifier: AGPL-3.0-only
declare const projectScopeBrand: unique symbol;
declare const workspaceScopeBrand: unique symbol;
declare const projectKeyWorkspaceScopeBrand: unique symbol;
declare const actorScopeBrand: unique symbol;
declare const organizationScopeBrand: unique symbol;

/**
 * The verified project a request, job, or event acts on. Only `core/auth` mints
 * one, from a verified source (ADR 0018); repositories never take a project ID.
 */
export interface ProjectScope {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly [projectScopeBrand]: true;
}

/**
 * The verified workspace a `workspace` action acts on (ADR 0041): a session's
 * selected workspace, once the user's membership and role are confirmed, and
 * that user, so a write can check their role again in the same statement. Only
 * `core/auth` mints one.
 */
export interface WorkspaceScope {
  readonly workspaceId: string;
  /** The signed-in user whose membership was confirmed. */
  readonly userId: string;
  readonly [workspaceScopeBrand]: true;
}

/**
 * The workspace of a project key's own project, for a `workspace` action a key may call (ADR
 * 0041's `workspace` row, built by ADR 0039's amendment of 2026-11-28): only one whose API scope
 * is `read`. A key belongs to a project, not a person, so it names no user. Only `core/auth`
 * mints one.
 */
export interface ProjectKeyWorkspaceScope {
  readonly workspaceId: string;
  readonly userId: null;
  readonly [projectKeyWorkspaceScopeBrand]: true;
}

/**
 * The signed-in user an `actor` action acts for (ADR 0041), from a verified
 * session; it names no tenant. Only `core/auth` mints one.
 */
export interface ActorScope {
  readonly userId: string;
  readonly [actorScopeBrand]: true;
}

/**
 * The verified organization an `organization` action acts on (ADR 0068): a session's selected
 * organization, once the user is confirmed to be one of its admins, and that user. Membership in
 * a workspace never gives one. Only `core/auth` mints one.
 */
export interface OrganizationScope {
  readonly organizationId: string;
  /** The signed-in organization admin. */
  readonly userId: string;
  readonly [organizationScopeBrand]: true;
}
