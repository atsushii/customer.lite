// SPDX-License-Identifier: AGPL-3.0-only
import { scopeForDeliveryJob } from "../auth";
import type { AttemptResult, ProjectCommands } from "../commands";
import { logError } from "../log";
import type { ProjectScope } from "../auth/scope";
import type { ClaimSendResult } from "../commands/send";
import type {
  DeliveryJob,
  EmailProvider,
  OutgoingEmail,
  ProjectExecutor,
  WorkspaceBudget,
} from "../ports";
import { addOpenPixel } from "../tracking/pixel";
import { rewriteTrackedLinks, type LinkTracking } from "../tracking/rewrite";
import { listUnsubscribeHeaders, oneClickUnsubscribeUrl } from "../unsubscribe/one-click";

export interface DeliveryDeps {
  executor: ProjectExecutor<ProjectCommands>;
  emailProvider: EmailProvider;
  /**
   * The workspace's send budget (ADR 0013), from which every send reserves a unit; null on a root
   * without one, such as a self-hosted installation, which reserves nothing.
   */
  budget: WorkspaceBudget | null;
  /** The public origin the one-click unsubscribe links of marketing mail point to (`APP_ORIGIN`). */
  appOrigin: string;
  /**
   * True in cloud mode: a message whose send context has no provider tenant is
   * not sent, and is recorded as `unavailable` with `provider_tenant_missing`,
   * so the store retries it and alerts the operator (ADR 0034).
   */
  providerTenantRequired: boolean;
  /**
   * How links are rewritten to the tracker (`TRACKING_ORIGIN` and `TRACKING_SIGNING_KEYS`);
   * null while the installation has no tracker, and then no message is tracked (ADR 0055).
   */
  linkTracking: LinkTracking | null;
}

/** The `providerReason` of a send refused because the workspace has no provider tenant. */
const PROVIDER_TENANT_MISSING = "provider_tenant_missing";

/** How many lease requests one delivery makes at most before leaving its message to its deadline. */
export const LEASE_ROUNDS = 3;

/**
 * The delivery consumer: claim, send once, record. Three steps, so no external
 * I/O happens inside a transaction (ADR 0011). Queue redelivery is crash
 * recovery: a repeated job finds the message no longer `queued` and does nothing.
 */
export async function deliverJob(deps: DeliveryDeps, job: DeliveryJob): Promise<void> {
  const scope = scopeForDeliveryJob(job);
  const input = { messageId: job.messageId, provider: deps.emailProvider.name };
  const claim =
    deps.budget === null
      ? await deps.executor.execute(scope, "claimSend", input)
      : await claimWithBudget(deps, deps.budget, scope, input);
  if (claim.status !== "claimed") return;
  const { tags, unsubscribeToken } = claim;
  const tracked = trackEmail(claim.email, claim.tracking, deps.linkTracking, tags);
  const email =
    unsubscribeToken === null
      ? tracked.email
      : {
          ...tracked.email,
          headers: listUnsubscribeHeaders(
            oneClickUnsubscribeUrl(
              deps.appOrigin,
              tags.projectId,
              tags.messageId,
              unsubscribeToken,
            ),
          ),
        };
  let result: AttemptResult;
  try {
    result =
      deps.providerTenantRequired && claim.context.providerTenant === null
        ? { status: "unavailable", providerReason: PROVIDER_TENANT_MISSING }
        : await deps.emailProvider.send(email, tags, claim.context);
  } catch (error) {
    // The adapter broke its contract by throwing; the request may have reached the provider.
    // Only the error's name is logged: its text may carry an address or a credential (ADR 0032).
    const name = error instanceof Error ? error.name : typeof error;
    logError(`email provider threw ${name} (message ${claim.tags.messageId})`);
    result = { status: "adapter_error" };
  }
  await deps.executor.execute(scope, "recordOutcome", {
    messageId: claim.tags.messageId,
    attemptId: claim.tags.attemptId,
    tracked: tracked.tracked,
    result,
  });
}

