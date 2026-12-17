// SPDX-License-Identifier: AGPL-3.0-only
import type { SignInUser } from "../auth/sign-in-client";
import { ACCEPT_INVITATION_PATH } from "../pages/invitations/paths";
import type {
  ApiKey,
  Grant,
  Invitation,
  IssuedInvitation,
  Member,
  Organization,
  Project,
  Role,
  Workspace,
  WorkspacesClient,
  WorkspacesErrorCode,
} from "./workspaces-client";

/** The fake client's refusals, with the code the API would answer. */
export class WorkspacesError extends Error {
  readonly code: WorkspacesErrorCode;

  constructor(code: WorkspacesErrorCode, message = "") {
    super(message);
    this.name = "WorkspacesError";
    this.code = code;
  }
}

/** How many workspaces a user may create; the API's default `MAX_WORKSPACES_PER_USER` (ADR 0041). */
export const FAKE_WORKSPACE_LIMIT = 3;
/** Where the fake keeps its state between reloads. */
export const FAKE_WORKSPACES_STORAGE_KEY = "customer-lite.fake-workspaces";

interface StoredWorkspace {
  id: string;
  name: string;
  createdAt: number;
  createdBy: string;
  idempotencyKey: string;
  members: Member[];
  /** Absent in state stored before the setting existed: off, its default. */
  sendApprovalRequired?: boolean;
  /**
   * Absent in state stored before workspaces were created with their project.
   * A project created with its workspace has no key of its own.
   */
  project?: Project & { idempotencyKey: string | null };
  /** The project's keys, without their secrets, which the fake never keeps. */
  keys?: (ApiKey & { idempotencyKey: string })[];
  /**
   * Its members' MCP OAuth grants (ADR 0051), on its project. The fake has no consent page,
   * so only stored state, as a test or a developer writes it, has any.
   */
  grants?: FakeGrant[];
  /** Absent in state stored before invitations existed: none. */
  invitations?: FakeInvitation[];
  /**
   * The organization it belongs to (ADR 0068), whose one admin is its creator. Absent in state
   * stored before organizations existed: an organization of its own, `organizationIdOf`.
   */
  organizationId?: string;
  /**
   * The name an admin gave the organization this workspace started, the one `organizationIdOf`
   * names after it. Absent until then: the organization is called by the workspace's name.
   */
  organizationName?: string;
}

/** The workspace's organization: its own, as every workspace's is until one is added to another's. */
function organizationIdOf(workspace: StoredWorkspace): string {
  return workspace.organizationId ?? `org_${workspace.id}`;
}

/**
 * An invitation as the fake keeps it. The API stores only its token's hash; the fake keeps the
 * token, in this tab's storage only, so that a developer can accept it.
 */
interface FakeInvitation extends Invitation {
  token: string;
  acceptedAt: number | null;
  revokedAt: number | null;
  /** When it was issued each time, for the workspace's limit. */
  issues: number[];
}

/** How many invitations a workspace may issue in 24 hours (ADR 0070). */
export const FAKE_INVITATIONS_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const INVITATION_LIFETIME_MS = 7 * DAY_MS;

/** The fake's workspace clients, with `members.add`, which the dashboard no longer calls. */
export interface FakeWorkspacesClient extends WorkspacesClient {
  /**
   * Adds a user who has signed in (`signedIn`) to the workspace, as `members.add` does (ADR
   * 0041): for tests and development to start with members, since the dashboard only invites.
   */
  addMember(workspaceId: string, email: string, role: Role): Promise<Member>;
}

/** A grant as the fake keeps it: the user who gave it, and when it was revoked. */
export type FakeGrant = Omit<Grant, "workspaceId" | "workspaceName" | "projectId"> & {
  userId: string;
  revokedAt: number | null;
};

/**
 * Workspace actions with no server, for `vite` development and tests. They
 * answer as the API does (ADR 0041): a user starts with no workspace; creating
 * one makes them its admin, up to 3, and creates its one project, and a
 * repeated idempotency key returns the first workspace. Adding, re-roling, and removing members, and
 * turning send approval on or off, needs `admin`, and a
 * workspace always keeps an admin. `signedIn` lists the addresses that have
 * signed in, which alone can be added; by default any address has. An admin
 * invites an address (ADR 0070): `delivery` says whether the invitation is
 * mailed, which the fake only pretends, or answered as a link, as on an
 * installation with no system mail. Only the invited address accepts it, once,
 * within 7 days, while it is not revoked or issued again; a workspace issues at
 * most 20 in 24 hours. `installationAdmins` are the
 * addresses ADMIN_EMAILS lists, whom no workspace admin may demote or remove.
 * A workspace has at most one project, whose admins manage its API keys; a key's
 * secret is answered once and never kept, so it is never stored either. A user
 * lists and revokes only their own grants that can still be used, in the
 * workspaces they are still in, as `grants.*` do.
 * State survives a reload in sessionStorage when storage is available.
 */
