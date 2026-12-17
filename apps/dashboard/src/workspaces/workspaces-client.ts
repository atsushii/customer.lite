// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiScope } from "@customer-lite/api-client";

// What the dashboard needs from the session-only actions of ADR 0041: the
// `workspaces.*`, `members.*`, `projects.*`, and `apiKeys.*` actions, the
// `grants.*` actions of ADR 0051, and the `invitations.*` actions of ADR 0070, with the shapes the API answers. `createApiWorkspacesClient()` implements it on surfaces/api-client;
// the fake implements it with no server, for `vite` development and tests.

export type Role = "member" | "admin";

export interface Workspace {
  id: string;
  name: string;
  createdAt: number;
  /** The signed-in user's role in the workspace. */
  role: Role;
  /**
   * Whether a sending workflow version goes live only after a person approves it
   * (ADR 0033); off by default (ADR 0044).
   */
  sendApprovalRequired: boolean;
}

export interface Member {
  userId: string;
  /** The address the member signs in with. */
  email: string;
  role: Role;
  /** When the user became a member. */
  createdAt: number;
}

/**
 * A pending invitation to a workspace (ADR 0070): neither accepted nor revoked, perhaps expired.
 * Never its token.
 */
export interface Invitation {
  /** The invitation's ID (`inv_…`), which revoking takes. */
  id: string;
  /** The invited address. */
  email: string;
  /** The role the invitee gets on accepting. */
  role: Role;
  /** The admin who issued it last; null once that user is deleted. */
  invitedBy: string | null;
  /** When it was last issued. */
  issuedAt: number;
  /** When its link stops working. */
  expiresAt: number;
}

/**
 * An invitation just issued, and how its link reached the invitee: mailed, or, on an
 * installation with no system mail, answered here for the admin to pass on. `link` is
 * the link with its token, answered this once.
 */
export type IssuedInvitation =
  | { invitation: Invitation; delivery: "email" }
  | { invitation: Invitation; delivery: "link"; link: string };

/** A workspace's project, which holds its customers, workflows, and API keys. */
export interface Project {
  id: string;
  createdAt: number;
}

/** A project's API key as every answer but its creation shows it: never the key itself. */
export interface ApiKey {
  id: string;
  /** The name a person gave it when creating it: user-written text; null without one. */
  name: string | null;
  /** The key's type prefix, such as `cl_sk_`. */
  prefix: string;
  /** The key's last four characters. */
  last4: string;
  createdAt: number;
  /** The user who created it; null for a key made before users. */
  createdBy: string | null;
  /** When it was revoked; null while it authenticates. */
  revokedAt: number | null;
  /** When it last authenticated a request, up to five minutes behind; null if never. */
  lastUsedAt: number | null;
}

/** Whether the key authenticates: it has not been revoked. */
export function isActiveKey(key: ApiKey): boolean {
  return key.revokedAt === null;
}

/** A key just created, with its plaintext `secret`, which no later answer shows. */
export interface CreatedApiKey {
  key: ApiKey;
  secret: string;
}

/**
 * An AI assistant the signed-in user connected to MCP by OAuth (ADR 0051): one grant, which
 * acts as the user on one workspace's project. Never a token.
 */
export interface Grant {
  /** The grant's ID (`grt_…`), which revoking takes. */
  id: string;
  /** The client's ID: for a client that publishes its metadata, that document's URL. */
  clientId: string;
  /** The name the client's metadata gives itself, which the client asserts; null if none. */
  clientName: string | null;
  workspaceId: string;
  workspaceName: string;
  projectId: string;
  /** The API scopes the user gave it at consent. */
  scopes: ApiScope[];
  /** When the user consented. */
  createdAt: number;
  /** When it ends unless revoked first. */
  expiresAt: number;
  /** When it was last used, to five minutes; null if never used. */
  lastUsedAt: number | null;
}

/**
 * The API's error codes the workspace pages explain. The API client's `ApiError`
 * and the fake's `WorkspacesError` both carry one as `code`.
 */
const EXPLAINED = [
  "validation_error",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "workspace_limit_reached",
  "rate_limited",
  "invitation_delivery_failed",
  "subscription_required",
  "temporarily_unavailable",
] as const;

export type WorkspacesErrorCode = (typeof EXPLAINED)[number];

/**
 * The refusal's code when it is one the dashboard explains; anything else, a
 * network failure included, is null. Read by shape, as either client's error has it.
 */
export function workspacesErrorCode(error: unknown): WorkspacesErrorCode | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && (EXPLAINED as readonly string[]).includes(code)
    ? (code as WorkspacesErrorCode)
    : null;
}

/** That the server is busy (`temporarily_unavailable`, ADR 0079): it did nothing, and soon will. */
export const SERVER_BUSY_SENTENCE = "The server is busy.";
/** What a page says when the server answered `temporarily_unavailable`. */
export const SERVER_BUSY = `${SERVER_BUSY_SENTENCE} Try again in a moment.`;
/**
 * What a page says when the server answered a change `temporarily_unavailable`. Unlike no answer,
 * whose change may have been made, the server rolled it back, so the page says nothing changed.
 */
