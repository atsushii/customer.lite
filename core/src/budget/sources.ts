// SPDX-License-Identifier: AGPL-3.0-only
import { ActionError } from "../actions/define";
import { deriveId } from "../hash";
import { logError } from "../log";
import {
  allowancePushAt,
  effectiveAllowanceAt,
  type EffectiveAllowance,
  type OrganizationAllowanceSources,
} from "./allowance";
import { assertCreditGrantPush } from "./rules";
import { notifyRenewal, type InvoiceMarks } from "../billing/notices";
import {
  controlPlaneAlert,
  raiseControlPlaneAlert,
  type ControlPlaneAlertCondition,
  type ControlPlaneAlerts,
} from "../extensions/control-plane-alerts";
import type { BillingNotices } from "../extensions/organization-billing";
import type {
  AllowancePushOutcome,
  BudgetSourceStore,
  Clock,
  CreditGrant,
  CreditGrantPush,
  CreditGrantRecordOutcome,
  CreditGrantStore,
  NewCreditGrant,
  EmailAllowanceChange,
  WorkspaceBudgetControl,
} from "../ports";

// An organization's send budget sources (ADR 0063, ADR 0068): the allowance, the operator's or
// the paid one, and its credit grants, written to the control plane first, then pushed
// to the organization's `WorkspaceBudget`, idempotently by push version and credit grant ID, and
// pushed again by a resync, as sender setups are replicated (ADR 0035). The allowance is pushed
// with its allowance period, again at the period's end by the minute job.

/** How many days credits last: from the payment for a purchase, from the grant for the operator's (ADR 0063). */
export const CREDIT_GRANT_VALIDITY_DAYS = 180;

/** `CREDIT_GRANT_VALIDITY_DAYS` in milliseconds. */
export const CREDIT_GRANT_VALIDITY_MS = CREDIT_GRANT_VALIDITY_DAYS * 86_400_000;

/**
 * A credit grant's ID, derived from its organization and idempotency key (ADR 0063, ADR 0068). A
 * request sent again, even after a restore of the control plane lost its grant, carries the same
 * ID, and the budget counts a grant ID once, so no purchase or operator grant is counted twice.
 * The organization is part of it so that a key reused for another organization after such a
 * restore is another grant in that organization's budget, never one ID in two. A grant recorded
 * before credits were the organization's keeps the ID derived from its workspace (control
 * migration 0027), which its budget counted.
 */
export function creditGrantIdOf(organizationId: string, idempotencyKey: string): string {
  return deriveId("crg", organizationId, idempotencyKey);
}

/** The most emails an allowance or one operator grant can be: far above any plan, below any overflow. */
export const MAX_BUDGET_UNITS = 1_000_000_000;

export interface BudgetSourceDeps {
  budgetSources: BudgetSourceStore;
  /** The organizations' budgets; null where none is wired, so writes are recorded and pushed later. */
  budget: WorkspaceBudgetControl | null;
  clock: Clock;
}

/**
 * Whether the budget took what was written: `pushed`; `failed`, so the operator resyncs;
 * `refused`, an allowance the budget cannot begin (logged), its current count no longer lending
 * (ADR 0068), which a resync would only repeat; or `no_budget`, where none is wired yet and a
 * resync pushes it once one is. TODO(B3a): once every cloud root binds `WorkspaceBudget`,
 * `budget` is never null and `no_budget` goes.
 */
export type BudgetPush = "pushed" | "failed" | "refused" | "no_budget";

const workspaceNotFound = () => new ActionError("not_found", "workspace not found");
const organizationNotFound = () => new ActionError("not_found", "organization not found");

/**
 * The operator's error for an organization the store refused: `not_found` when it does not
 * exist, else `conflict`, as it has no open workspace (ADR 0064, ADR 0068).
 */