export function createFakeWorkspacesClient({
  currentUser,
  signedIn = () => true,
  delivery = "email",
  installationAdmins = [],
  now = () => Date.now(),
}: {
  currentUser: () => Promise<SignInUser | null>;
  signedIn?: (email: string) => boolean;
  delivery?: IssuedInvitation["delivery"];
  installationAdmins?: readonly string[];
  now?: () => number;
}): FakeWorkspacesClient {
  const workspaces: StoredWorkspace[] = load();
  // Workspaces, projects, and keys share one counter: after a reload, continue past every stored ID.
  const storedIds = JSON.stringify(workspaces).match(/_fake\d+/g) ?? [];
  let nextId = 1 + Math.max(0, ...storedIds.map((id) => Number(id.slice("_fake".length))));

  async function me(): Promise<SignInUser> {
    const user = await currentUser();
    // As the API: a request whose session has ended is unauthorized.
    if (user === null) throw new WorkspacesError("unauthorized");
    return user;
  }

  function view(workspace: StoredWorkspace): Omit<Workspace, "role"> {
    return {
      id: workspace.id,
      name: workspace.name,
      createdAt: workspace.createdAt,
      sendApprovalRequired: workspace.sendApprovalRequired ?? false,
    };
  }

  function summary(workspace: StoredWorkspace, userId: string): Workspace {
    const role = workspace.members.find((member) => member.userId === userId)!.role;
    return { ...view(workspace), role };
  }

  /** The workspace, when the user is a member with at least `role`. */
  async function asMember(workspaceId: string, role: Role = "member") {
    const user = await me();
    const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
    const membership = workspace?.members.find((member) => member.userId === user.id);
    if (workspace === undefined || membership === undefined) throw new WorkspacesError("not_found");
    if (role === "admin" && membership.role !== "admin") throw new WorkspacesError("forbidden");
    return workspace;
  }

  /** The workspace that holds the project, when the user is a member with at least `role`. */
  async function asProjectMember(projectId: string, role: Role) {
    const owner = workspaces.find((workspace) => workspace.project?.id === projectId);
    if (owner === undefined) {
      await me();
      throw new WorkspacesError("not_found");
    }
    const workspace = await asMember(owner.id, role);
    return { project: workspace.project!, keys: (workspace.keys ??= []) };
  }

  function isInstallationAdmin(member: Member): boolean {
    return installationAdmins.includes(member.email);
  }

  function adminsLeftWithout(workspace: StoredWorkspace, userId: string): number {
    return workspace.members.filter((m) => m.role === "admin" && m.userId !== userId).length;
  }

  async function listOrganizations(): Promise<Organization[]> {
    const user = await me();
    const organizations = new Map<string, Organization & { admin: string }>();
    for (const workspace of workspaces) {
      const id = organizationIdOf(workspace);
      // The first workspace of an organization is the one that started it.
      const organization = organizations.get(id) ?? {
        id,
        name: workspace.organizationName ?? workspace.name,
        createdAt: workspace.createdAt,
        workspaces: [],
        admin: workspace.createdBy,
      };
      organization.workspaces.push({ id: workspace.id, name: workspace.name, closed: false });
      organizations.set(id, organization);
    }
    return [...organizations.values()]
      .filter((organization) => organization.admin === user.id)
      .map(({ admin: _admin, ...organization }) => organization);
  }

  return {
    async listWorkspaces() {
      const user = await me();
      return workspaces
        .filter((workspace) => workspace.members.some((member) => member.userId === user.id))
        .map((workspace) => summary(workspace, user.id));
    },

    listOrganizations,

    async renameOrganization(organizationId, name) {
      const trimmed = name.trim();
      if (trimmed === "" || trimmed.length > 100) throw new WorkspacesError("validation_error");
      // As the API: an organization the user is not an admin of is not found, as an unknown one.
      if (!(await listOrganizations()).some((o) => o.id === organizationId)) {
        throw new WorkspacesError("not_found");
      }
      const first = workspaces.find((w) => organizationIdOf(w) === organizationId)!;
      first.organizationName = trimmed;
      store(workspaces);
      return { id: organizationId, name: trimmed };
    },

    // The fake's organization admin is the user who created its first workspace.
    async createWorkspace(name, idempotencyKey, organizationId) {
      const user = await me();
      const trimmed = name.trim();
      if (trimmed === "" || trimmed.length > 100) throw new WorkspacesError("validation_error");
      const replayed = workspaces.find(
        (w) => w.createdBy === user.id && w.idempotencyKey === idempotencyKey,
      );
      if (replayed !== undefined) {
        if (replayed.name !== trimmed) throw new WorkspacesError("conflict");
        // As the API: a workspace stored before workspaces had their project answers a replay so.
        if (replayed.project === undefined) throw new WorkspacesError("conflict");
        return summary(replayed, user.id);
      }
      if (
        organizationId !== undefined &&
        !(await listOrganizations()).some((o) => o.id === organizationId)
      ) {
        throw new WorkspacesError("not_found");
      }
      if (workspaces.filter((w) => w.createdBy === user.id).length >= FAKE_WORKSPACE_LIMIT) {
        throw new WorkspacesError("workspace_limit_reached");
      }
      const createdAt = now();
      // The workspace and its project share the number, so workspaces stay ws_fake1, ws_fake2, ….
      const n = nextId++;
      const workspace: StoredWorkspace = {
        id: `ws_fake${n}`,
        name: trimmed,
        createdAt,
        createdBy: user.id,
        idempotencyKey,
        members: [{ userId: user.id, email: user.email, role: "admin", createdAt }],
        project: { id: `prj_fake${n}`, createdAt, idempotencyKey: null },
        ...(organizationId === undefined ? {} : { organizationId }),
      };
      workspaces.push(workspace);
      store(workspaces);
      return summary(workspace, user.id);
    },

    async listMembers(workspaceId) {
      return [...(await asMember(workspaceId)).members];
    },

    async addMember(workspaceId, email, role) {
      const workspace = await asMember(workspaceId, "admin");
      const address = normalizedAddress(email);
      const existing = workspace.members.find((member) => member.email === address);
      if (existing !== undefined) {
        if (existing.role !== role) throw new WorkspacesError("conflict");
        return existing;
      }
      if (!signedIn(address)) throw new WorkspacesError("not_found");
      const member: Member = { userId: `fake-${address}`, email: address, role, createdAt: now() };
      workspace.members.push(member);
      store(workspaces);
      return member;
    },

    async setMemberRole(workspaceId, userId, role) {
      const workspace = await asMember(workspaceId, "admin");
      const index = workspace.members.findIndex((member) => member.userId === userId);
      if (index === -1) throw new WorkspacesError("not_found");
      const demoted = role !== "admin";
      if (demoted && isInstallationAdmin(workspace.members[index]!)) {
        throw new WorkspacesError("conflict");
      }
      if (demoted && adminsLeftWithout(workspace, userId) === 0) {
        throw new WorkspacesError("conflict");
      }
      const member = { ...workspace.members[index]!, role };
      workspace.members[index] = member;
      store(workspaces);
      return member;
    },

    async setSendApproval(workspaceId, required) {
      const workspace = await asMember(workspaceId, "admin");
      workspace.sendApprovalRequired = required;
      store(workspaces);
      return view(workspace);
    },

    async removeMember(workspaceId, userId) {
      const workspace = await asMember(workspaceId, "admin");
      const index = workspace.members.findIndex((member) => member.userId === userId);
      if (index === -1) throw new WorkspacesError("not_found");
      if (isInstallationAdmin(workspace.members[index]!)) throw new WorkspacesError("conflict");
      if (adminsLeftWithout(workspace, userId) === 0) throw new WorkspacesError("conflict");
      const [removed] = workspace.members.splice(index, 1);
      // As the API: a removal also revokes a pending invitation to the address (ADR 0070).
      for (const invitation of pendingInvitations(workspace)) {
        if (invitation.email === removed!.email) invitation.revokedAt = now();
      }
      store(workspaces);
    },

    async listInvitations(workspaceId) {
      const workspace = await asMember(workspaceId, "admin");
      return pendingInvitations(workspace)
        .sort((a, b) => a.issuedAt - b.issuedAt)
        .map(invitationView);
    },

    async inviteMember(workspaceId, email, role) {
      const workspace = await asMember(workspaceId, "admin");
      const user = await me();
      const address = normalizedAddress(email);
      if (workspace.members.some((member) => member.email === address)) {
        throw new WorkspacesError("conflict", "this address is already a member of the workspace");
      }
      const at = now();
      const invitations = (workspace.invitations ??= []);
      const issuedToday = invitations.flatMap((i) => i.issues).filter((t) => t > at - DAY_MS);
      if (issuedToday.length >= FAKE_INVITATIONS_PER_DAY) {
        throw new WorkspacesError(
          "rate_limited",
          `a workspace may issue at most ${FAKE_INVITATIONS_PER_DAY} invitations in 24 hours`,
        );
      }
      const issue = {
        role,
        invitedBy: user.id,
        issuedAt: at,
        expiresAt: at + INVITATION_LIFETIME_MS,
        token: `cl_inv_${randomHex(32)}`,
      };
      let invitation = pendingInvitations(workspace).find((i) => i.email === address);
      if (invitation === undefined) {
        invitation = {
          id: `inv_fake${nextId++}`,
          email: address,
          acceptedAt: null,
          revokedAt: null,
          issues: [],
          ...issue,
        };
        invitations.push(invitation);
      } else {
        // Issued again: the same invitation with a new link; the old one stops working.
        Object.assign(invitation, issue);
      }
      invitation.issues.push(at);
      store(workspaces);
      return delivery === "link"
        ? {
            invitation: invitationView(invitation),
            delivery,
            link: `${globalThis.location?.origin ?? ""}${ACCEPT_INVITATION_PATH}#token=${invitation.token}`,
          }
        : { invitation: invitationView(invitation), delivery };
    },

    async revokeInvitation(workspaceId, invitationId) {
      const workspace = await asMember(workspaceId, "admin");
      const invitation = pendingInvitations(workspace).find((i) => i.id === invitationId);
      if (invitation === undefined) throw new WorkspacesError("not_found");
      invitation.revokedAt = now();
      store(workspaces);
    },

    async acceptInvitation(token) {
      const user = await me();
      const workspace = workspaces.find((w) =>
        (w.invitations ?? []).some((i) => i.token === token),
      );
      const invitation = workspace?.invitations?.find((i) => i.token === token);
      if (workspace === undefined || invitation === undefined) {
        throw new WorkspacesError(
          "not_found",
          "this invitation link is not valid; it may have been replaced by a newer invitation",
        );
      }
      // As the API: the address first, so another person learns nothing about the invitation.
      if (invitation.email !== user.email.trim().toLowerCase()) {
        throw new WorkspacesError(
          "forbidden",
          "this invitation was sent to another address; sign in with the address it was sent to",
        );
      }
      const member = workspace.members.some((m) => m.userId === user.id);
      if (invitation.acceptedAt !== null) {
        if (member) return summary(workspace, user.id);
        throw new WorkspacesError("conflict", "this invitation has already been used");
      }
      if (invitation.revokedAt !== null) {
        throw new WorkspacesError("conflict", `this invitation was revoked; ${ASK_AGAIN}`);
      }
      if (invitation.expiresAt <= now()) {
        throw new WorkspacesError("conflict", `this invitation expired; ${ASK_AGAIN}`);
      }
      const inviter = workspace.members.find((m) => m.userId === invitation.invitedBy);
      if (inviter?.role !== "admin") {
        throw new WorkspacesError(
          "conflict",
          `the admin who sent this invitation is no longer an admin of the workspace; ${ASK_AGAIN}`,
        );
      }
      invitation.acceptedAt = now();
      if (!member) {
        workspace.members.push({
          userId: user.id,
          email: user.email,
          role: invitation.role,
          createdAt: now(),
        });
      }
      store(workspaces);
      return summary(workspace, user.id);
    },

    async listProjects(workspaceId) {
      const { project } = await asMember(workspaceId);
      return project === undefined ? [] : [projectView(project)];
    },

    async createProject(workspaceId, idempotencyKey) {
      const workspace = await asMember(workspaceId, "admin");
      if (workspace.project !== undefined) {
        if (workspace.project.idempotencyKey === idempotencyKey) {
          return projectView(workspace.project);
        }
        throw new WorkspacesError("conflict");
      }
      workspace.project = { id: `prj_fake${nextId++}`, createdAt: now(), idempotencyKey };
      store(workspaces);
      return projectView(workspace.project);
    },

    async listApiKeys(projectId) {
      const { keys } = await asProjectMember(projectId, "admin");
      return keys.map((key) => keyView(key));
    },

    async createApiKey(projectId, { name, idempotencyKey }) {
      const { keys } = await asProjectMember(projectId, "admin");
      // Like core's apiKeyName (core/src/actions/registry.ts): 1 to 100 characters once
      // trimmed, with no control, format or line or paragraph separator character. Core
      // refuses its credential prefixes (core/src/auth/credential-prefixes.ts); the fake
      // refuses anything of their form cl_…_, a few more names than core does.
      const trimmed = name?.trim();
      if (
        trimmed !== undefined &&
        (trimmed === "" ||
          trimmed.length > 100 ||
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(trimmed) ||
          /cl_[a-z]+_/i.test(trimmed))
      ) {
        throw new WorkspacesError("validation_error");
      }
      const user = await me();
      const replayed = keys.find((key) => key.idempotencyKey === idempotencyKey);
      if (replayed !== undefined) {
        throw new WorkspacesError(
          "conflict",
          `this idempotency key already created the API key ${replayed.id}, whose plaintext was shown only then`,
        );
      }
      const secret = `cl_sk_${randomHex(24)}`;
      const key = {
        id: `key_fake${nextId++}`,
        name: trimmed ?? null,
        prefix: "cl_sk_",
        last4: secret.slice(-4),
        createdAt: now(),
        createdBy: user.id,
        revokedAt: null,
        lastUsedAt: null,
        idempotencyKey,
      };
      keys.push(key);
      store(workspaces);
      return { key: keyView(key), secret };
    },

    async revokeApiKey(projectId, keyId) {
      const { keys } = await asProjectMember(projectId, "admin");
      const key = keys.find((candidate) => candidate.id === keyId);
      if (key === undefined) throw new WorkspacesError("not_found");
      key.revokedAt ??= now();
      store(workspaces);
      return keyView(key);
    },

    async listGrants() {
      const user = await me();
      const at = now();
      return workspaces
        .filter((workspace) => workspace.members.some((member) => member.userId === user.id))
        .flatMap((workspace) =>
          (workspace.grants ?? [])
            .filter((g) => g.userId === user.id && g.revokedAt === null && g.expiresAt > at)
            .map((g) => grantView(g, workspace)),
        )
        .sort((a, b) => b.createdAt - a.createdAt);
    },

    async revokeGrant(grantId) {
      const user = await me();
      const grant = workspaces
        .flatMap((workspace) => workspace.grants ?? [])
        .find((candidate) => candidate.id === grantId && candidate.userId === user.id);
      // As the API: another user's grant answers as an unknown one.
      if (grant === undefined) throw new WorkspacesError("not_found");
      grant.revokedAt ??= now();
      store(workspaces);
    },
  };
}