export const SERVER_BUSY_UNCHANGED =
  "Nothing was changed: the server is busy. Try again in a moment.";

/** SERVER_BUSY_UNCHANGED when a change failed because the server was busy; null otherwise. */
export function busyChangeRefusal(error: unknown): string | null {
  return workspacesErrorCode(error) === "temporarily_unavailable" ? SERVER_BUSY_UNCHANGED : null;
}

/** Whether the server answered the request, refusing it, rather than leaving it unanswered. */
export function isAnswered(error: unknown): boolean {
  return typeof (error as { code?: unknown } | null)?.code === "string";
}

/**
 * The server's own reason for a refusal, as a sentence: its message, capitalized and with a full
 * stop; or null when it gave none. For a refusal whose
 * code has causes the page cannot tell apart and the server can, such as which limit was reached.
 */
export function refusalReason(error: unknown): string | null {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== "string" || !isAnswered(error)) return null;
  const trimmed = message.trim();
  if (trimmed === "") return null;
  const sentence = trimmed[0]!.toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/**
 * An organization the signed-in user is an admin of (ADR 0068): the billing account its
 * workspaces share, with those workspaces.
 */
export interface Organization {
  id: string;
  /** What its admins call it: its first workspace's name until one of them renames it. */
  name: string;
  createdAt: number;
  workspaces: { id: string; name: string; closed: boolean }[];
}

/** The organization a workspace belongs to, among those the user is an admin of; else null. */
export function organizationOf(
  organizations: readonly Organization[],
  workspaceId: string,
): Organization | null {
  return organizations.find((o) => o.workspaces.some((w) => w.id === workspaceId)) ?? null;
}

export interface WorkspacesClient {
  /** The workspaces the signed-in user is a member of, with their role in each. */
  listWorkspaces(): Promise<Workspace[]>;
  /**
   * Creates a workspace with the user as its admin; a retry with the same key returns the same
   * workspace. With `organizationId`, one the user is an admin of, it joins that organization and
   * its plan; without, it starts an organization of its own. An organization the user is not an
   * admin of answers not_found.
   */
  createWorkspace(
    name: string,
    idempotencyKey: string,
    organizationId?: string,
  ): Promise<Workspace>;
  /** The organizations the signed-in user is an admin of, oldest first, with their workspaces. */
  listOrganizations(): Promise<Organization[]>;
  /**
   * Renames an organization the user is an admin of, with the workspace-name rules; renaming it to
   * its name changes nothing. Any other organization answers not_found.
   */
  renameOrganization(
    organizationId: string,
    name: string,
  ): Promise<Pick<Organization, "id" | "name">>;
  /** The workspace's members, oldest first. */
  listMembers(workspaceId: string): Promise<Member[]>;
  setMemberRole(workspaceId: string, userId: string, role: Role): Promise<Member>;
  removeMember(workspaceId: string, userId: string): Promise<void>;
  /** The workspace's pending invitations, expired ones included, oldest first; admins only. */
  listInvitations(workspaceId: string): Promise<Invitation[]>;
  /**
   * Invites an address with a role; admins only. Inviting an address with a pending
   * invitation issues it again: the same invitation, a new link, and the old link ends.
   */
  inviteMember(workspaceId: string, email: string, role: Role): Promise<IssuedInvitation>;
  /** Revokes a pending invitation; one that is not pending answers not_found. */
  revokeInvitation(workspaceId: string, invitationId: string): Promise<void>;
  /**
   * Accepts an invitation with the token from its link, as the signed-in user, and answers
   * the workspace with their role in it.
   */
  acceptInvitation(token: string): Promise<Workspace>;
  /** Turns send approval on or off; admins only. Answers the workspace, without the user's role. */
  setSendApproval(workspaceId: string, required: boolean): Promise<Omit<Workspace, "role">>;
  /** The workspace's projects, oldest first; a workspace has at most one for now. */
  listProjects(workspaceId: string): Promise<Project[]>;
  /** Creates the workspace's project; a retry with the same key returns it, and a second answers conflict. */
  createProject(workspaceId: string, idempotencyKey: string): Promise<Project>;
  /** The project's keys, revoked ones included, oldest first. */
  listApiKeys(projectId: string): Promise<ApiKey[]>;
  /**
   * Creates a key and answers its plaintext, this once. A retry with the same idempotency
   * key answers conflict, with a message that names the key the first call created.
   */
  createApiKey(
    projectId: string,
    request: { name: string | null; idempotencyKey: string },
  ): Promise<CreatedApiKey>;
  /** Revokes a key; revoking a revoked key answers it unchanged. */
  revokeApiKey(projectId: string, keyId: string): Promise<ApiKey>;
  /** The user's own grants that can still be used, in all their workspaces, newest first. */
  listGrants(): Promise<Grant[]>;
  /** Revokes one of the user's grants; one that ended already succeeds, another's answers not_found. */
  revokeGrant(grantId: string): Promise<void>;
}