async function refusedOrganizationError(
  deps: Pick<BudgetSourceDeps, "budgetSources">,
  organizationId: string,
) {
  return (await deps.budgetSources.emailAllowanceOf(organizationId)) === null
    ? organizationNotFound()
    : new ActionError(
        "conflict",
        "the organization has no open workspace: each is closed or being purged, or none is left",
      );
}

async function pushOrLog(
  deps: BudgetSourceDeps,
  what: string,
  /** Answers `refused` when the budget refused an allowance it pushed. */
  push: (budget: WorkspaceBudgetControl) => Promise<"refused" | undefined>,
): Promise<BudgetPush> {
  if (deps.budget === null) return "no_budget";
  try {
    return (await push(deps.budget)) ?? "pushed";
  } catch (error) {
    logError(`the budget of ${what} was not updated`, error);
    return "failed";
  }
}

/** The push of a recorded grant, keyed by its ID: what is left of it once its voided units are taken off. */
const pushOf = (grant: CreditGrant): CreditGrantPush => ({
  creditGrantId: grant.id,
  amount: grant.amount - grant.voided,
  expiresAt: grant.expiresAt,
});

/**
 * Pushes a recorded grant, and its cap once units of it are voided (ADR 0063, amendment of
 * 2026-12-09), so a budget that counted the grant before the void lends no more than is left. A
 * grant voided whole is not pushed, as the budget takes no empty grant; one it holds is capped.
 */
async function pushGrant(
  budget: WorkspaceBudgetControl,
  grant: CreditGrant,
): Promise<{ applied: boolean }> {
  const push = pushOf(grant);
  const { applied } =
    push.amount > 0 ? await budget.pushCreditGrant(grant.organizationId, push) : { applied: false };
  if (grant.voided > 0) {
    await budget.capCreditGrant(grant.organizationId, {
      creditGrantId: grant.id,
      amount: push.amount,
    });
  }
  return { applied };
}

/**
 * Pushes a grant just recorded or found. A grant recorded anew that the budget already holds was
 * pushed before a restore of the control plane lost its record (or, harmlessly, by a concurrent
 * copy of the same request): the budget keeps the amount and expiry it counted first, which
 * govern, so the log says so.
 */
async function pushRecordedGrant(
  budget: WorkspaceBudgetControl,
  recorded: { outcome: "granted" | "duplicate"; grant: CreditGrant },
): Promise<void> {
  const { applied } = await pushGrant(budget, recorded.grant);
  if (recorded.outcome === "granted" && !applied) {
    logError(
      `credit grant ${recorded.grant.id} of organization ${recorded.grant.organizationId} was recorded anew while its budget already held it, which keeps the amount and expiry it counted first`,
    );
  }
}

const refusedOf = (pushed: AllowancePushed | null) =>
  pushed?.outcome === "refused" ? ("refused" as const) : undefined;

/** What one push of an organization's allowance pushed, and what its budget answered. */
export interface AllowancePushed {
  version: number;
  allowance: EffectiveAllowance;
  outcome: AllowancePushOutcome["outcome"];
  /** The sources it was computed from, read in the organization's turn. */
  sources: OrganizationAllowanceSources;
}

/**
 * Pushes the organization's allowance (ADR 0068): takes its turn by moving its push version
 * forward, which also marks a push due now; then reads its sources, computes the allowance that
 * applies now, pushes it with that version, and records when the next push is due. A read that
 * started later always carries a later version, and the budget keeps only a newer one, so the
 * budget ends with the latest read. A push that throws leaves the push due, and the minute job
 * retries it. Null when the organization does not exist.
 */