const ASK_AGAIN = "ask an admin of the workspace to invite you again";

/** An address in the form the API keeps it: trimmed and lower case; refused unless it is one. */
function normalizedAddress(email: string): string {
  const address = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) throw new WorkspacesError("validation_error");
  return address;
}

/** The workspace's invitations that are neither accepted nor revoked, expired ones included. */
function pendingInvitations(workspace: StoredWorkspace): FakeInvitation[] {
  return (workspace.invitations ?? []).filter((i) => i.acceptedAt === null && i.revokedAt === null);
}

/** An invitation as the API answers it: never its token. */
function invitationView(invitation: FakeInvitation): Invitation {
  const { id, email, role, invitedBy, issuedAt, expiresAt } = invitation;
  return { id, email, role, invitedBy, issuedAt, expiresAt };
}

/** A project as the API answers it, without what the fake keeps for itself. */
function projectView({ id, createdAt }: Project): Project {
  return { id, createdAt };
}

/**
 * A key as the API answers it, without what the fake keeps for itself. A key stored by an
 * older build of the fake has no name or last use.
 */
function keyView(key: ApiKey): ApiKey {
  const { id, prefix, last4, createdAt, createdBy, revokedAt } = key;
  return {
    id,
    name: key.name ?? null,
    prefix,
    last4,
    createdAt,
    createdBy,
    revokedAt,
    lastUsedAt: key.lastUsedAt ?? null,
  };
}

/** A grant as the API answers it, naming its workspace and project. */
function grantView(grant: FakeGrant, workspace: StoredWorkspace): Grant {
  // A grant is consented on a project (ADR 0051), so stored state without one is broken.
  if (!workspace.project) throw new Error(`fake grant ${grant.id}: workspace has no project`);
  return {
    id: grant.id,
    clientId: grant.clientId,
    clientName: grant.clientName,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    projectId: workspace.project.id,
    scopes: [...grant.scopes],
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAt,
    lastUsedAt: grant.lastUsedAt,
  };
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function load(): StoredWorkspace[] {
  try {
    const stored = sessionStorage.getItem(FAKE_WORKSPACES_STORAGE_KEY);
    return stored === null ? [] : (JSON.parse(stored) as StoredWorkspace[]);
  } catch {
    return [];
  }
}

function store(workspaces: StoredWorkspace[]): void {
  try {
    sessionStorage.setItem(FAKE_WORKSPACES_STORAGE_KEY, JSON.stringify(workspaces));
  } catch {
    // The workspaces then last until the page is reloaded.
  }
}
