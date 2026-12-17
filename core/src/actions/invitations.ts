// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { CREDENTIAL_PREFIXES, WORKSPACE_HEADER } from "../auth";
import { normalizeEmail } from "../email";
import {
  hashInvitationToken,
  INVITATION_LIFETIME_MS,
  INVITATION_LIMIT_WINDOW_MS,
  INVITATIONS_PER_USER,
  INVITATIONS_PER_WORKSPACE,
  INVITATIONS_PER_ADDRESS,
  mintInvitationToken,
} from "../invitations/policy";
import { logError } from "../log";
import { WORKSPACE_ROLES } from "../records";
import { changeStamp, noLongerAdmin } from "./admin-writes";
import { ActionError, defineApiAction } from "./define";
import { requireListedWhileRestricted } from "./sign-in-list";
import {
  invitationViewSchema,
  memberWorkspaceViewSchema,
  toInvitationView,
  toMemberWorkspaceView,
} from "./views";

// The `invitations.*` actions (ADR 0070): an admin invites an address to the workspace the
// session selects, and the person who signs in with that address accepts. All are session-only,
// as managing memberships is (ADR 0041): no API key or MCP grant can invite anyone, so no
// assistant can make the system mail an address or add a person to a workspace.

const RATE_LIMITED = {
  workspace: `a workspace may issue at most ${INVITATIONS_PER_WORKSPACE} invitations in 24 hours`,
  user: `one person may issue at most ${INVITATIONS_PER_USER} invitations in 24 hours, across their workspaces`,
  address: `a workspace may invite one address at most ${INVITATIONS_PER_ADDRESS} times in 24 hours`,
} as const;

const ASK_AGAIN = "ask an admin of the workspace to invite you again";

export const invitationsCreate = defineApiAction({
  kind: "api",
  name: "invitations.create",
  description:
    `Invite an address to the workspace the ${WORKSPACE_HEADER} header selects, with a role. ` +
    "The invitee gets a mail with a link that works once, for 7 days, and only for a person who signs in with that address. " +
    "Inviting an address that has a pending invitation issues it again, with this role and a new link; the old link stops working. " +
    "An address that is already a member answers conflict. " +
    `A workspace, and one person across workspaces, may each issue at most ${INVITATIONS_PER_WORKSPACE} invitations in 24 hours, ` +
    `and a workspace may invite one address at most ${INVITATIONS_PER_ADDRESS} times in 24 hours (rate_limited). ` +
    "If the mail does not reach the mail service, it answers invitation_delivery_failed and the invitation stays listed, to invite again. " +
    "On a self-hosted installation without system mail, nothing is mailed: delivery is link and the answer holds the link, for the admin to pass on. " +
    "While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden. " +
    "Only a signed-in admin can invite: an API key or an MCP connection answers forbidden.",
  method: "POST",
  path: "/api/workspace/invitations",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "rate_limited",
    "invitation_delivery_failed",
  ],
  input: z.strictObject({
    email: z.email().max(320).describe("The address to invite."),
    role: z.enum(WORKSPACE_ROLES).describe("The role the invitee gets on accepting."),
  }),
  output: z.object({
    invitation: invitationViewSchema,
    delivery: z
      .enum(["email", "link"])
      .describe(
        "email: the invitee was mailed the link. link: nothing was mailed (no system mail on this installation); pass the link on.",
      ),
    link: z
      .string()
      .nullable()
      .describe(
        "With delivery link only, the invitation's link, which works once and only for the invited address; null when mailed.",
      ),
  }),
  handler: async ({ scope, deps }, input) => {
    await requireListedWhileRestricted(deps, scope.userId, "invite people");
    const now = deps.clock.now();
    const token = mintInvitationToken(deps.ids);
    const result = await deps.invitations.store.issue(
      scope,
      {
        id: deps.ids.next("inv"),
        email: normalizeEmail(input.email),
        role: input.role,
        tokenHash: hashInvitationToken(token),
        issuedAt: now,
        expiresAt: now + INVITATION_LIFETIME_MS,
      },
      {
        since: now - INVITATION_LIMIT_WINDOW_MS,
        perWorkspace: INVITATIONS_PER_WORKSPACE,
        perUser: INVITATIONS_PER_USER,
        perAddress: INVITATIONS_PER_ADDRESS,
      },
      changeStamp(deps, now),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    if (result.status === "already_member") {
      throw new ActionError("conflict", "this address is already a member of the workspace");
    }
    if (result.status === "rate_limited") {
      throw new ActionError("rate_limited", RATE_LIMITED[result.limit]);
    }
    const [inviter, workspace] = await Promise.all([
      deps.controlStore.findUser(scope.userId),
      deps.workspaces.store.get(scope),
    ]);
    // The write just checked that the caller is an admin of this workspace.
    if (inviter === null || workspace === null) {
      throw new Error("the inviting admin or their workspace was not found after the write");
    }
    const delivered = await deps.invitations.delivery.deliver({
      to: result.invitation.email,
      token,
      role: result.invitation.role,
      workspaceName: workspace.name,
      inviterEmail: inviter.email,
      expiresAt: result.invitation.expiresAt,
    });
    if (delivered.method === "email" && !delivered.mailed) {
      // The outcome and the adapter's code only: never the address or the link (ADR 0032).
      logError(`invitation mail ${delivered.outcome} (${delivered.providerReason})`);
      throw new ActionError(
        "invitation_delivery_failed",
        delivered.outcome === "unknown"
          ? "the invitation mail may not have been sent; the invitation is listed, so invite the address again if it does not arrive"
          : "the invitation mail could not be sent; the invitation is listed, so invite the address again",
      );
    }
    return {
      invitation: toInvitationView(result.invitation),
      delivery: delivered.method,
      link: delivered.method === "link" ? delivered.link : null,
    };
  },
});

