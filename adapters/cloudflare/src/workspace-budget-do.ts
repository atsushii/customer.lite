// SPDX-License-Identifier: AGPL-3.0-only
import {
  allowanceLeft,
  applyAllowancePush,
  assertAllowancePush,
  assertConsumed,
  assertConsumedCount,
  assertCreditGrantCap,
  assertCreditGrantPush,
  assertLeaseKey,
  assertLeaseTerms,
  canWakeNow,
  creditLeft,
  DEFAULT_LEASE_TERMS,
  drawLease,
  heldCountOf,
  newBudgetAccount,
  sourceStillLends,
  unitsGivenBack,
  waitingWakeAt,
  type AllowanceCount,
  type AllowanceKey,
  type AllowancePush,
  type AllowancePushOutcome,
  type AllowanceSource,
  type BudgetAccount,
  type BudgetBalance,
  type Clock,
  type CreditGrantCap,
  type CreditGrantState,
  type CreditGrantPush,
  type IdGenerator,
  type LeaseGrant,
  type LeaseReportOutcome,
  type LeaseRequestOutcome,
  type LeaseTerms,
  logError,
  ORGANIZATION_ID_PREFIX,
  type ProjectRef,
  type ProjectScope,
  type WorkspaceBudget,
  type WorkspaceBudgetControl,
} from "@customer-lite/core";
import { DurableObject } from "cloudflare:workers";

// The WorkspaceBudget on Cloudflare: one SQLite Durable Object per organization (ADR 0068), named
// after the organization, holding its pushed allowance period, its credit grants (the
// organization's since ADR 0068's amendment of 2026-11-29), and the leases and waiting projects of
// its workspaces, each with its workspace. Core's budget rules do the
// arithmetic; this store runs the operations around them and keeps the rows. Each write runs
// synchronously in one SQLite transaction; a write that may free units arms the wake after it
// commits. The alarm wakes the waiting projects. A purged workspace leaves its tombstone (ADR 0064).
//
// The class, its binding, and its Durable Object migration (v2) are those of an earlier build that
// kept one object per workspace, named after the workspace, still on a test environment. Those
// objects are never reached by an organization ID; their tables have other names, so nothing here
// reads or alters them; `retireWorkspaceObject` deletes one.

/** Wakes one project store waiting at the plan limit; throws if it was not woken. */
export type WakeWaitingProject = (project: ProjectRef) => Promise<void>;

export interface WorkspaceBudgetDurableObjectDeps {
  clock: Clock;
  ids: IdGenerator;
  wakeWaitingProject: WakeWaitingProject;
}

export interface WorkspaceBudgetDurableObjectOptions<Env> {
  deps: (env: Env) => WorkspaceBudgetDurableObjectDeps;
  /** The most units one lease grant lends, at most `MAX_LEASE_UNITS`; and how long it lasts at most. */
  leaseTerms?: LeaseTerms;
  /** Reports failures that must not escape the alarm handler. */
  reportError?: (where: string, error: unknown) => void;
}

/**
 * A call's result crossing the RPC boundary. A thrown error travels as a value and is rethrown
 * by the client, as the project store's commands are, so it is not an exception escaping the
 * Durable Object.
 */
export type WorkspaceBudgetCallOutcome<T> = { ok: true; output: T } | { ok: false; error: string };

type Rpc<P> = {
  [K in keyof P]: P[K] extends (...args: infer A) => Promise<infer R>
    ? (...args: A) => Promise<WorkspaceBudgetCallOutcome<R>>
    : never;
};