export async function pushOrganizationAllowance(
  store: BudgetSourceStore,
  budget: WorkspaceBudgetControl,
  organizationId: string,
  now: number,
): Promise<AllowancePushed | null> {
  const version = await store.advanceAllowanceVersion(organizationId, now);
  if (version === null) return null;
  const sources = await store.allowanceSourcesOf(organizationId);
  // Its version was taken, so it existed a moment ago: the push fails and stays due, tried again.
  if (sources === null) throw new Error("the organization's allowance sources were not found");
  const { allowance, nextPushAt } = allowancePushAt(sources, now);
  const answer = await budget.pushAllowance(organizationId, { ...allowance, version });
  if (answer.outcome === "refused") {
    logError(
      `the budget of organization ${organizationId} refused the allowance of version ${version}: ${answer.reason}`,
    );
  }
  // Recorded after a refusal too, which a retry would only repeat: the next push is due when the
  // allowance period it computed ends, or at the next change.
  await store.recordAllowancePushed(organizationId, version, nextPushAt);
  return { version, allowance, outcome: answer.outcome, sources };
}

/**
 * Records a credit grant under the ID derived from its organization and key, the one path both the
 * operator's grants and the payment webhook's take (ADR 0063). Throws, recording nothing, on a
 * grant the budget would refuse, so no recorded grant can fail every push. The callers push
 * differently: the operator's answer reports a failed push, the webhook throws so the processor
 * sends the event again.
 */
async function recordCreditGrant(
  store: BudgetSourceStore,
  newGrant: NewCreditGrant,
): Promise<CreditGrantRecordOutcome> {
  // The derived ID last, so an \`id\` a caller passed along cannot replace it.
  const grant = {
    ...newGrant,
    id: creditGrantIdOf(newGrant.organizationId, newGrant.idempotencyKey),
  };
  assertCreditGrantPush({
    creditGrantId: grant.id,
    amount: grant.amount,
    expiresAt: grant.expiresAt,
  });
  return store.recordCreditGrant(grant);
}

/** What the operator's allowance answers carry: the organization and the workspaces it reaches. */
interface OrganizationAllowance {
  organizationId: string;
  /** Its workspaces, which the allowance is shared by (ADR 0068): what a change affects. */
  workspaceIds: string[];
  version: number;
  allowance: number | null;
}

/** The organization's operator allowance (ADR 0068), its changes, oldest first, and its workspaces. */
export async function emailAllowanceOf(
  deps: Pick<BudgetSourceDeps, "budgetSources">,
  organizationId: string,
): Promise<OrganizationAllowance & { changes: EmailAllowanceChange[] }> {
  const found = await deps.budgetSources.emailAllowanceOf(organizationId);
  if (found === null) throw organizationNotFound();
  const { current, changes, workspaceIds } = found;
  return { organizationId, workspaceIds, ...current, changes };
}

/**
 * Sets the organization's operator allowance (ADR 0068), which all its workspaces share, records
 * the change, and pushes the organization's allowance, which this may or may not change: a valid
 * paid allowance wins over the operator's.
 */
export async function setEmailAllowance(
  deps: BudgetSourceDeps,
  input: { organizationId: string; allowance: number | null },
): Promise<OrganizationAllowance & { push: BudgetPush }> {
  // Checked before it is recorded, as a credit grant is, so no recorded allowance fails every push.
  const { organizationId, allowance } = input;
  if (
    allowance !== null &&
    !(Number.isSafeInteger(allowance) && allowance >= 0 && allowance <= MAX_BUDGET_UNITS)
  ) {
    throw new Error(`allowance must be null or a whole number from 0 to ${MAX_BUDGET_UNITS}`);
  }
  const written = await deps.budgetSources.setEmailAllowance(
    organizationId,
    allowance,
    deps.clock.now(),
  );
  if (written === null) throw organizationNotFound();
  const push = await pushOrLog(deps, `organization ${organizationId}`, async (budget) => {
    const pushed = await pushOrganizationAllowance(
      deps.budgetSources,
      budget,
      organizationId,
      deps.clock.now(),
    );
    return refusedOf(pushed);
  });
  // Read after the write, so a workspace added to the organization meanwhile, which the change
  // reaches, is named too. Organizations are never deleted, so the read finds it.
  const workspaceIds = (await deps.budgetSources.emailAllowanceOf(organizationId))?.workspaceIds;
  return { organizationId, workspaceIds: workspaceIds ?? [], ...written, push };
}

