// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { API_SCOPES, isGrantListed, revokeGrant } from "../auth";
import { logError } from "../log";
import type { MemberGrantRecord } from "../ports";
import { ActionError, defineApiAction } from "./define";

// The `grants.*` actions (ADR 0051): a signed-in user's own OAuth grants, the
// AI assistants they connected to MCP. They are `user`-only `actor` actions:
// over MCP they answer forbidden to keys and grants, so an assistant can
// neither see the user's other connections nor end one.

const timestamp = z.number().int().describe("Milliseconds since the Unix epoch.");

/** The longest client name a list shows; a client's metadata may give a far longer one. */
export const MAX_CLIENT_NAME_LENGTH = 100;

/**
 * A client's self-asserted name as the list shows it: one line, without control,
 * bidirectional formatting, or zero-width characters (which could disguise the
 * client's host beside it), whitespace collapsed, at most `MAX_CLIENT_NAME_LENGTH`
 * characters; null when nothing is left.
 */
export function displayedClientName(name: string | undefined): string | null {
  if (name === undefined) return null;
  const cleaned = name
    // Cc and Cf cover C0 and C1, bidirectional formatting, zero-width, and tag characters.
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned === "" ? null : [...cleaned].slice(0, MAX_CLIENT_NAME_LENGTH).join("");
}

export const grantViewSchema = z.object({
  id: z.string().describe("The grant's ID (grt_…), which grants.revoke takes; not a token."),
  clientId: z
    .string()
    .describe(
      "The client's ID: for a CIMD client, the URL of its metadata document, whose host is who the client is.",
    ),
  clientName: z
    .string()
    .nullable()
    .describe(
      "The name the client's metadata gives itself, which the client asserts and may change: " +
        "show it beside clientId's host, never instead of it. Null if it gives none.",
    ),
  workspaceId: z.string(),
  workspaceName: z.string(),
  projectId: z.string().describe("The one project the grant acts on."),
  scopes: z.array(z.enum(API_SCOPES)).describe("The API scopes the user gave it at consent."),
  createdAt: timestamp.describe("When the user consented."),
  expiresAt: timestamp.describe("When it ends unless revoked first."),
  lastUsedAt: timestamp
    .nullable()
    .describe(
      "When the client last presented one of its live tokens to MCP, to five minutes; null if never.",
    ),
});

function toGrantView(
  grant: MemberGrantRecord,
  clientName: string | undefined,
): z.input<typeof grantViewSchema> {
  return {
    id: grant.id,
    clientId: grant.clientId,
    clientName: displayedClientName(clientName),
    workspaceId: grant.workspaceId,
    workspaceName: grant.workspaceName,
    projectId: grant.projectId,
    scopes: [...grant.apiScopes],
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAt,
    lastUsedAt: grant.lastUsedAt,
  };
}

export const grantsList = defineApiAction({
  kind: "api",
  name: "grants.list",
  description:
    "List the caller's own connected AI assistants (OAuth grants on MCP), newest first: only " +
    "those that can still be used, on projects of workspaces the caller is still a member of. " +
    "Each shows its client, workspace, scopes, and when it was created, expires, and was last used; never a token. " +
    "Use it to find the ID grants.revoke takes. An AI assistant that gets forbidden over MCP should " +
    "ask the user to see and revoke connected assistants in the dashboard, signed in. " +
    'Example: GET /api/grants answers {"grants":[{"id":"grt_…","clientName":"Claude Code","scopes":["read","write"],"lastUsedAt":1767225600000,…}]}.',
  method: "GET",
  path: "/api/grants",
  principal: "user",
  target: "actor",
  role: null,
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z.strictObject({}),
  output: z.object({ grants: z.array(grantViewSchema) }),
  handler: async ({ scope, deps }) => {
    const now = deps.clock.now();
    const standing = await deps.controlStore.listMemberGrants(scope, now);
    const ids = standing.map((grant) => grant.id);
    const withTokens =
      ids.length === 0
        ? new Set<string>()
        : await deps.authorizationServer.grantsWithLiveTokens(ids, now);
    const listed = standing.filter((grant) => isGrantListed(grant, withTokens.has(grant.id), now));
    const clientIds = [...new Set(listed.map((grant) => grant.clientId))];
    const names =
      clientIds.length === 0
        ? new Map<string, string>()
        : await deps.authorizationServer.clientNames(clientIds);
    return { grants: listed.map((grant) => toGrantView(grant, names.get(grant.clientId))) };
  },
});

export const grantsRevoke = defineApiAction({
  kind: "api",
  name: "grants.revoke",
  description:
    "Revoke one of the caller's own connected AI assistants (an OAuth grant on MCP): from the next " +
    "request on, its access and refresh tokens are refused, and the assistant must be connected again. " +
    "Revoking a grant that has ended already succeeds, so a retry does too. An ID that names no grant " +
    "of the caller answers not_found: list the caller's grants with grants.list for a current ID. " +
    "Over MCP it answers forbidden, so an assistant cannot disconnect itself or another. " +
    'Example: POST /api/grants/grt_…/revoke answers {"id":"grt_…","revoked":true}.',
  method: "POST",
  path: "/api/grants/:id/revoke",
  principal: "user",
  target: "actor",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({
    id: z
      .string()
      .max(64)
      .regex(/^grt_[A-Za-z0-9_-]+$/, {
        message: "must be a grant ID (grt_…), as grants.list gives",
      })
      .describe("The grant's ID (grt_…), from grants.list."),
  }),
  output: z.object({
    id: z.string().describe("The revoked grant's ID."),
    revoked: z
      .literal(true)
      .describe("Always true: the grant's tokens are refused from the next request on."),
  }),
  handler: async ({ scope, deps }, input) => {
    const grant = await deps.controlStore.findGrant(input.id);
    // Another user's grant answers as an unknown one, so an ID tells nothing about who holds it.
    if (grant === null || grant.userId !== scope.userId) {
      throw new ActionError(
        "not_found",
        "grant not found; grants.list shows the IDs of the caller's own grants",
      );
    }
    const revoked = await revokeGrant(
      deps.controlStore,
      deps.authorizationServer,
      grant.id,
      deps.clock.now(),
    );
    // Once the grant is ended, every use of its tokens is refused; rows left behind are deleted
    // by the daily cron, so the revocation stands and a failed deletion is only logged.
    if (!revoked.tokensDeleted) logError("deleting a revoked grant's tokens failed", revoked.error);
    return { id: grant.id, revoked: true as const };
  },
});

export const grantActions = [grantsList, grantsRevoke] as const;