/** The calls of an organization's budget object, each naming the organization it is bound to. */
interface WorkspaceBudgetObject {
  requestLease(
    organizationId: string,
    project: ProjectScope,
    idempotencyKey: string,
  ): Promise<LeaseRequestOutcome>;
  reportLease(
    organizationId: string,
    project: ProjectScope,
    grantId: string,
    consumed: number,
  ): Promise<LeaseReportOutcome>;
  registerWaiting(organizationId: string, project: ProjectScope): Promise<void>;
  pushAllowance(organizationId: string, push: AllowancePush): Promise<AllowancePushOutcome>;
  pushCreditGrant(organizationId: string, push: CreditGrantPush): Promise<{ applied: boolean }>;
  capCreditGrant(
    organizationId: string,
    cap: CreditGrantCap,
  ): Promise<{ applied: boolean; withdrawn: number }>;
  balance(organizationId: string): Promise<BudgetBalance>;
  purgeWorkspace(organizationId: string, workspaceId: string): Promise<void>;
  /**
   * Deletes everything an object of the earlier per-workspace build holds (named after the
   * workspace), and its alarm. Refused for an organization's budget.
   */
  retireWorkspaceObject(workspaceId: string): Promise<void>;
}

/** The RPC surface of a budget Durable Object, each result as a value. */
export type WorkspaceBudgetDurableObjectRpc = Rpc<WorkspaceBudgetObject>;

export type WorkspaceBudgetDurableObjectClass<Env> = new (
  ctx: DurableObjectState,
  env: Env,
) => DurableObject<Env> & WorkspaceBudgetDurableObjectRpc;

/** How long a failed wake waits before it is tried again. */
export const BUDGET_WAKE_RETRY_MS = 60 * 1000;

