// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PostgresSession } from "../src/index";
import {
  parityDifferences,
  postgresSchemaFacts,
  sqliteSchemaFacts,
  type ParityRules,
} from "./schema-facts";

/** D1's control-plane migrations, which the Workers apply with wrangler. */
const D1_MIGRATIONS = new URL("../../cloudflare/migrations/control/", import.meta.url);

/**
 * The tables, columns, and indexes of D1's control schema that only cloud mode uses (ADR 0079,
 * decision 5), so the `control` schema leaves them out. Reviewed: each is read or written only by
 * a store that is not built on Postgres (decision 14: `BudgetSourceStore`, `CreditGrantStore`,
 * `CreditCheckoutStore`, `OrganizationBillingStore`, `NoWorkspaceMailStore`, and
 * `WorkspaceBudget`), or only on a path that runs in cloud mode; and by D1's `WorkspacePurgeStore`, which deletes their rows of a
 * workspace or clears a deleted member in them. Its Postgres twin skips these tables. An entry D1
 * no longer has fails the test, so the list cannot go stale.
 */
export const CLOUD_MODE_ONLY = {
  tables: [
    // Credits and their sales (ADR 0063, ADR 0068), with 0035_credit_grant_voids's columns.
    "credit_grants",
    "credit_checkouts",
    // Subscriptions and their billing (ADR 0068).
    "organization_subscriptions",
    "subscription_prices",
    "subscription_invoices",
    "subscription_checkouts",
    "subscription_upgrade_quotes",
    "organization_billing_history",
    // The allowance's audit trails: the organization's, and the workspace's, unread since 0017.
    "organization_allowance_changes",
    "workspace_allowance_changes",
  ],
  /** Indexes on the columns below, dropped before them. */
  indexes: ["organizations_by_allowance_push_due"],
  columns: [
    // The send budget's allowance and its push (ADR 0063, ADR 0068).
    "organizations.email_allowance",
    "organizations.email_allowance_version",
    "organizations.allowance_push_version",
    "organizations.allowance_push_due_at",
    "workspaces.email_allowance",
    "workspaces.email_allowance_version",
    // When the organization was first paid for (ADR 0068).
    "organizations.first_paid_at",
    // The mail that a subscription continues with no open workspace: billing mail only.
    "organizations.no_workspace_mailed_at",
  ],
};

const TIMESTAMPTZ = { type: "timestamp with time zone" };
const TIMESTAMPTZ_NOW = { type: "timestamp with time zone", default: "CURRENT_TIMESTAMP" };
const BOOLEAN = { type: "boolean" };
const JSONB = { type: "jsonb" };
const INTEGER = { type: "integer" };

/**
 * The control schema's rules. Better Auth's columns are declared one by one (ADR 0079,
 * decision 6): the types and defaults Better Auth's getMigrations generates for `postgres`
 * (better-auth 1.7.25), where D1 has `date`, `integer` for booleans and numbers, and `text` for
 * JSON. The two defaults below are D1's SQLite functions written for Postgres.
 */