/**
 * Grants credits by hand to an organization (ADR 0063, ADR 0068): not sold, for 180 days from
 * now. The operator's key is its own, namespaced so it never takes a purchase's; the same key
 * with another organization or amount is a conflict.
 */
export async function grantOperatorCredits(
  deps: BudgetSourceDeps,
  input: { organizationId: string; idempotencyKey: string; amount: number },
): Promise<{ outcome: "granted" | "duplicate"; grant: CreditGrant; push: BudgetPush }> {
  const now = deps.clock.now();
  const recorded = await recordCreditGrant(deps.budgetSources, {
    organizationId: input.organizationId,
    amount: input.amount,
    grantedAt: now,
    expiresAt: now + CREDIT_GRANT_VALIDITY_MS,
    source: "operator",
    paymentReference: null,
    idempotencyKey: `operator:${input.idempotencyKey}`,
  });
  if (recorded.outcome === "organization_unavailable") {
    throw await refusedOrganizationError(deps, input.organizationId);
  }
  if (recorded.outcome === "conflict") {
    throw new ActionError(
      "conflict",
      "this idempotency key was used for another organization or amount",
    );
  }
  // A duplicate is pushed again too: the first request may have failed to push.
  const push = await pushOrLog(deps, `organization ${input.organizationId}`, async (budget) => {
    await pushRecordedGrant(budget, recorded);
    return undefined;
  });
  return { outcome: recorded.outcome, grant: recorded.grant, push };
}

/** What a resync of one organization pushed: its allowance's version and its unexpired grants. */
export interface BudgetResyncResult {
  organizationId: string;
  /** The push version of its allowance; null when nothing was pushed. */
  allowanceVersion: number | null;
  creditGrantIds: string[];
  push: BudgetPush;
}

/**
 * Pushes everything the control plane holds for the organization to its budget again: its
 * allowance, and its unexpired credit grants, each by its stored ID, which the budget counts
 * once. An organization with no workspace is resynced too, as its allowance periods keep running
 * (ADR 0068).
 */
export async function resyncBudgetSources(
  deps: BudgetSourceDeps,
  organizationId: string,
): Promise<BudgetResyncResult> {
  const grants = await deps.budgetSources.creditGrantsOf(organizationId, deps.clock.now());
  if (grants === null) throw organizationNotFound();
  // Each source is pushed even when another fails, so one failed push holds back no other.
  const pushAll = async (budget: WorkspaceBudgetControl): Promise<AllowancePushed | null> => {
    const failures: unknown[] = [];
    const attempt = <T>(p: Promise<T>) =>
      p.catch((error: unknown) => {
        failures.push(error);
        return null;
      });
    const pushed = await attempt(
      pushOrganizationAllowance(deps.budgetSources, budget, organizationId, deps.clock.now()),
    );
    for (const grant of grants) await attempt(pushGrant(budget, grant));
    if (failures.length > 0) throw failures[0];
    return pushed;
  };
  const answers: (AllowancePushed | null)[] = [];
  const push = await pushOrLog(deps, `organization ${organizationId}`, async (budget) => {
    const pushed = await pushAll(budget);
    answers.push(pushed);
    return refusedOf(pushed);
  });
  return {
    organizationId,
    allowanceVersion: answers[0]?.version ?? null,
    creditGrantIds: grants.map((g) => g.id),
    push,
  };
}

/** The organization of a workspace, for the operator's lookup and resync addressed by workspace. */
export async function organizationOfWorkspace(
  deps: Pick<BudgetSourceDeps, "budgetSources">,
  workspaceId: string,
): Promise<string> {
  const organizationId = await deps.budgetSources.organizationOf(workspaceId);
  if (organizationId === null) throw workspaceNotFound();
  return organizationId;
}

