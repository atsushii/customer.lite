// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by workspace-purge-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14
// moved it to shared statements (P7): the SQL, exactly as sent, and the values bound to it, and
// what the store answered. It stays as a pin: a change to the SQL the store sends fails that test,
// and a deliberate one re-records this file in its own pull request. Do not edit by hand.

/** What the WorkspacePurgeStore answered, in the order of the test's calls. */
export const WORKSPACE_PURGE_STORE_OUTCOMES: unknown[] = [
  {
    providerTenant: "tenant_prec",
    sendingDomains: ["pending.prec.test", "removing.prec.test", "verified.prec.test"],
  },
  {
    providerTenant: null,
    sendingDomains: [],
  },
  null,
  {
    outcome: "not_closed",
  },
  {
    outcome: "in_grace_period",
    closedAt: 1000,
  },
  {
    outcome: "not_found",
  },
  "refused: the workspace's purge has not started",
  {
    outcome: "started",
    purgeStartedAt: 3000,
  },
  {
    outcome: "started",
    purgeStartedAt: 3000,
  },
  "resolved",
  "resolved",
  "resolved",
  {
    outcome: "started",
    purgeStartedAt: 3000,
  },
  "resolved",
  null,
];

/** The calls the WorkspacePurgeStore made on the binding, in order. */
export const WORKSPACE_PURGE_STORE_STATEMENTS: SentCall[] = [
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant FROM workspaces WHERE id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "SELECT domain FROM sending_domains\n             WHERE workspace_id = ? AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')\n             ORDER BY domain",
        params: ["wsp_prec_closed"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant FROM workspaces WHERE id = ?",
        params: ["wsp_prec_open"],
      },
      {
        sql: "SELECT domain FROM sending_domains\n             WHERE workspace_id = ? AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')\n             ORDER BY domain",
        params: ["wsp_prec_open"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant FROM workspaces WHERE id = ?",
        params: ["wsp_prec_none"],
      },
      {
        sql: "SELECT domain FROM sending_domains\n             WHERE workspace_id = ? AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')\n             ORDER BY domain",
        params: ["wsp_prec_none"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE workspaces SET purge_started_at = COALESCE(purge_started_at, ?1)\n           WHERE id = ?2 AND closed_at IS NOT NULL\n             AND (purge_started_at IS NOT NULL OR closed_at <= ?3)\n           RETURNING purge_started_at",
        params: [2000, "wsp_prec_open", 2000],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT closed_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_open"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE workspaces SET purge_started_at = COALESCE(purge_started_at, ?1)\n           WHERE id = ?2 AND closed_at IS NOT NULL\n             AND (purge_started_at IS NOT NULL OR closed_at <= ?3)\n           RETURNING purge_started_at",
        params: [2000, "wsp_prec_closed", 999],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT closed_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_closed"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE workspaces SET purge_started_at = COALESCE(purge_started_at, ?1)\n           WHERE id = ?2 AND closed_at IS NOT NULL\n             AND (purge_started_at IS NOT NULL OR closed_at <= ?3)\n           RETURNING purge_started_at",
        params: [2000, "wsp_prec_none", 2000],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT closed_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_none"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "SELECT user_id FROM memberships WHERE workspace_id = ? ORDER BY user_id",
        params: ["wsp_prec_closed"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE workspaces SET purge_started_at = COALESCE(purge_started_at, ?1)\n           WHERE id = ?2 AND closed_at IS NOT NULL\n             AND (purge_started_at IS NOT NULL OR closed_at <= ?3)\n           RETURNING purge_started_at",
        params: [3000, "wsp_prec_closed", 1000],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE workspaces SET purge_started_at = COALESCE(purge_started_at, ?1)\n           WHERE id = ?2 AND closed_at IS NOT NULL\n             AND (purge_started_at IS NOT NULL OR closed_at <= ?3)\n           RETURNING purge_started_at",
        params: [4000, "wsp_prec_closed", 0],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_none"],
      },
      {
        sql: "SELECT user_id FROM memberships WHERE workspace_id = ? ORDER BY user_id",
        params: ["wsp_prec_none"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "SELECT user_id FROM memberships WHERE workspace_id = ? ORDER BY user_id",
        params: ["wsp_prec_closed"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "DELETE FROM oauth_access_tokens WHERE reference_id IN (SELECT id FROM mcp_grants WHERE workspace_id = ?)",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM oauth_refresh_tokens WHERE reference_id IN (SELECT id FROM mcp_grants WHERE workspace_id = ?)",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM oauth_consents WHERE reference_id IN (SELECT id FROM mcp_grants WHERE workspace_id = ?)",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM api_keys WHERE project_id IN (SELECT id FROM projects WHERE workspace_id = ?)",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM mcp_grants WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM provisioning_alerts WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM sending_domains WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM invitations WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM workspace_changes WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM workspace_allowance_changes WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM organization_workspaces WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM projects WHERE workspace_id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM workspaces WHERE id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "DELETE FROM mcp_grants WHERE mcp_grants.user_id IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = mcp_grants.user_id) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = mcp_grants.user_id)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
      {
        sql: "UPDATE api_keys SET created_by = NULL WHERE api_keys.created_by IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = api_keys.created_by) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = api_keys.created_by)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
      {
        sql: "UPDATE workspaces SET created_by = NULL WHERE workspaces.created_by IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = workspaces.created_by) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = workspaces.created_by)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
      {
        sql: "UPDATE invitations SET invited_by = NULL WHERE invitations.invited_by IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = invitations.invited_by) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = invitations.invited_by)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
      {
        sql: "UPDATE subscription_checkouts SET user_id = NULL WHERE subscription_checkouts.user_id IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = subscription_checkouts.user_id) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = subscription_checkouts.user_id)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
      {
        sql: "UPDATE subscription_upgrade_quotes SET user_id = NULL WHERE subscription_upgrade_quotes.user_id IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = subscription_upgrade_quotes.user_id) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = subscription_upgrade_quotes.user_id)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
      {
        sql: "UPDATE organization_billing_history SET user_id = NULL WHERE organization_billing_history.user_id IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = organization_billing_history.user_id) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = organization_billing_history.user_id)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
      {
        sql: "DELETE FROM users WHERE users.id IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM memberships k WHERE k.user_id = users.id) AND NOT EXISTS (SELECT 1 FROM organization_admins k WHERE k.user_id = users.id)",
        params: ['["usr_prec_leaver","usr_prec_shared"]'],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "SELECT user_id FROM memberships WHERE workspace_id = ? ORDER BY user_id",
        params: ["wsp_prec_closed"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE workspaces SET purge_started_at = COALESCE(purge_started_at, ?1)\n           WHERE id = ?2 AND closed_at IS NOT NULL\n             AND (purge_started_at IS NOT NULL OR closed_at <= ?3)\n           RETURNING purge_started_at",
        params: [3000, "wsp_prec_empty", 3000],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "SELECT user_id FROM memberships WHERE workspace_id = ? ORDER BY user_id",
        params: ["wsp_prec_empty"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "DELETE FROM oauth_access_tokens WHERE reference_id IN (SELECT id FROM mcp_grants WHERE workspace_id = ?)",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM oauth_refresh_tokens WHERE reference_id IN (SELECT id FROM mcp_grants WHERE workspace_id = ?)",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM oauth_consents WHERE reference_id IN (SELECT id FROM mcp_grants WHERE workspace_id = ?)",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM api_keys WHERE project_id IN (SELECT id FROM projects WHERE workspace_id = ?)",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM mcp_grants WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM provisioning_jobs WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM provisioning_alerts WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM sending_domains WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM invitations WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM workspace_changes WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM workspace_allowance_changes WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM organization_workspaces WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM projects WHERE workspace_id = ?",
        params: ["wsp_prec_empty"],
      },
      {
        sql: "DELETE FROM workspaces WHERE id = ?",
        params: ["wsp_prec_empty"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant FROM workspaces WHERE id = ?",
        params: ["wsp_prec_closed"],
      },
      {
        sql: "SELECT domain FROM sending_domains\n             WHERE workspace_id = ? AND status IN ('provisioning', 'pending_dns', 'verified', 'removing')\n             ORDER BY domain",
        params: ["wsp_prec_closed"],
      },
    ],
  },
];