export const CONTROL_RULES: ParityRules = {
  seqTables: [],
  equivalentDefaults: {
    "sending_domains.id": {
      sqlite: "('sdm_' || lower(hex(randomblob(16))))",
      postgres:
        "('sdm_'::text || substr(encode(sha256((((gen_random_uuid())::text || (gen_random_uuid())::text))::bytea), 'hex'::text), 1, 32))",
    },
    "sending_domains.created_at": {
      sqlite: "(unixepoch() * 1000)",
      postgres: "((floor(EXTRACT(epoch FROM statement_timestamp())))::bigint * 1000)",
    },
    "sending_domains.updated_at": {
      sqlite: "(unixepoch() * 1000)",
      postgres: "((floor(EXTRACT(epoch FROM statement_timestamp())))::bigint * 1000)",
    },
  },
  declaredColumns: {
    "users.email_verified": BOOLEAN,
    "users.created_at": TIMESTAMPTZ_NOW,
    "users.updated_at": TIMESTAMPTZ_NOW,
    "sessions.expires_at": TIMESTAMPTZ,
    "sessions.created_at": TIMESTAMPTZ_NOW,
    "sessions.updated_at": TIMESTAMPTZ,
    "accounts.access_token_expires_at": TIMESTAMPTZ,
    "accounts.refresh_token_expires_at": TIMESTAMPTZ,
    "accounts.created_at": TIMESTAMPTZ_NOW,
    "accounts.updated_at": TIMESTAMPTZ,
    "verifications.expires_at": TIMESTAMPTZ,
    "verifications.created_at": TIMESTAMPTZ_NOW,
    "verifications.updated_at": TIMESTAMPTZ_NOW,
    "oauth_clients.disabled": BOOLEAN,
    "oauth_clients.skip_consent": BOOLEAN,
    "oauth_clients.enable_end_session": BOOLEAN,
    "oauth_clients.scopes": JSONB,
    "oauth_clients.client_credentials_scopes": JSONB,
    "oauth_clients.created_at": TIMESTAMPTZ,
    "oauth_clients.updated_at": TIMESTAMPTZ,
    "oauth_clients.contacts": JSONB,
    "oauth_clients.redirect_uris": JSONB,
    "oauth_clients.post_logout_redirect_uris": JSONB,
    "oauth_clients.backchannel_logout_session_required": BOOLEAN,
    "oauth_clients.grant_types": JSONB,
    "oauth_clients.response_types": JSONB,
    "oauth_clients.require_pkce": BOOLEAN,
    "oauth_clients.dpop_bound_access_tokens": BOOLEAN,
    "oauth_clients.metadata": JSONB,
    "oauth_resources.access_token_ttl": INTEGER,
    "oauth_resources.refresh_token_ttl": INTEGER,
    "oauth_resources.allowed_scopes": JSONB,
    "oauth_resources.custom_claims": JSONB,
    "oauth_resources.dpop_bound_access_tokens_required": BOOLEAN,
    "oauth_resources.disabled": BOOLEAN,
    "oauth_resources.created_at": TIMESTAMPTZ,
    "oauth_resources.updated_at": TIMESTAMPTZ,
    "oauth_resources.policy_version": INTEGER,
    "oauth_resources.metadata": JSONB,
    "oauth_client_resources.metadata": JSONB,
    "oauth_client_resources.created_at": TIMESTAMPTZ,
    "oauth_refresh_tokens.resources": JSONB,
    "oauth_refresh_tokens.requested_user_info_claims": JSONB,
    "oauth_refresh_tokens.expires_at": TIMESTAMPTZ,
    "oauth_refresh_tokens.created_at": TIMESTAMPTZ,
    "oauth_refresh_tokens.revoked": TIMESTAMPTZ,
    "oauth_refresh_tokens.rotated_at": TIMESTAMPTZ,
    "oauth_refresh_tokens.rotation_replay_expires_at": TIMESTAMPTZ,
    "oauth_refresh_tokens.auth_time": TIMESTAMPTZ,
    "oauth_refresh_tokens.confirmation": JSONB,
    "oauth_refresh_tokens.scopes": JSONB,
    "oauth_access_tokens.resources": JSONB,
    "oauth_access_tokens.requested_user_info_claims": JSONB,
    "oauth_access_tokens.expires_at": TIMESTAMPTZ,
    "oauth_access_tokens.created_at": TIMESTAMPTZ,
    "oauth_access_tokens.revoked": TIMESTAMPTZ,
    "oauth_access_tokens.confirmation": JSONB,
    "oauth_access_tokens.scopes": JSONB,
    "oauth_consents.resources": JSONB,
    "oauth_consents.requested_user_info_claims": JSONB,
    "oauth_consents.scopes": JSONB,
    "oauth_consents.created_at": TIMESTAMPTZ,
    "oauth_consents.updated_at": TIMESTAMPTZ,
    "oauth_client_assertions.expires_at": TIMESTAMPTZ,
  },
};

/** A database whose `control` schema the baseline built, with the owner's session. */
export interface ControlSchemaDatabase {
  /** The migration owner's session. */
  readonly owner: PostgresSession;
  close(): Promise<void>;
}

/**
 * The control schema-parity test (ADR 0079, decision 9) on the PGlite tier and on a real Postgres
 * alike: the `control` schema against D1's control migrations, without cloud mode's tables and
 * columns.
 */