/** Resyncs every organization; one that cannot be read does not stop the others. */
export async function resyncAllBudgetSources(
  deps: BudgetSourceDeps,
): Promise<{ results: BudgetResyncResult[]; failedOrganizationIds: string[] }> {
  const results: BudgetResyncResult[] = [];
  const failedOrganizationIds: string[] = [];
  for (const organizationId of await deps.budgetSources.listOrganizationIds()) {
    try {
      results.push(await resyncBudgetSources(deps, organizationId));
    } catch (error) {
      logError(`the budget sources of organization ${organizationId} were not resynced`, error);
      failedOrganizationIds.push(organizationId);
    }
  }
  return { results, failedOrganizationIds };
}

/**
 * The most organizations one run of the minute job pushes: each push is a few control-plane reads
 * and writes and one call to the budget, which a run's subrequests bound. The next run continues.
 */
export const MAX_DUE_PUSHES_PER_RUN = 100;

/** What the minute job needs beside the budget sources. */
export interface AllowanceJobDeps extends BudgetSourceDeps {
  /** Told of a failed run, a backlog, and a refused push (ADR 0068). */
  alerts: ControlPlaneAlerts;
  /** Mails that lending on a renewal ended; null where the root sends no billing mail (outside cloud mode, or when its settings cannot be read). */
  renewalNotices: { notices: BillingNotices; marks: InvoiceMarks } | null;
}

/**
 * The minute job (ADR 0068): pushes the allowance of each organization whose next push is due,
 * the longest due first, at most `MAX_DUE_PUSHES_PER_RUN` in a run, read at once, so each at most
 * once a run. A push that fails stays due, so the next run tries it again, and the organizations
 * past the bound stay due for the next one. A run that fails, or that a push failed in, a backlog
 * past the bound, and a refused push raise an operator alert, which the alerts deduplicate. It
 * reads only the control plane, never the payment processor, so a boundary paid in advance does
 * not wait for the processor. Once every push is made, it raises the alerts and mails, from the
 * sources each push read, that lending on a renewal ended, as its push is due at the lending
 * window's end. Resolves either way.
 */
export async function pushDueAllowances(
  deps: AllowanceJobDeps,
): Promise<{ pushed: string[]; failed: string[] }> {
  const pushed: string[] = [];
  const failed: string[] = [];
  const budget = deps.budget;
  if (budget === null) return { pushed, failed };
  const alert = (
    condition: ControlPlaneAlertCondition,
    organizationId: string | null,
    organizationIds?: readonly string[],
  ) =>
    raiseControlPlaneAlert(
      deps.alerts,
      controlPlaneAlert(condition, deps.clock.now(), organizationId, organizationIds),
    );
  let due: string[];
  try {
    due = await deps.budgetSources.dueAllowancePushes(deps.clock.now(), MAX_DUE_PUSHES_PER_RUN + 1);
  } catch (error) {
    logError("the allowance push job failed", error);
    await alert("allowance_push_failed", null);
    return { pushed, failed };
  }
  const backlog = due.length > MAX_DUE_PUSHES_PER_RUN;
  if (backlog) {
    logError(
      `the allowance push job reached its bound of ${MAX_DUE_PUSHES_PER_RUN} organizations; the rest stay due`,
    );
  }
  // The alerts and mails wait until every push is made, so a slow alert or mailer delays no
  // organization's allowance.
  const refused: string[] = [];
  const notices: { organizationId: string; pushed: AllowancePushed; at: number }[] = [];
  for (const organizationId of due.slice(0, MAX_DUE_PUSHES_PER_RUN)) {
    const at = deps.clock.now();
    let result: AllowancePushed | null;
    try {
      result = await pushOrganizationAllowance(deps.budgetSources, budget, organizationId, at);
      pushed.push(organizationId);
    } catch (error) {
      logError(`the allowance of organization ${organizationId} was not pushed`, error);
      failed.push(organizationId);
      continue;
    }
    if (result?.outcome === "refused") refused.push(organizationId);
    if (result !== null) notices.push({ organizationId, pushed: result, at });
  }
  if (backlog) await alert("allowance_push_backlog", null);
  // An incident per organization: a refused push is not retried, so each is raised once.
  for (const organizationId of refused) await alert("allowance_push_refused", organizationId);
  if (failed.length > 0) await alert("allowance_push_failed", null, failed);
  if (deps.renewalNotices !== null) {
    for (const { organizationId, pushed: result, at } of notices) {
      // No attempt is read here: only the mail that lending ended can be due.
      await notifyRenewal(
        deps.renewalNotices.notices,
        deps.renewalNotices.marks,
        organizationId,
        result.sources.subscription,
        at,
        new Set(),
      );
    }
  }
  return { pushed, failed };
}