/**
 * Claims with a reservation from the budget (ADR 0013, ADR 0062 step 7). When the store's leases
 * are empty, it requests a lease outside the transaction with the store's persisted key, installs
 * the grant, and claims again; `exhausted` moves the message to `waiting:plan_limit`, and the
 * project registers as waiting. A purged budget lends nothing ever again: nothing is sent.
 * After `LEASE_ROUNDS` the message stays queued, and its deadline enqueues it again.
 */
async function claimWithBudget(
  deps: DeliveryDeps,
  budget: WorkspaceBudget,
  scope: ProjectScope,
  claimInput: { messageId: string; provider: string },
): Promise<ClaimSendResult | { status: "budget_purged" }> {
  const input = { ...claimInput, reserveBudget: true };
  let claim = await deps.executor.execute(scope, "claimSend", input);
  for (let round = 0; round < LEASE_ROUNDS && claim.status === "budget_needed"; round += 1) {
    const { leaseKey } = claim;
    const answer = await budget.requestLease(scope, leaseKey);
    if (answer.outcome === "purged") return { status: "budget_purged" };
    if (answer.outcome === "granted") {
      const { grantId, amount, expiresAt, source } = answer.grant;
      await deps.executor.execute(scope, "installSendBudgetLease", {
        leaseKey,
        lease: { grantId, amount, expiresAt, source },
      });
    }
    claim = await deps.executor.execute(scope, "claimSend", {
      ...input,
      ...(answer.outcome === "exhausted" ? { exhaustedLeaseKey: leaseKey } : {}),
    });
  }
  if (claim.status === "budget_needed") {
    logError(`message ${claimInput.messageId} got no unit in ${LEASE_ROUNDS} lease requests`);
  }
  // A failed registration throws, so the job is retried and registers again.
  if (claim.status === "waiting_for_budget" && claim.registerWaiting) {
    await budget.registerWaiting(scope);
  }
  return claim;
}

/**
 * The email as it is tracked, and what it is tracked for: its links rewritten to the tracker
 * (ADR 0055), then the open pixel added (ADR 0046), each as the claim allows and only while the
 * installation has a tracker. Links are rewritten first because rewriting numbers the links of the
 * HTML as filled in, before anything is added to it, as reports number the version's links
 * (ADR 0072). Neither step ever fails a send: when one throws, the email goes on without it, and
 * only the error's name and the message ID are logged, never the HTML or a URL (ADR 0032).
 */
function trackEmail(
  email: OutgoingEmail,
  allowed: { clicks: boolean; opens: boolean },
  tracking: LinkTracking | null,
  message: { projectId: string; messageId: string },
): { email: OutgoingEmail; tracked: { clicks: boolean; opens: boolean } } {
  const step = (
    allowedHere: boolean,
    what: string,
    from: OutgoingEmail,
    apply: (t: LinkTracking) => { email: OutgoingEmail; tracked: boolean },
  ): { email: OutgoingEmail; tracked: boolean } => {
    if (!allowedHere || tracking === null) return { email: from, tracked: false };
    try {
      return apply(tracking);
    } catch (error) {
      const name = error instanceof Error ? error.name : typeof error;
      logError(`${what} threw ${name} (message ${message.messageId})`);
      return { email: from, tracked: false };
    }
  };
  const links = step(allowed.clicks, "link rewriting", email, (t) => {
    const rewritten = rewriteTrackedLinks(email, t, message);
    return { email: rewritten.email, tracked: rewritten.links.length > 0 };
  });
  const pixel = step(allowed.opens, "adding the open pixel", links.email, (t) =>
    addOpenPixel(links.email, t, message),
  );
  return { email: pixel.email, tracked: { clicks: links.tracked, opens: pixel.tracked } };
}

const deliveryJobKeys = ["v", "kind", "workspaceId", "projectId", "messageId"] as const;

/** Parses a queue message body; returns null for an unknown payload version. */
export function parseDeliveryJob(body: unknown): DeliveryJob | null {
  if (typeof body !== "object" || body === null) return null;
  const job = body as Record<string, unknown>;
  if (job.v !== 1 || job.kind !== "deliver") return null;
  for (const key of deliveryJobKeys.slice(2)) if (typeof job[key] !== "string") return null;
  return body as DeliveryJob;
}