export function describeControlSchemaParity(open: () => Promise<ControlSchemaDatabase>): void {
  describe("the control schema on Postgres", () => {
    let database: ControlSchemaDatabase;
    let d1: string[];
    beforeAll(async () => {
      database = await open();
      d1 = d1Facts();
    });
    afterAll(() => database.close());

    const postgres = () => postgresSchemaFacts(database.owner, "control", CONTROL_RULES);
    // Each change is undone, so the cases share one database.
    const changed = async (statements: string[]): Promise<string[]> => {
      await database.owner.query("BEGIN");
      try {
        for (const statement of statements) await database.owner.query(statement);
        return parityDifferences(d1, await postgres());
      } finally {
        await database.owner.query("ROLLBACK");
      }
    };

    it("matches D1's control schema at its current version, without cloud mode's", async () => {
      expect(d1.length).toBeGreaterThan(300);
      expect(parityDifferences(d1, await postgres())).toEqual([]);
    });

    it("fails when a D1 migration lands without its Postgres twin", async () => {
      expect(
        parityDifferences(
          d1Facts({ extra: ["ALTER TABLE workspaces ADD COLUMN note TEXT"] }),
          await postgres(),
        ),
      ).toEqual(["only on SQLite: column workspaces.note text null default none"]);
      // D1 before 0033_drop_approvers: Postgres has a migration D1 lacks.
      expect(parityDifferences(d1Facts({ through: "0032" }), await postgres())).toEqual(
        expect.arrayContaining(["only on SQLite: table approvers"]),
      );
    });

    it("fails when a migration lands on Postgres only", async () => {
      expect(
        await changed(["CREATE INDEX workspaces_closed ON control.workspaces (closed_at)"]),
      ).toEqual(["only on Postgres: index workspaces_closed on workspaces (closed_at)"]);
      expect(
        await changed(["ALTER TABLE control.organizations ADD COLUMN email_allowance BIGINT"]),
      ).toEqual([
        "only on Postgres: column organizations.email_allowance integer null default none",
      ]);
    });

    it("fails a Better Auth column that is not of its declared type or default", async () => {
      expect(
        await changed([
          "ALTER TABLE control.sessions ALTER COLUMN expires_at TYPE BIGINT USING 0",
          "ALTER TABLE control.users ALTER COLUMN created_at DROP DEFAULT",
        ]),
      ).toEqual([
        "only on SQLite: column sessions.expires_at declared timestamp with time zone not null default none",
        "only on SQLite: column users.created_at declared timestamp with time zone not null default <declared CURRENT_TIMESTAMP>",
        "only on Postgres: column sessions.expires_at integer not null default none",
        "only on Postgres: column users.created_at declared timestamp with time zone not null default none",
      ]);
    });

    it("fails on a default that is not D1's", async () => {
      expect(
        await changed([
          "ALTER TABLE control.sending_domains ALTER COLUMN updated_at SET DEFAULT 0",
        ]),
      ).toEqual([
        "only on SQLite: column sending_domains.updated_at integer not null default <the declared sending_domains.updated_at>",
        "only on Postgres: column sending_domains.updated_at integer not null default 0",
      ]);
    });

    it("fails a cloud-mode exclusion that D1 no longer has", () => {
      expect(() => d1Facts({ exclusions: { ...CLOUD_MODE_ONLY, tables: ["budgets"] } })).toThrow(
        /budgets/,
      );
      expect(() =>
        d1Facts({ exclusions: { ...CLOUD_MODE_ONLY, columns: ["workspaces.budget"] } }),
      ).toThrow(/budget/);
    });
  });
}

/**
 * The facts of D1's control schema, built by its migrations (those numbered up to `through`, and
 * then `extra`) on node:sqlite, after dropping what cloud mode alone uses.
 */
export function d1Facts(
  options: {
    through?: string;
    extra?: readonly string[];
    exclusions?: typeof CLOUD_MODE_ONLY;
  } = {},
): string[] {
  const { through, extra = [], exclusions = CLOUD_MODE_ONLY } = options;
  const sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try {
    const files = readdirSync(D1_MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .filter((file) => through === undefined || file.slice(0, 4) <= through);
    for (const file of files) sqlite.exec(readFileSync(new URL(file, D1_MIGRATIONS), "utf8"));
    for (const statement of extra) sqlite.exec(statement);
    // A DROP of something D1 does not have throws, naming it.
    for (const table of exclusions.tables) sqlite.exec(`DROP TABLE ${table}`);
    for (const index of exclusions.indexes) sqlite.exec(`DROP INDEX ${index}`);
    for (const column of exclusions.columns) {
      const [table, name] = column.split(".") as [string, string];
      sqlite.exec(`ALTER TABLE ${table} DROP COLUMN ${name}`);
    }
    return sqliteSchemaFacts(
      (query) => sqlite.prepare(query).all() as Record<string, unknown>[],
      CONTROL_RULES,
    );
  } finally {
    sqlite.close();
  }
}
