// SPDX-License-Identifier: AGPL-3.0-only
// Test-only entry point (`@customer-lite/core/testing`). Production code must not
// import it; dependency-cruiser allows it only from tests and testing/contracts.
import { z } from "zod";
import { defineApiAction, type ApiAction, type HttpMethod } from "./actions/define";
import type { ActorScope, ApiScope, OrganizationScope, ProjectScope, WorkspaceScope } from "./auth";
import {
  mintActorScope,
  mintOrganizationScope,
  mintProjectScope,
  mintWorkspaceScope,
} from "./auth/mint";
import type { WorkflowStep } from "./engine/definition";
import type { Clock, ProvisioningStore } from "./ports";
import type { WorkspaceRole } from "./records";

/** Core's rule for making the latest version live, for probes that skip the approval. */
export { makeLatestLive } from "./workflows/live-version";
export { encodeCursor } from "./actions/paging";
export { NO_MESSAGE_FACTS } from "./messages/facts";
/** An in-memory control plane of budget sources, held to the same contract suite as D1's. */
export { createMemoryBudgetSourceStore } from "./budget/memory-store";
/** An in-memory DNS resolver whose answers the test sets (ADR 0039). */
export {
  createMemoryDnsResolver,
  type MemoryDnsResolver,
} from "./sending-domains/memory-dns-resolver";

/** A ProvisioningStore for actions under test that never reach one: every call throws. */
export const unusedProvisioningStore: ProvisioningStore = new Proxy({} as ProvisioningStore, {
  get: (_, name) => () => {
    throw new Error(`ProvisioningStore.${String(name)} was not expected in this test`);
  },
});

export function scopeForTest(workspaceId: string, projectId: string): ProjectScope {
  return mintProjectScope({ workspaceId, projectId });
}

/** A workspace scope, as `core/auth` mints it for `userId`'s session. */
export function workspaceScopeForTest(workspaceId: string, userId = "usr_test"): WorkspaceScope {
  return mintWorkspaceScope(workspaceId, userId);
}

export function actorScopeForTest(userId: string): ActorScope {
  return mintActorScope(userId);
}

/** An organization scope, as `core/auth` mints it for an admin of the organization. */
export function organizationScopeForTest(
  organizationId: string,
  userId: string,
): OrganizationScope {
  return mintOrganizationScope(organizationId, userId);
}

/**
 * A `project` action for testing the dispatch path and the surfaces without
 * the registry's production actions. It takes `{ n: number }` and returns
 * `{ ok: boolean }`; `result` computes the handler's return value, `calls`
 * records each input the handler ran with, and `scopes` the project scope of
 * each run. It accepts a project key, or with `principal: "any"` a session too.
 */
export function probeApiAction(
  options: {
    principal?: "project_key" | "any";
    scope?: ApiScope;
    role?: WorkspaceRole;
    result?: (input: { n: number }) => unknown;
  } = {},
): { action: ApiAction; calls: unknown[]; scopes: ProjectScope[]; callers: unknown[] } {
  const calls: unknown[] = [];
  const scopes: ProjectScope[] = [];
  const callers: unknown[] = [];
  const result = options.result ?? (() => ({ ok: true }));
  const action = defineApiAction({
    kind: "api",
    name: "probes.run",
    description: "A probe action.",
    method: "POST",
    path: "/api/probes",
    principal: options.principal ?? "project_key",
    target: "project",
    role: options.role ?? "member",
    scope: options.scope ?? "write",
    annotations: { readOnly: false, idempotent: true, destructive: false },
    errors: ["validation_error", "unauthorized", "forbidden"],
    input: z.object({ n: z.number() }),
    output: z.object({ ok: z.boolean() }),
    handler: async (ctx, input) => {
      calls.push(input);
      scopes.push(ctx.scope);
      callers.push(ctx.caller);
      return (await result(input)) as { ok: boolean };
    },
  });
  return { action, calls, scopes, callers };
}

/**
 * A session-only (`principal: "user"`) action for testing the dispatch path and
 * the surfaces: a `workspace` action needing `role`, or an `actor` action.
 * `scopes` records the scope each run received.
 */
export function probeSessionAction(
  options: { target: "workspace"; role: WorkspaceRole } | { target: "actor" | "organization" },
  method: HttpMethod = "POST",
): { action: ApiAction; scopes: unknown[] } {
  const scopes: unknown[] = [];
  const action = defineApiAction<
    z.ZodObject,
    z.ZodObject<{ ok: z.ZodBoolean }>,
    "workspace" | "actor" | "organization",
    "user"
  >({
    kind: "api",
    name: "probes.session",
    description: "A session-only probe action.",
    method,
    path: "/api/session-probes",
    principal: "user",
    target: options.target,
    role: options.target === "workspace" ? options.role : null,
    scope: null,
    annotations: { readOnly: false, idempotent: true, destructive: false },
    errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    handler: async (ctx) => {
      scopes.push(ctx.scope);
      return { ok: true };
    },
  });
  return { action, scopes };
}

