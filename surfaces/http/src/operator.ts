// SPDX-License-Identifier: AGPL-3.0-only
import {
  ActionError,
  authenticateOperator,
  closeWorkspace,
  deleteSendingDomain,
  emailAllowanceOf,
  errorStatus,
  grantOperatorCredits,
  internalErrorBody,
  isOperatorToken,
  logError,
  MAX_BUDGET_UNITS,
  purgeWorkspace,
  putSendingDomain,
  reopenWorkspace,
  replicateSenderSetup,
  organizationOfWorkspace,
  resyncAllBudgetSources,
  resyncBudgetSources,
  resyncSenderReplicas,
  setEmailAllowance,
  OPERATOR_SENDING_DOMAIN_STATUSES,
  setProviderTenant,
  StoreBusyError,
  toErrorBody,
  type BudgetPush,
  type BudgetSourceDeps,
  type IdGenerator,
  type OperatorProvisioningDeps,
  type ReplicationResult,
  type SenderReplicationDeps,
  type WorkspaceClosureDeps,
  type WorkspacePurgeDeps,
} from "@customer-lite/core";
import { storeBusyResponse } from "./store-busy";
import { Hono, type Context } from "hono";
import { z } from "zod";

// The operator endpoints (ADR 0035): the control-plane writes an operator makes
// before the domain management API exists, each followed by replication to the
// workspace's project stores, and the resync of every store; closing,
// reopening, and purging a workspace (ADR 0064); and, where the installation has a send
// budget, each organization's allowance and credit grants by hand until billing sets them
// (ADR 0063, ADR 0068), the resync of each organization's budget (ADR 0068), and the
// retirement of an earlier build's per-workspace budget objects. They are not actions: no API key, MCP tool, OpenAPI
// path, or dashboard reaches them.

export const OPERATOR_PATH_PREFIX = "/operator/";

const domainInput = z.object({ status: z.enum(OPERATOR_SENDING_DOMAIN_STATUSES) });
const providerTenantInput = z.object({
  providerTenant: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .nullable(),
  /** Core checks it against the installation's allowlist (ADR 0037). */
  providerRegion: z.string().optional(),
});
const resyncInput = z.object({ workspaceId: z.string().min(1).optional() });
const budgetResyncInput = z
  .object({
    organizationId: z.string().min(1).optional(),
    workspaceId: z.string().min(1).optional(),
  })
  .refine((input) => input.organizationId === undefined || input.workspaceId === undefined, {
    message: "name an organization or a workspace, not both",
  });
/** The most workspaces one retirement request goes through: each is one call to an object. */
export const MAX_RETIRED_PER_REQUEST = 50;
const retireInput = z.object({
  /** The last workspace ID of the previous page; the page starts after it. */
  after: z.string().min(1).optional(),
});
const budgetUnits = z.number().int().min(0).max(MAX_BUDGET_UNITS);
const allowanceInput = z.object({ allowance: budgetUnits.nullable() });
const creditsInput = z.object({
  /** The operator's own key: the same key grants once, so a repeated request adds nothing. */
  idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  amount: budgetUnits.min(1),
});

export type OperatorDeps = SenderReplicationDeps &
  Omit<WorkspaceClosureDeps, keyof SenderReplicationDeps> &
  Pick<WorkspacePurgeDeps, "purgeStore" | "projectStores" | "operatorAlerts"> & {
    /** Mints the IDs of a sending domain's row and of its provisioning jobs. */
    ids: IdGenerator;
    /** The send budget's sources; null where the installation has no budget (ADR 0013). */
    budgetSources: BudgetSourceDeps | null;
    /**
     * Deletes the budget objects an earlier build kept per workspace, for the workspaces given
     * (ADR 0068's rollout); wired wherever the budget is bound, and absent where it is not. A
     * one-time migration, removed once no environment holds such objects.
     */
    retireWorkspaceBudgetObjects?: RetireWorkspaceBudgetObjects | null;
    /** The removal of a runtime domain row, and the wake of its Region's runner (ADR 0039). */
    provisioning: OperatorProvisioningDeps;
  };

/** Deletes each workspace's object of the per-workspace budget build; reports each one. */
export type RetireWorkspaceBudgetObjects = (
  workspaceIds: readonly string[],
) => Promise<{ retired: string[]; failed: string[] }>;

