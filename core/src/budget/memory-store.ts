// SPDX-License-Identifier: AGPL-3.0-only
import type {
  BudgetSourceStore,
  CreditGrant,
  EmailAllowance,
  EmailAllowanceChange,
} from "../ports";
import { purchaseGrantKeyPrefix } from "./rules";

/**
 * An in-memory `BudgetSourceStore` for tests, run against the same contract suite as D1 so that
 * the tests built on it cannot drift from the real store. Each workspace belongs to an
 * organization, which holds the operator's allowance and the credit grants (ADR 0068); it records
 * no subscription.
 * Only exported from `testing`.
 */
export function createMemoryBudgetSourceStore(workspaceIds: string[] = []) {
  /** Each organization's operator allowance and its changes. */
  const allowances = new Map<string, EmailAllowance>();
  const changes = new Map<string, EmailAllowanceChange[]>();
  /** Each organization's allowance push version, and when its next push is due. */
  const pushVersions = new Map<string, number>();
  const pushDue = new Map<string, number>();
  /** Each workspace's organization. */
  const organizations = new Map<string, string>();
  const grants: CreditGrant[] = [];
  /** Workspaces closed, and those whose purge has started (ADR 0064). */
  const closed = new Set<string>();
  const purging = new Set<string>();
  /** Whether one of the organization's workspaces is neither closed nor being purged. */
  const hasOpenWorkspace = (organizationId: string) =>
    [...organizations].some(
      ([workspaceId, org]) =>
        org === organizationId && !closed.has(workspaceId) && !purging.has(workspaceId),
    );
  const addOrganization = (organizationId: string): void => {
    allowances.set(organizationId, { version: 0, allowance: null });
    changes.set(organizationId, []);
  };
  /** Adds the workspace to `organizationId`, or to its own new organization. */
  const addWorkspace = (workspaceId: string, organizationId = `org_${workspaceId}`): void => {
    if (!allowances.has(organizationId)) addOrganization(organizationId);
    organizations.set(workspaceId, organizationId);
  };
  for (const id of workspaceIds) addWorkspace(id);

  const store: BudgetSourceStore = {
    async recordCreditGrant(grant) {
      const existing = grants.find((g) => g.idempotencyKey === grant.idempotencyKey);
      if (existing?.organizationId === grant.organizationId) {
        return existing.amount === grant.amount
          ? { outcome: "duplicate", grant: { ...existing } }
          : { outcome: "conflict" };
      }
      if (!hasOpenWorkspace(grant.organizationId)) return { outcome: "organization_unavailable" };
      if (existing !== undefined) return { outcome: "conflict" };
      const recorded = { ...grant, voided: 0 };
      grants.push(recorded);
      return { outcome: "granted", grant: { ...recorded } };
    },
    async purchaseGrantOf(processor, paymentReference) {
      const found = grants
        .filter(
          (g) =>
            g.source === "purchase" &&
            g.paymentReference === paymentReference &&
            g.idempotencyKey.startsWith(purchaseGrantKeyPrefix(processor)),
        )
        .sort((a, b) => a.grantedAt - b.grantedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
      return found === undefined ? null : { ...found };
    },
    async raiseCreditGrantVoided(creditGrantId, voided, _at) {
      const held = grants.find((g) => g.id === creditGrantId);
      if (held === undefined) return null;
      if (!Number.isSafeInteger(voided) || voided < 0 || voided > held.amount) {
        throw new Error("voided must be a whole number from 0 to the grant's amount");
      }
      const grew = voided > held.voided;
      if (grew) held.voided = voided;
      return { voided: held.voided, grew };
    },
    async setEmailAllowance(organizationId, allowance, changedAt) {
      const current = allowances.get(organizationId);
      if (current === undefined) return null;
      if (current.allowance === allowance) return { ...current };
      const next = { version: current.version + 1, allowance };
      allowances.set(organizationId, next);
      changes.get(organizationId)?.push({ ...next, changedAt });
      return { ...next };
    },
    async emailAllowanceOf(organizationId) {
      const current = allowances.get(organizationId);
      if (current === undefined) return null;
      const workspaceIds = [...organizations]
        .filter(([, org]) => org === organizationId)
        .map(([id]) => id)
        .sort();
      return {
        current: { ...current },
        changes: [...(changes.get(organizationId) ?? [])],
        workspaceIds,
      };
    },
    async organizationOf(workspaceId) {
      return organizations.get(workspaceId) ?? null;
    },
    async creditGrantsOf(organizationId, now) {
      if (!allowances.has(organizationId)) return null;
      return grants
        .filter((g) => g.organizationId === organizationId && g.expiresAt > now)
        .sort((a, b) => a.expiresAt - b.expiresAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((g) => ({ ...g }));
    },
    async allowanceSourcesOf(organizationId) {
      const allowance = allowances.get(organizationId);
      return allowance === undefined
        ? null
        : { operatorAllowance: allowance.allowance, subscription: null };
    },
    async advanceAllowanceVersion(organizationId, now) {
      if (!allowances.has(organizationId)) return null;
      const version = Math.max(now, (pushVersions.get(organizationId) ?? 0) + 1);
      pushVersions.set(organizationId, version);
      pushDue.set(organizationId, now);
      return version;
    },
    async recordAllowancePushed(organizationId, version, nextPushAt) {
      if (pushVersions.get(organizationId) !== version) return;
      if (nextPushAt === null) pushDue.delete(organizationId);
      else pushDue.set(organizationId, nextPushAt);
    },
    async dueAllowancePushes(now, limit) {
      return [...pushDue]
        .filter(([, at]) => at <= now)
        .sort(([a, x], [b, y]) => x - y || (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, limit)
        .map(([id]) => id);
    },
    listOrganizationIds: async () => [...allowances.keys()].sort(),
    listWorkspaceIds: async () => [...organizations.keys()].sort(),
  };

  return {
    store,
    addOrganization,
    addWorkspace,
    /**
     * Deletes the workspace with its organization link, as ADR 0064's purge does; its
     * organization, the organization's allowance, and its credit grants stay (ADR 0068).
     */
    purgeWorkspace(workspaceId: string): void {
      organizations.delete(workspaceId);
      closed.delete(workspaceId);
      purging.delete(workspaceId);
    },
    closeWorkspace(workspaceId: string): void {
      closed.add(workspaceId);
    },
    /** Reopens a closed workspace, unless its purge has started, as the operator's reopen does. */
    reopenWorkspace(workspaceId: string): void {
      if (!purging.has(workspaceId)) closed.delete(workspaceId);
    },
    /** Starts the purge of a closed workspace, as the operator's purge does. */
    startPurge(workspaceId: string): void {
      if (closed.has(workspaceId)) purging.add(workspaceId);
    },
  };
}