export const invitationsList = defineApiAction({
  kind: "api",
  name: "invitations.list",
  description:
    `List the pending invitations of the workspace the ${WORKSPACE_HEADER} header selects, oldest issued first: ` +
    "those neither accepted nor revoked, expired ones included (invite the address again to send a new link). Admins only.",
  method: "GET",
  path: "/api/workspace/invitations",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({}),
  output: z.object({ invitations: z.array(invitationViewSchema) }),
  handler: async ({ scope, deps }) => ({
    invitations: (await deps.invitations.store.list(scope)).map(toInvitationView),
  }),
});

export const invitationsRevoke = defineApiAction({
  kind: "api",
  name: "invitations.revoke",
  description:
    `Revoke a pending invitation of the workspace the ${WORKSPACE_HEADER} header selects: its link stops working at once. ` +
    "An invitation that is not pending (accepted, revoked, or unknown) answers not_found, so a retry after success does too.",
  method: "POST",
  path: "/api/workspace/invitations/:invitationId/revoke",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({ invitationId: z.string().min(1).max(256) }),
  output: z.object({ invitationId: z.string(), revoked: z.literal(true) }),
  handler: async ({ scope, deps }, input) => {
    const now = deps.clock.now();
    const result = await deps.invitations.store.revoke(
      scope,
      input.invitationId,
      now,
      changeStamp(deps, now),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    if (result.status === "not_found") {
      throw new ActionError("not_found", "no pending invitation has this ID");
    }
    return { invitationId: input.invitationId, revoked: true as const };
  },
});

export const invitationsAccept = defineApiAction({
  kind: "api",
  name: "invitations.accept",
  description:
    "Accept an invitation to a workspace with the token from its link, as the signed-in user, whose address must be the invited one. " +
    "It makes the caller a member with the invited role (a member keeps their role) and answers the workspace. " +
    "Accepting again while a member answers the workspace again. An unknown or replaced link answers not_found, " +
    "and so does the link of a member since removed; another address forbidden, before anything else is checked; " +
    "a used, revoked, or expired invitation, or one whose inviter is no longer an admin " +
    "(or, while sign-in is limited to a list of addresses, is off it), conflict. Only a signed-in user can accept.",
  method: "POST",
  path: "/api/invitations/accept",
  principal: "user",
  target: "actor",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found", "conflict"],
  input: z.strictObject({
    token: z
      .string()
      .min(1)
      .max(256)
      .describe(`The token from the invitation's link (${CREDENTIAL_PREFIXES.invitationToken}…).`),
  }),
  output: memberWorkspaceViewSchema,
  handler: async ({ scope, deps }, input) => {
    const now = deps.clock.now();
    const result = await deps.invitations.store.accept(
      scope,
      hashInvitationToken(input.token),
      now,
      changeStamp(deps, now),
      deps.workspaces.signInList === null ? null : [...deps.workspaces.signInList],
    );
    switch (result.status) {
      case "accepted":
        return toMemberWorkspaceView(result.workspace);
      case "not_found":
        throw new ActionError(
          "not_found",
          "this invitation link is not valid; it may have been replaced by a newer invitation",
        );
      case "wrong_address":
        throw new ActionError(
          "forbidden",
          "this invitation was sent to another address; sign in with the address it was sent to",
        );
      case "used":
        throw new ActionError("conflict", "this invitation has already been used");
      case "revoked":
        throw new ActionError("conflict", `this invitation was revoked; ${ASK_AGAIN}`);
      case "expired":
        throw new ActionError("conflict", `this invitation expired; ${ASK_AGAIN}`);
      case "inviter_not_admin":
        throw new ActionError(
          "conflict",
          `the admin who sent this invitation can no longer invite to the workspace; ${ASK_AGAIN}`,
        );
    }
  },
});

export const invitationActions = [
  invitationsCreate,
  invitationsList,
  invitationsRevoke,
  invitationsAccept,
] as const;