function errorResponse(c: Context, error: ActionError) {
  return c.json(toErrorBody(error), errorStatus[error.code]);
}

async function parseBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  const text = await c.req.text();
  let body: unknown;
  try {
    body = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    throw new ActionError("validation_error", "the request body is not valid JSON");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ActionError(
      "validation_error",
      "invalid input",
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return parsed.data;
}

/** 200 when every project store took the replica; 503 when one did not, so the operator resyncs. */
function replicated(c: Context, results: ReplicationResult[], body: object, failedWorkspaces = 0) {
  const failed = failedWorkspaces > 0 || results.some((r) => r.failedProjectIds.length > 0);
  return c.json(body, failed ? 503 : 200);
}

/**
 * The operator endpoints under `/operator/`, authenticated by `operatorToken`
 * as a Bearer token. A token that is not a `cl_op_` token fails every request,
 * so a misconfigured deployment never runs them unauthenticated.
 */
export function createOperatorApp(deps: OperatorDeps, operatorToken: string): Hono {
  const app = new Hono();
  app.use(async (c, next) => {
    if (!isOperatorToken(operatorToken)) {
      logError("operator request refused: OPERATOR_TOKEN is not a cl_op_ token");
      return c.json(internalErrorBody, 500);
    }
    if (!authenticateOperator(operatorToken, c.req.header("authorization"))) {
      return errorResponse(c, new ActionError("unauthorized", "missing or invalid operator token"));
    }
    await next();
  });

  app.put("/operator/workspaces/:workspaceId/sending-domains/:domain", async (c) => {
    const { status } = await parseBody(c, domainInput);
    const result = await putSendingDomain(deps, { ...c.req.param(), status });
    return replicated(c, [result], result);
  });

  // An operator row is deleted and replicated as before; a runtime row's removal is started and
  // answered 202, since the runner deletes its identity before the row goes (ADR 0039).
  app.delete("/operator/workspaces/:workspaceId/sending-domains/:domain", async (c) => {
    const result = await deleteSendingDomain(deps, c.req.param());
    if ("removal" in result) return c.json(result, result.removal === "removing" ? 202 : 200);
    return replicated(c, [result], result);
  });

  app.put("/operator/workspaces/:workspaceId/provider-tenant", async (c) => {
    const input = await parseBody(c, providerTenantInput);
    const result = await setProviderTenant(deps, {
      workspaceId: c.req.param("workspaceId"),
      ...input,
    });
    return replicated(c, [result], result);
  });

  app.post("/operator/sender-replicas/resync", async (c) => {
    const { workspaceId } = await parseBody(c, resyncInput);
    if (workspaceId !== undefined) {
      const results = [await replicateSenderSetup(deps, workspaceId)];
      return replicated(c, results, { results, failedWorkspaceIds: [] });
    }
    const resync = await resyncSenderReplicas(deps);
    return replicated(c, resync.results, resync, resync.failedWorkspaceIds.length);
  });

  // Closes the workspace (ADR 0064): 200 once every store took the state, and then its admins are
  // mailed; 503 with the stores that did not, and the operator repeats it.
  app.post("/operator/workspaces/:workspaceId/close", async (c) => {
    const result = await closeWorkspace(deps, c.req.param("workspaceId"));
    return replicated(c, [result], result);
  });

  // Reopens it, unless its purge has started (`conflict`); answered as the close is.
  app.post("/operator/workspaces/:workspaceId/reopen", async (c) => {
    const result = await reopenWorkspace(deps, c.req.param("workspaceId"));
    return replicated(c, [result], result);
  });

  // Purges it once closed and past its grace period (ADR 0064), which cannot be undone: 200 once
  // every step is done; 503 with the step it stopped at and what remains, and the operator runs it
  // again; `not_found` once the workspace is gone, which a completed purge leaves.
  app.delete("/operator/workspaces/:workspaceId", async (c) => {
    const result = await purgeWorkspace(
      {
        senderSetup: deps.senderSetup,
        purgeStore: deps.purgeStore,
        projectStores: deps.projectStores,
        budget: deps.budgetSources?.budget ?? null,
        operatorAlerts: deps.operatorAlerts,
        clock: deps.clock,
        purgeGraceDays: deps.purgeGraceDays,
      },
      c.req.param("workspaceId"),
    );
    return c.json(result, result.purged ? 200 : 503);
  });

  // The send budget's sources (ADR 0063, ADR 0068): written to the control plane, then pushed to the
  // budget; 503 when the push failed, so the operator resyncs. Absent without a budget.
  const budgetSources = () => {
    if (deps.budgetSources === null) {
      throw new ActionError("not_found", "this installation has no send budget");
    }
    return deps.budgetSources;
  };
  const pushed = (c: Context, push: BudgetPush, body: object) =>
    c.json(body, push === "failed" ? 503 : 200);

  // The allowance is the organization's, shared by its workspaces (ADR 0068), so it is addressed
  // by the organization, and the answer names the workspaces it reaches.
  app.get("/operator/organizations/:organizationId/email-allowance", async (c) => {
    return c.json(await emailAllowanceOf(budgetSources(), c.req.param("organizationId")));
  });

  app.put("/operator/organizations/:organizationId/email-allowance", async (c) => {
    const sources = budgetSources();
    const { allowance } = await parseBody(c, allowanceInput);
    const result = await setEmailAllowance(sources, {
      organizationId: c.req.param("organizationId"),
      allowance,
    });
    return pushed(c, result.push, result);
  });

  // The organization of a workspace, read only, so the operator finds which allowance it shares.
  app.get("/operator/workspaces/:workspaceId/organization", async (c) => {
    const workspaceId = c.req.param("workspaceId");
    const organizationId = await organizationOfWorkspace(budgetSources(), workspaceId);
    return c.json({ workspaceId, organizationId });
  });

  // Credits are the organization's, drawn on by all its workspaces (ADR 0068, amendment of
  // 2026-11-29), so they are granted to the organization.
  app.post("/operator/organizations/:organizationId/credits", async (c) => {
    const sources = budgetSources();
    const input = await parseBody(c, creditsInput);
    const result = await grantOperatorCredits(sources, {
      organizationId: c.req.param("organizationId"),
      ...input,
    });
    const { id, organizationId, amount, grantedAt, expiresAt } = result.grant;
    return pushed(c, result.push, {
      outcome: result.outcome,
      creditGrant: { id, organizationId, amount, grantedAt, expiresAt },
      push: result.push,
    });
  });

  // Resyncs one organization's budget, named directly or by one of its workspaces, or every one.
  app.post("/operator/budget-sources/resync", async (c) => {
    const sources = budgetSources();
    const input = await parseBody(c, budgetResyncInput);
    const organizationId =
      input.workspaceId === undefined
        ? input.organizationId
        : await organizationOfWorkspace(sources, input.workspaceId);
    if (organizationId !== undefined) {
      const result = await resyncBudgetSources(sources, organizationId);
      return pushed(c, result.push, { results: [result], failedOrganizationIds: [] });
    }
    const resync = await resyncAllBudgetSources(sources);
    const failed =
      resync.failedOrganizationIds.length > 0 || resync.results.some((r) => r.push === "failed");
    return c.json(resync, failed ? 503 : 200);
  });

  // One page of the per-workspace budget objects' retirement, in workspace ID order; `next`
  // names the page after it, null after the last. 503 when an object was not retired.
  app.post("/operator/budget/retire-workspace-objects", async (c) => {
    const sources = budgetSources();
    const retire = deps.retireWorkspaceBudgetObjects ?? null;
    if (retire === null) {
      throw new ActionError("not_found", "this installation has no per-workspace budget objects");
    }
    const { after } = await parseBody(c, retireInput);
    const all = await sources.budgetSources.listWorkspaceIds();
    const rest = after === undefined ? all : all.filter((id) => id > after);
    const page = rest.slice(0, MAX_RETIRED_PER_REQUEST);
    const result = await retire(page);
    const next = rest.length > page.length ? (page.at(-1) ?? null) : null;
    return c.json({ ...result, next }, result.failed.length > 0 ? 503 : 200);
  });

  app.notFound((c) => errorResponse(c, new ActionError("not_found", "no such route")));
  app.onError((error, c) => {
    if (error instanceof ActionError) return errorResponse(c, error);
    if (error instanceof StoreBusyError) return storeBusyResponse(c, error);
    logError("unhandled operator error", error);
    return c.json(internalErrorBody, 500);
  });
  return app;
}