const SCHEMA = [
  // The organization the store is bound to, its last push's version, and the latest start pushed
  // for each source.
  `CREATE TABLE IF NOT EXISTS org_budget_account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    organization_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    paid_latest_start INTEGER,
    operator_latest_start INTEGER
  )`,
  // The allowance period that lends and the one before it, each named by its source and start.
  `CREATE TABLE IF NOT EXISTS allowance_counts (
    slot TEXT PRIMARY KEY CHECK (slot IN ('current', 'previous')),
    source TEXT NOT NULL,
    start INTEGER NOT NULL,
    end_at INTEGER NOT NULL,
    emails INTEGER NOT NULL,
    lent INTEGER NOT NULL
  )`,
  // The organization's credit grants, lent to the projects of any of its workspaces. Not named
  // `credit_grants`, which the objects of the per-workspace build hold.
  `CREATE TABLE IF NOT EXISTS organization_credit_grants (
    id TEXT PRIMARY KEY,
    amount INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    lent INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS organization_credit_grants_by_expiry ON organization_credit_grants (expires_at)",
  `CREATE TABLE IF NOT EXISTS budget_leases (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    allowance_source TEXT,
    allowance_start INTEGER,
    credit_grant_id TEXT,
    amount INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    reported_consumed INTEGER,
    UNIQUE (project_id, idempotency_key)
  )`,
  // seq tells a registration made during a wake from the one the wake answered.
  `CREATE TABLE IF NOT EXISTS budget_waiting (
    project_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    seq INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS purged_workspaces (
    workspace_id TEXT PRIMARY KEY,
    purged_at INTEGER NOT NULL
  )`,
];

/**
 * Moves the grants an object kept per workspace before credits were the organization's into its
 * table, with their IDs, amounts, expiries, and lent units, and drops the old table. Run at every
 * construction after `SCHEMA`, in its transaction; a no-op once the old table is gone. It can be
 * deleted once every organization's object has started on this build, since each moves its
 * grants at its first start. A rollback past it is unsupported: the build before it would not see
 * the moved grants.
 */
function moveWorkspaceCreditGrants(sql: SqlStorage): void {
  const old = sql
    .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'budget_credit_grants'")
    .toArray();
  if (old.length === 0) return;
  // `WHERE true` is there because SQLite would otherwise parse the `ON` of the upsert as a join
  // constraint of the `SELECT`'s table.
  sql.exec(
    `INSERT INTO organization_credit_grants (id, amount, expires_at, lent)
     SELECT id, amount, expires_at, lent FROM budget_credit_grants WHERE true
     ON CONFLICT (id) DO NOTHING`,
  );
  sql.exec("DROP TABLE budget_credit_grants");
}

type Row = Record<string, SqlStorageValue>;

interface AccountRow extends Row {
  organization_id: string;
  version: number;
  paid_latest_start: number | null;
  operator_latest_start: number | null;
}

interface CountRow extends Row {
  slot: "current" | "previous";
  source: AllowanceSource;
  start: number;
  end_at: number;
  emails: number;
  lent: number;
}

interface CreditRow extends Row {
  id: string;
  amount: number;
  expires_at: number;
  lent: number;
}

interface LeaseRow extends Row {
  id: string;
  workspace_id: string;
  project_id: string;
  allowance_source: AllowanceSource | null;
  allowance_start: number | null;
  credit_grant_id: string | null;
  amount: number;
  expires_at: number;
  reported_consumed: number | null;
}

interface WaitingRow extends Row {
  project_id: string;
  workspace_id: string;
  seq: number;
}

function toGrant(row: LeaseRow): LeaseGrant {
  return {
    grantId: row.id,
    amount: row.amount,
    expiresAt: row.expires_at,
    source:
      row.credit_grant_id === null
        ? { kind: "allowance" }
        : { kind: "credit", creditGrantId: row.credit_grant_id },
  };
}

function allowanceKeyOf(row: LeaseRow): AllowanceKey | null {
  return row.allowance_source === null || row.allowance_start === null
    ? null
    : { source: row.allowance_source, start: row.allowance_start };
}

function toCredit(row: CreditRow): CreditGrantState {
  return { creditGrantId: row.id, amount: row.amount, expiresAt: row.expires_at, lent: row.lent };
}

function toCount(row: CountRow): AllowanceCount {
  return {
    source: row.source,
    start: row.start,
    end: row.end_at,
    emails: row.emails,
    lent: row.lent,
  };
}

async function toCallOutcome<T>(
  call: () => T | Promise<T>,
): Promise<WorkspaceBudgetCallOutcome<T>> {
  try {
    return { ok: true, output: await call() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const RETIRED = "this budget store was retired";

// A store is never bound to a workspace ID, which never carries the organization prefix: an
// object of the per-workspace build stays unbound and can be retired.
const ORGANIZATION_PREFIX = `${ORGANIZATION_ID_PREFIX}_`;

function assertOrganizationId(organizationId: string): void {
  if (!organizationId.startsWith(ORGANIZATION_PREFIX)) throw new Error("not an organization ID");
}

export function createWorkspaceBudgetDurableObject<Env>(
  options: WorkspaceBudgetDurableObjectOptions<Env>,
): WorkspaceBudgetDurableObjectClass<Env> {
  const terms = options.leaseTerms ?? DEFAULT_LEASE_TERMS;
  assertLeaseTerms(terms);
  const reportError =
    options.reportError ?? ((where, error) => logError(`WorkspaceBudgetDO ${where}`, error));

  return class WorkspaceBudgetDurableObject
    extends DurableObject<Env>
    implements WorkspaceBudgetDurableObjectRpc
  {
    readonly #sql: SqlStorage;
    readonly #deps: WorkspaceBudgetDurableObjectDeps;
    #retired = false;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      this.#sql = ctx.storage.sql;
      this.#deps = options.deps(env);
      ctx.storage.transactionSync(() => {
        SCHEMA.forEach((statement) => this.#sql.exec(statement));
        moveWorkspaceCreditGrants(this.#sql);
      });
    }

    #call<T>(call: () => T | Promise<T>): Promise<WorkspaceBudgetCallOutcome<T>> {
      return toCallOutcome(() => {
        if (this.#retired) throw new Error(RETIRED);
        return call();
      });
    }

    requestLease(organizationId: string, project: ProjectScope, idempotencyKey: string) {
      return this.#call(() => this.#requestLease(organizationId, project, idempotencyKey));
    }

    reportLease(organizationId: string, project: ProjectScope, grantId: string, consumed: number) {
      return this.#call(() => this.#reportLease(organizationId, project, grantId, consumed));
    }

    registerWaiting(organizationId: string, project: ProjectScope) {
      return this.#call(() => this.#registerWaiting(organizationId, project));
    }

    pushAllowance(organizationId: string, push: AllowancePush) {
      return this.#call(() => this.#pushAllowance(organizationId, push));
    }

    pushCreditGrant(organizationId: string, push: CreditGrantPush) {
      return this.#call(() => this.#pushCreditGrant(organizationId, push));
    }

    capCreditGrant(organizationId: string, cap: CreditGrantCap) {
      return this.#call(() => this.#capCreditGrant(organizationId, cap));
    }

    balance(organizationId: string) {
      return this.#call(() => this.#balance(organizationId));
    }

    purgeWorkspace(organizationId: string, workspaceId: string) {
      return this.#call(() => this.#purgeWorkspace(organizationId, workspaceId));
    }

    retireWorkspaceObject(workspaceId: string) {
      // Repeated on the object it retired, it is done at once.
      return toCallOutcome(() => (this.#retired ? undefined : this.#retire(workspaceId)));
    }

    #accountRow(): AccountRow | undefined {
      return this.#sql.exec<AccountRow>("SELECT * FROM org_budget_account").toArray()[0];
    }

    /**
     * The account, inside a transaction: binds the store to the first organization that reaches
     * it, and refuses any other (ADR 0007).
     */
    #account(organizationId: string): BudgetAccount {
      assertOrganizationId(organizationId);
      const row = this.#accountRow();
      if (row === undefined) {
        this.#sql.exec(
          "INSERT INTO org_budget_account (id, organization_id, version) VALUES (1, ?, 0)",
          organizationId,
        );
        return newBudgetAccount();
      }
      if (row.organization_id !== organizationId) {
        throw new Error("organization does not match this budget store");
      }
      const counts = this.#sql.exec<CountRow>("SELECT * FROM allowance_counts").toArray();
      const slot = (name: CountRow["slot"]) => {
        const found = counts.find((c) => c.slot === name);
        return found === undefined ? null : toCount(found);
      };
      return {
        version: row.version,
        current: slot("current"),
        previous: slot("previous"),
        latestStart: { paid: row.paid_latest_start, operator: row.operator_latest_start },
      };
    }

    #saveAccount(account: BudgetAccount): void {
      this.#sql.exec(
        "UPDATE org_budget_account SET version = ?, paid_latest_start = ?, operator_latest_start = ?",
        account.version,
        account.latestStart.paid,
        account.latestStart.operator,
      );
      this.#sql.exec("DELETE FROM allowance_counts");
      for (const [slot, count] of [
        ["current", account.current],
        ["previous", account.previous],
      ] as const) {
        if (count === null) continue;
        this.#sql.exec(
          "INSERT INTO allowance_counts (slot, source, start, end_at, emails, lent) VALUES (?, ?, ?, ?, ?, ?)",
          slot,
          count.source,
          count.start,
          count.end,
          count.emails,
          count.lent,
        );
      }
    }

    #isPurged(workspaceId: string): boolean {
      return (
        this.#sql
          .exec("SELECT 1 FROM purged_workspaces WHERE workspace_id = ?", workspaceId)
          .toArray().length > 0
      );
    }

    #unexpiredCredits(now: number): CreditGrantState[] {
      return this.#sql
        .exec<CreditRow>("SELECT * FROM organization_credit_grants WHERE expires_at > ?", now)
        .toArray()
        .map(toCredit);
    }

    /** Whether the organization's credit grants have units to lend at `now`. */
    #hasCreditUnits(now: number): boolean {
      return (
        this.#sql
          .exec(
            "SELECT 1 FROM organization_credit_grants WHERE expires_at > ? AND lent < amount LIMIT 1",
            now,
          )
          .toArray().length > 0
      );
    }

    #waiting(): WaitingRow[] {
      return this.#sql
        .exec<WaitingRow>("SELECT * FROM budget_waiting ORDER BY project_id")
        .toArray();
    }

    #wakeAt(account: BudgetAccount, entries: readonly WaitingRow[], now: number): number | null {
      if (entries.length === 0) return null;
      return waitingWakeAt(account, this.#hasCreditUnits(now), now);
    }

    /** Arms the alarm for the waiting projects after a write has committed, or clears it. */
    async #armWake(): Promise<void> {
      const row = this.#accountRow();
      const entries = this.#waiting();
      const now = this.#deps.clock.now();
      const wakeAt =
        row === undefined ? null : this.#wakeAt(this.#account(row.organization_id), entries, now);
      if (wakeAt === null) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(wakeAt);
    }

    #requestLease(
      organizationId: string,
      project: ProjectScope,
      idempotencyKey: string,
    ): LeaseRequestOutcome {
      assertLeaseKey(idempotencyKey);
      return this.ctx.storage.transactionSync((): LeaseRequestOutcome => {
        const account = this.#account(organizationId);
        if (this.#isPurged(project.workspaceId)) return { outcome: "purged" };
        const now = this.#deps.clock.now();
        const existing = this.#sql
          .exec<LeaseRow>(
            "SELECT * FROM budget_leases WHERE project_id = ? AND idempotency_key = ?",
            project.projectId,
            idempotencyKey,
          )
          .toArray()[0];
        if (existing !== undefined) {
          if (existing.workspace_id !== project.workspaceId) {
            throw new Error("workspace does not match the lease's project");
          }
          return { outcome: "granted", grant: toGrant(existing) };
        }
        const draw = drawLease(account, this.#unexpiredCredits(now), now, terms);
        if (draw === null) return { outcome: "exhausted" };
        const creditGrantId = draw.source.kind === "credit" ? draw.source.creditGrantId : null;
        const grant: LeaseGrant = {
          grantId: this.#deps.ids.next("lea"),
          amount: draw.amount,
          expiresAt: draw.expiresAt,
          source: draw.source,
        };
        this.#sql.exec(
          `INSERT INTO budget_leases (id, workspace_id, project_id, idempotency_key, allowance_source,
             allowance_start, credit_grant_id, amount, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          grant.grantId,
          project.workspaceId,
          project.projectId,
          idempotencyKey,
          draw.allowance?.source ?? null,
          draw.allowance?.start ?? null,
          creditGrantId,
          grant.amount,
          grant.expiresAt,
        );
        if (creditGrantId === null) {
          this.#sql.exec(
            "UPDATE allowance_counts SET lent = lent + ? WHERE slot = ?",
            grant.amount,
            draw.allowance === null ? null : heldCountOf(account, draw.allowance),
          );
        } else {
          this.#sql.exec(
            "UPDATE organization_credit_grants SET lent = lent + ? WHERE id = ?",
            grant.amount,
            creditGrantId,
          );
        }
        return { outcome: "granted", grant };
      });
    }

    async #reportLease(
      organizationId: string,
      project: ProjectScope,
      grantId: string,
      consumed: number,
    ): Promise<LeaseReportOutcome> {
      assertConsumedCount(consumed);
      const outcome = this.ctx.storage.transactionSync((): LeaseReportOutcome => {
        const account = this.#account(organizationId);
        const recorded = { outcome: "recorded" } as const;
        if (this.#isPurged(project.workspaceId)) return recorded;
        const now = this.#deps.clock.now();
        const lease = this.#sql
          .exec<LeaseRow>("SELECT * FROM budget_leases WHERE id = ?", grantId)
          .toArray()[0];
        if (
          lease === undefined ||
          lease.project_id !== project.projectId ||
          lease.workspace_id !== project.workspaceId
        ) {
          return { outcome: "refused", reason: "unknown_grant" };
        }
        assertConsumed(lease, consumed);
        if (now < lease.expires_at) {
          return { outcome: "refused", reason: "not_expired" };
        }
        const units = unitsGivenBack(
          { amount: lease.amount, reportedConsumed: lease.reported_consumed },
          consumed,
        );
        // The lowest count reported is kept, so a reported lease is told from an unreported one.
        if (lease.reported_consumed === null || consumed < lease.reported_consumed) {
          this.#sql.exec(
            "UPDATE budget_leases SET reported_consumed = ? WHERE id = ?",
            consumed,
            grantId,
          );
        }
        if (units === 0) return recorded;
        const grant = toGrant(lease);
        const allowance = allowanceKeyOf(lease);
        const credit =
          grant.source.kind === "credit"
            ? (this.#sql
                .exec<CreditRow>(
                  "SELECT * FROM organization_credit_grants WHERE id = ?",
                  grant.source.creditGrantId,
                )
                .toArray()
                .map(toCredit)[0] ?? null)
            : null;
        if (!sourceStillLends({ source: grant.source, allowance }, account, credit, now)) {
          return recorded;
        }
        if (grant.source.kind === "allowance" && allowance !== null) {
          this.#sql.exec(
            "UPDATE allowance_counts SET lent = lent - ? WHERE slot = ?",
            units,
            heldCountOf(account, allowance),
          );
        } else if (grant.source.kind === "credit") {
          // Clamped at 0, so a report that gives back units the grant no longer counts (as after
          // the move kept an older row) never makes it lend more than its amount.
          this.#sql.exec(
            "UPDATE organization_credit_grants SET lent = MAX(0, lent - ?) WHERE id = ?",
            units,
            grant.source.creditGrantId,
          );
        }
        return recorded;
      });
      // Armed on every report, not only one that gives units back, so a report repeated after
      // its first answer was lost also repeats an arming that may have failed.
      if (outcome.outcome === "recorded") await this.#armWake();
      return outcome;
    }

    async #registerWaiting(organizationId: string, project: ProjectScope): Promise<void> {
      const registered = this.ctx.storage.transactionSync(() => {
        this.#account(organizationId);
        if (this.#isPurged(project.workspaceId)) return false;
        this.#sql.exec(
          `INSERT INTO budget_waiting (project_id, workspace_id, seq)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM budget_waiting))
           ON CONFLICT (project_id) DO UPDATE SET seq = excluded.seq`,
          project.projectId,
          project.workspaceId,
        );
        return true;
      });
      if (registered) await this.#armWake();
    }

    async #pushAllowance(
      organizationId: string,
      push: AllowancePush,
    ): Promise<AllowancePushOutcome> {
      assertAllowancePush(push);
      const outcome = this.ctx.storage.transactionSync((): AllowancePushOutcome => {
        const result = applyAllowancePush(
          this.#account(organizationId),
          push,
          this.#deps.clock.now(),
        );
        if (result.outcome === "unchanged") return { outcome: "applied" };
        this.#saveAccount(result.account);
        if (result.outcome === "refused") return { outcome: "refused", reason: result.reason };
        return { outcome: "applied" };
      });
      // Armed on a repeated push too, in case the first push's arming failed after its write.
      await this.#armWake();
      return outcome;
    }

    async #pushCreditGrant(
      organizationId: string,
      push: CreditGrantPush,
    ): Promise<{ applied: boolean }> {
      assertCreditGrantPush(push);
      const applied = this.ctx.storage.transactionSync(() => {
        this.#account(organizationId);
        const { rowsWritten } = this.#sql.exec(
          `INSERT INTO organization_credit_grants (id, amount, expires_at, lent)
           VALUES (?, ?, ?, 0) ON CONFLICT (id) DO NOTHING`,
          push.creditGrantId,
          push.amount,
          push.expiresAt,
        );
        return rowsWritten > 0;
      });
      await this.#armWake();
      return { applied };
    }

    /**
     * Lowers the grant's amount to the cap, never raising it (ADR 0063, amendment of 2026-12-09).
     * `lent` is kept, so no unit already lent is reclaimed, and the grant lends again only once
     * what is lent of it falls below the cap. Nothing it does frees a unit, so it arms no wake.
     */
    #capCreditGrant(
      organizationId: string,
      cap: CreditGrantCap,
    ): { applied: boolean; withdrawn: number } {
      assertCreditGrantCap(cap);
      return this.ctx.storage.transactionSync(() => {
        this.#account(organizationId);
        const [held] = this.#sql
          .exec<{ amount: number; lent: number }>(
            "SELECT amount, lent FROM organization_credit_grants WHERE id = ?",
            cap.creditGrantId,
          )
          .toArray();
        if (held === undefined) return { applied: false, withdrawn: 0 };
        this.#sql.exec(
          "UPDATE organization_credit_grants SET amount = MIN(amount, ?) WHERE id = ?",
          cap.amount,
          cap.creditGrantId,
        );
        return {
          applied: true,
          withdrawn: Math.max(0, held.amount - Math.max(cap.amount, held.lent)),
        };
      });
    }

    #balance(organizationId: string): BudgetBalance {
      return this.ctx.storage.transactionSync(() => {
        const account = this.#account(organizationId);
        const now = this.#deps.clock.now();
        const current = account.current;
        const creditsLeft = this.#unexpiredCredits(now).reduce(
          (sum, credit) => sum + creditLeft(credit, now),
          0,
        );
        return {
          allowance:
            current === null
              ? null
              : {
                  source: current.source,
                  emails: current.emails,
                  start: current.start,
                  end: current.end,
                  version: account.version,
                  left: allowanceLeft(account, now),
                },
          credits: { left: creditsLeft },
        };
      });
    }

    /**
     * Removes the workspace's share and leaves its tombstone (ADR 0064, ADR 0068): its waiting
     * entries go, and its leases' reports are no longer taken, so the units its projects took
     * stay counted. The organization's credit grants stay, for its other workspaces.
     */
    async #purgeWorkspace(organizationId: string, workspaceId: string): Promise<void> {
      this.ctx.storage.transactionSync(() => {
        this.#account(organizationId);
        if (this.#isPurged(workspaceId)) return;
        this.#sql.exec("DELETE FROM budget_waiting WHERE workspace_id = ?", workspaceId);
        this.#sql.exec(
          "INSERT INTO purged_workspaces (workspace_id, purged_at) VALUES (?, ?)",
          workspaceId,
          this.#deps.clock.now(),
        );
      });
      await this.#armWake();
    }

    /**
     * Deletes an object of the earlier per-workspace build (ADR 0068's rollout): one never bound
     * to an organization, and, if it holds that build's account, bound to this workspace.
     */
    async #retire(workspaceId: string): Promise<void> {
      if (this.#accountRow() !== undefined) {
        throw new Error("an organization's budget store is never retired");
      }
      const legacy = this.#sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'budget_account'",
        )
        .toArray();
      if (legacy.length > 0) {
        const bound = this.#sql
          .exec<{ workspace_id: string }>("SELECT workspace_id FROM budget_account")
          .toArray()[0];
        if (bound !== undefined && bound.workspace_id !== workspaceId) {
          throw new Error("workspace does not match this budget store");
        }
      }
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.#retired = true;
    }

    /**
     * Wakes each waiting project that can send now, else waits for the allowance's start or the
     * next push. A project whose wake fails stays registered; the others are not woken again. A
     * project that registered again during the wake stays registered. Whatever can still be woken
     * after a wake is tried no sooner than `BUDGET_WAKE_RETRY_MS` later, so the alarm never fires
     * back to back.
     */
    override async alarm(): Promise<void> {
      if (this.#retired) return;
      const row = this.#accountRow();
      if (row === undefined) return;
      const now = this.#deps.clock.now();
      const account = this.#account(row.organization_id);
      const waiting = this.#waiting();
      if (waiting.length === 0) return;
      const due = canWakeNow(account, this.#hasCreditUnits(now), now) ? waiting : [];
      if (due.length === 0) {
        const wakeAt = this.#wakeAt(account, waiting, now);
        if (wakeAt !== null) await this.ctx.storage.setAlarm(wakeAt);
        return;
      }
      const woken: WaitingRow[] = [];
      for (const entry of due) {
        // A purge during the wake removes its workspace's entries: they are not woken.
        if (this.#isPurged(entry.workspace_id)) continue;
        try {
          await this.#deps.wakeWaitingProject({
            workspaceId: entry.workspace_id,
            projectId: entry.project_id,
          });
          woken.push(entry);
        } catch (error) {
          reportError("wake", error);
        }
      }
      this.ctx.storage.transactionSync(() => {
        for (const entry of woken) {
          this.#sql.exec(
            "DELETE FROM budget_waiting WHERE project_id = ? AND seq = ?",
            entry.project_id,
            entry.seq,
          );
        }
      });
      const after = this.#deps.clock.now();
      const next = this.#wakeAt(this.#account(row.organization_id), this.#waiting(), after);
      if (next !== null)
        await this.ctx.storage.setAlarm(Math.max(next, after + BUDGET_WAKE_RETRY_MS));
    }
  };
}