/** A clock that moves only when the test moves it. */
export class ManualClock implements Clock {
  constructor(private current: number) {}
  now(): number {
    return this.current;
  }
  set(at: number): void {
    this.current = at;
  }
  advance(ms: number): void {
    this.current += ms;
  }
}

/**
 * One valid step of every step type, with every top-level optional field set
 * (the type requires them; nested ones are not checked), so the tests see every
 * field. Adding a step type to `workflowStepSchema` fails to compile until it has an example,
 * and the tests then check that the API reads it back unchanged.
 */
export const workflowStepExamples: {
  [Type in WorkflowStep["type"]]: Required<Extract<WorkflowStep, { type: Type }>>;
} = {
  delay: { id: "wait", type: "delay", seconds: 3_600 },
  condition: { id: "check", type: "condition", attribute: "plan", operator: "equals", value: 1 },
  send_email: {
    id: "mail",
    type: "send_email",
    from: "team@example.test",
    subject: "Hi",
    body: "Hello",
    html: "<p>Hello</p>",
    tracking: { opens: false, clicks: false },
  },
  exit: { id: "done", type: "exit" },
  if_else: {
    id: "choose",
    type: "if_else",
    match: "all",
    conditions: [{ source: "attribute", attribute: "plan", operator: "exists" }],
  },
};

/** Includes every step type and both kinds of persisted transition. */
export const workflowGraphExample = {
  trigger: { type: "event", event: "signup" },
  steps: Object.values(workflowStepExamples).toSorted((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  ),
  graph: {
    version: 1,
    entryStepId: "choose",
    transitions: {
      choose: { yes: "check", no: "done" },
      check: { next: "wait" },
      wait: { next: "mail" },
      mail: { next: null },
    },
  },
} as const;

/**
 * Runs an action that can start sends through both calls of ADR 0050, as a
 * client that shows the preview and is told to go ahead would: `call` without a
 * confirmation, then, if that answers `confirmation_required`, with its token.
 * Gives the action's own result.
 */
export async function confirmSends<T>(
  call: (confirmation: { confirmation?: string }) => Promise<unknown>,
): Promise<T> {
  let output = (await call({})) as { status: string; result?: T; confirmation?: { token: string } };
  if (output.status === "confirmation_required") {
    output = (await call({ confirmation: output.confirmation!.token })) as typeof output;
  }
  if (output.status !== "done") throw new Error(`the action answered ${output.status}`);
  return output.result as T;
}

/** An approval link's path and the secret its fragment holds (ADR 0033). */
function parseApprovalLink(approvalLink: string): { path: string; secret: string } {
  const match = /^https?:\/\/[^/]+(\/approvals\/[^/#]+\/[^/#]+)#(.+)$/.exec(approvalLink);
  if (match === null) throw new Error("not an approval link");
  return { path: match[1]!, secret: match[2]! };
}

/**
 * The request an approval page posts for a link of `response` delivery: the
 * secret moves from the URL fragment into the body of
 * `POST /approvals/:projectId/:linkId/decision` (ADR 0033).
 */
export function approvalDecision(
  approvalLink: string,
  decision: "approve" | "decline" = "approve",
): { path: string; body: { secret: string; decision: "approve" | "decline" } } {
  const { path, secret } = parseApprovalLink(approvalLink);
  return { path: `${path}/decision`, body: { secret, decision } };
}

/**
 * The request an approval page posts on load for a link of `response` delivery:
 * the secret moves from the URL fragment into the body of
 * `POST /approvals/:projectId/:linkId/view` (ADR 0033).
 */
export function approvalView(approvalLink: string): { path: string; body: { secret: string } } {
  const { path, secret } = parseApprovalLink(approvalLink);
  return { path: `${path}/view`, body: { secret } };
}

/**
 * Lets the latest version of a sending workflow go live as a person would
 * (ADR 0033): runs `workflows.activate` through `activate`, takes the link that
 * `response` delivery returns, and posts the approval decision through `post`.
 * Throws unless the decision succeeds.
 */
export async function approveLatestVersion(client: {
  activate(): Promise<{ approvalLink?: string | undefined }>;
  post(path: string, body: unknown): Promise<{ status: number }>;
}): Promise<void> {
  const { approvalLink } = await client.activate();
  if (approvalLink === undefined) {
    throw new Error("workflows.activate returned no approvalLink: is the latest version sending?");
  }
  const { path, body } = approvalDecision(approvalLink);
  const { status } = await client.post(path, body);
  if (status !== 200) throw new Error(`the approval decision answered ${status}`);
}