/**
 * The payment webhook's credit grants (ADR 0063): recorded, then pushed to the budget, a
 * duplicate pushed again; a failed push throws, so the processor sends the event again. A void
 * (ADR 0063, amendment of 2026-12-09) is recorded, then capped in the grant's organization's
 * budget, the same way.
 */
export function pushedCreditGrants(
  budgetSources: BudgetSourceStore,
  budget: WorkspaceBudgetControl,
  clock: Clock,
): CreditGrantStore {
  return {
    async grant(grant) {
      const recorded = await recordCreditGrant(budgetSources, grant);
      if (recorded.outcome === "conflict" || recorded.outcome === "organization_unavailable") {
        return recorded.outcome;
      }
      await pushRecordedGrant(budget, recorded);
      return recorded.outcome;
    },

    purchaseGrantOf: (processor, paymentReference) =>
      budgetSources.purchaseGrantOf(processor, paymentReference),

    async raiseVoidedUnits(grant, voided) {
      if (!Number.isSafeInteger(voided) || voided < 0 || voided > grant.amount) {
        throw new Error("voided must be a whole number from 0 to the grant's amount");
      }
      const recorded = await budgetSources.raiseCreditGrantVoided(grant.id, voided, clock.now());
      if (recorded === null) throw new Error(`credit grant ${grant.id} is not recorded`);
      let capped;
      try {
        capped = await budget.capCreditGrant(grant.organizationId, {
          creditGrantId: grant.id,
          amount: grant.amount - recorded.voided,
        });
      } catch (error) {
        logError(`credit grant ${grant.id}'s voided units were not pushed to its budget`, error);
        return { ...recorded, capped: false, withdrawn: 0 };
      }
      return { ...recorded, capped: true, withdrawn: capped.withdrawn };
    },
  };
}

/**
 * Whether the workspace's organization has a budget source at `at` (ADR 0039's plan check, cloud
 * mode only): an allowance valid then, the paid one or the operator's, or an unexpired credit
 * grant not voided whole. How much of a grant is left is the budget's to know, not the control
 * plane's, so an unexpired grant counts. A workspace without an organization has none.
 */
export async function workspaceHasBudgetSource(
  budgetSources: Pick<
    BudgetSourceStore,
    "organizationOf" | "allowanceSourcesOf" | "creditGrantsOf"
  >,
  workspaceId: string,
  at: number,
): Promise<boolean> {
  const organizationId = await budgetSources.organizationOf(workspaceId);
  if (organizationId === null) return false;
  const sources = await budgetSources.allowanceSourcesOf(organizationId);
  const allowance = sources === null ? null : effectiveAllowanceAt(sources, at);
  if (allowance !== null && allowance.emails > 0 && at < allowance.end) return true;
  const grants = (await budgetSources.creditGrantsOf(organizationId, at)) ?? [];
  // A grant voided whole on a refund or dispute lends nothing (ADR 0063, amendment of 2026-12-09).
  return grants.some((g) => g.voided < g.amount);
}