async function unwrapCallOutcome<T>(call: Promise<WorkspaceBudgetCallOutcome<T>>): Promise<T> {
  const outcome = await call;
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.output;
}

/** The organization a workspace belongs to, from the control plane; null when it has none. */
export type OrganizationOfWorkspace = (workspaceId: string) => Promise<string | null>;

/**
 * Both ports over the budget objects, one per organization, named after it (ADR 0068). A call
 * addressed by workspace or by a project's scope finds the workspace's organization first,
 * caching each link found for the isolate's life (a link does not change until moving a
 * workspace exists); a link not found is looked up again next time. Without a link, a lease
 * request throws, so nothing is lent and the caller retries; a purge has nothing to remove. The
 * allowance and credit grants are pushed to the organization directly.
 */
export function createDurableObjectWorkspaceBudget(
  namespace: DurableObjectNamespace,
  organizationOf: OrganizationOfWorkspace,
): WorkspaceBudget & WorkspaceBudgetControl {
  const stub = (organizationId: string) => {
    assertOrganizationId(organizationId);
    return namespace.get(
      namespace.idFromName(organizationId),
    ) as unknown as WorkspaceBudgetDurableObjectRpc;
  };
  const links = new Map<string, string>();
  const linkOf = async (workspaceId: string): Promise<string | null> => {
    const cached = links.get(workspaceId);
    if (cached !== undefined) return cached;
    const found = await organizationOf(workspaceId);
    if (found !== null) links.set(workspaceId, found);
    return found;
  };
  const organizationOfOrThrow = async (workspaceId: string): Promise<string> => {
    const found = await linkOf(workspaceId);
    if (found === null) throw new Error("the workspace has no organization");
    return found;
  };
  return {
    async requestLease(project, key) {
      const org = await organizationOfOrThrow(project.workspaceId);
      return unwrapCallOutcome(stub(org).requestLease(org, project, key));
    },
    async reportLease(project, grantId, consumed) {
      const org = await organizationOfOrThrow(project.workspaceId);
      return unwrapCallOutcome(stub(org).reportLease(org, project, grantId, consumed));
    },
    async registerWaiting(project) {
      const org = await organizationOfOrThrow(project.workspaceId);
      return unwrapCallOutcome(stub(org).registerWaiting(org, project));
    },
    pushAllowance: async (organizationId, push) =>
      unwrapCallOutcome(stub(organizationId).pushAllowance(organizationId, push)),
    pushCreditGrant: async (organizationId, push) =>
      unwrapCallOutcome(stub(organizationId).pushCreditGrant(organizationId, push)),
    capCreditGrant: async (organizationId, cap) =>
      unwrapCallOutcome(stub(organizationId).capCreditGrant(organizationId, cap)),
    balance: async (organizationId) =>
      unwrapCallOutcome(stub(organizationId).balance(organizationId)),
    async purge(workspaceId) {
      const org = await linkOf(workspaceId);
      if (org === null) return;
      await unwrapCallOutcome(stub(org).purgeWorkspace(org, workspaceId));
    },
  };
}

/**
 * Retires the objects of the earlier per-workspace build, each named after a workspace (ADR 0068's
 * rollout, on the test environment that ran that build), for the workspaces given: deletes what
 * each holds. An object that never existed is created empty and deleted at once.
 */
export async function retireWorkspaceBudgetObjects(
  namespace: DurableObjectNamespace,
  workspaceIds: readonly string[],
): Promise<{ retired: string[]; failed: string[] }> {
  const retired: string[] = [];
  const failed: string[] = [];
  for (const workspaceId of workspaceIds) {
    const object = namespace.get(
      namespace.idFromName(workspaceId),
    ) as unknown as WorkspaceBudgetDurableObjectRpc;
    try {
      await unwrapCallOutcome(object.retireWorkspaceObject(workspaceId));
      retired.push(workspaceId);
    } catch (error) {
      logError(
        `the per-workspace budget object of workspace ${workspaceId} was not retired`,
        error,
      );
      failed.push(workspaceId);
    }
  }
  return { retired, failed };
}
