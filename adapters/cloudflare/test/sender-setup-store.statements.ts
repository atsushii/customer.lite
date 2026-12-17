// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by sender-setup-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14
// moved it to shared statements (P7): the SQL, exactly as sent, and the values bound to it, and
// what the store answered. It stays as a pin: a change to the SQL the store sends fails that test,
// and a deliberate one re-records this file in its own pull request. Do not edit by hand.

/** What the SenderSetupStore answered, in the order of the test's calls. */
export const SENDER_SETUP_STORE_OUTCOMES: unknown[] = [
  {
    version: 0,
    providerTenant: null,
    providerRegion: null,
    verifiedDomains: ["own.srec.test"],
    workspaceState: "open",
  },
  null,
  [
    {
      workspaceId: "wsp_srec_a",
      projectId: "prj_srec_a1",
    },
    {
      workspaceId: "wsp_srec_a",
      projectId: "prj_srec_a2",
    },
  ],
  [],
  ["wsp_srec_a", "wsp_srec_b", "wsp_srec_gone"],
  "written",
  "written",
  "written",
  "written",
  "conflict",
  "conflict",
  "conflict",
  "not_found",
  {
    version: 4,
    providerTenant: null,
    providerRegion: "eu-west-1",
    verifiedDomains: ["mail.acme.test", "other.acme.test", "own.srec.test"],
    workspaceState: "open",
  },
  true,
  true,
  false,
  "written",
  "region_not_allowed",
  "written",
  "written",
  "written",
  "not_found",
  "assigned",
  "assigned",
  false,
  {
    closedAt: 5000,
    name: "Beta",
  },
  {
    closedAt: 5000,
    name: "Beta",
  },
  null,
  {
    version: 5,
    providerTenant: null,
    providerRegion: "us-east-1",
    verifiedDomains: ["srec.test"],
    workspaceState: "closed",
  },
  true,
  false,
  "released",
  false,
  "released",
  true,
  "reopened",
  "not_found",
  {
    closedAt: 7000,
    name: "Gone",
  },
  "purge started",
  "purge_started",
  "purge_started",
  "purge_started",
  "written",
  {
    version: 4,
    providerTenant: null,
    providerRegion: "eu-west-1",
    verifiedDomains: [],
    workspaceState: "closed",
  },
];

/** The calls the SenderSetupStore made on the binding, in order. */
export const SENDER_SETUP_STORE_STATEMENTS: SentCall[] = [
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant, provider_region, sender_version, closed_at\n             FROM workspaces WHERE id = ?",
        params: ["wsp_srec_a"],
      },
      {
        sql: "SELECT domain FROM sending_domains WHERE workspace_id = ? AND status = 'verified'\n             ORDER BY domain",
        params: ["wsp_srec_a"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant, provider_region, sender_version, closed_at\n             FROM workspaces WHERE id = ?",
        params: ["wsp_srec_none"],
      },
      {
        sql: "SELECT domain FROM sending_domains WHERE workspace_id = ? AND status = 'verified'\n             ORDER BY domain",
        params: ["wsp_srec_none"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT id FROM projects WHERE workspace_id = ? ORDER BY id",
        params: ["wsp_srec_a"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT id FROM projects WHERE workspace_id = ? ORDER BY id",
        params: ["wsp_srec_none"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT id FROM workspaces ORDER BY id",
        params: [],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: ["eu-west-1", "wsp_srec_a", "mail.acme.test", null, null, '["acme.test","test"]'],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_1",
          "wsp_srec_a",
          "mail.acme.test",
          "pending_dns",
          1001,
          '["acme.test","test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: [null, "wsp_srec_a", "mail.acme.test", null, null, '["acme.test","test"]'],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_2",
          "wsp_srec_a",
          "mail.acme.test",
          "verified",
          1002,
          '["acme.test","test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: ["eu-west-1", "wsp_srec_a", "mail.acme.test", null, null, '["acme.test","test"]'],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_3",
          "wsp_srec_a",
          "mail.acme.test",
          "verified",
          1003,
          '["acme.test","test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: ["eu-west-1", "wsp_srec_a", "other.acme.test", null, null, '["acme.test","test"]'],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_4",
          "wsp_srec_a",
          "other.acme.test",
          "verified",
          1004,
          '["acme.test","test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: ["eu-west-1", "wsp_srec_a", "own.srec.test", null, null, '["srec.test","test"]'],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_5",
          "wsp_srec_a",
          "own.srec.test",
          "verified",
          1005,
          '["srec.test","test"]',
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_a"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: ["eu-west-1", "wsp_srec_a", "held.srec.test", null, null, '["srec.test","test"]'],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_6",
          "wsp_srec_a",
          "held.srec.test",
          "verified",
          1006,
          '["srec.test","test"]',
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_a"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: ["eu-west-1", "wsp_srec_a", "sub.srec.test", null, null, '["srec.test","test"]'],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_7",
          "wsp_srec_a",
          "sub.srec.test",
          "verified",
          1007,
          '["srec.test","test"]',
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_a"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: [
          "eu-west-1",
          "wsp_srec_none",
          "mail.none.test",
          null,
          null,
          '["none.test","test"]',
        ],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_8",
          "wsp_srec_none",
          "mail.none.test",
          "verified",
          1008,
          '["none.test","test"]',
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_none"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant, provider_region, sender_version, closed_at\n             FROM workspaces WHERE id = ?",
        params: ["wsp_srec_a"],
      },
      {
        sql: "SELECT domain FROM sending_domains WHERE workspace_id = ? AND status = 'verified'\n             ORDER BY domain",
        params: ["wsp_srec_a"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n           provider_region = COALESCE(provider_region, ?) WHERE id = ?",
        params: ["ap-southeast-2", "wsp_srec_a"],
      },
      {
        sql: "DELETE FROM sending_domains\n             WHERE workspace_id = ? AND domain = ? AND managed_by = 'operator'",
        params: ["wsp_srec_a", "other.acme.test"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n           provider_region = COALESCE(provider_region, ?) WHERE id = ?",
        params: [null, "wsp_srec_a"],
      },
      {
        sql: "DELETE FROM sending_domains\n             WHERE workspace_id = ? AND domain = ? AND managed_by = 'operator'",
        params: ["wsp_srec_a", "own.srec.test"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n           provider_region = COALESCE(provider_region, ?) WHERE id = ?",
        params: [null, "wsp_srec_none"],
      },
      {
        sql: "DELETE FROM sending_domains\n             WHERE workspace_id = ? AND domain = ? AND managed_by = 'operator'",
        params: ["wsp_srec_none", "mail.none.test"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: ["tenant_b", null, "eu-west-1", "wsp_srec_b", '["eu-west-1","ap-southeast-2"]'],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: [
          "tenant_b2",
          "us-east-1",
          "eu-west-1",
          "wsp_srec_b",
          '["eu-west-1","ap-southeast-2"]',
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: [
          "tenant_b3",
          "ap-southeast-2",
          "eu-west-1",
          "wsp_srec_b",
          '["eu-west-1","ap-southeast-2"]',
        ],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: [null, "us-east-1", "eu-west-1", "wsp_srec_b", '["eu-west-1","ap-southeast-2"]'],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: ["tenant_g", null, null, "wsp_srec_gone", null],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: ["tenant_n", null, "eu-west-1", "wsp_srec_none", '["eu-west-1","ap-southeast-2"]'],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_none"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_region = ?, sender_version = sender_version + 1\n           WHERE id = ? AND provider_region IS NULL",
        params: ["eu-west-1", "wsp_srec_gone"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_region = ?, sender_version = sender_version + 1\n           WHERE id = ? AND provider_region IS NULL",
        params: ["ap-southeast-2", "wsp_srec_gone"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closure_mailed_at = closed_at\n           WHERE id = ? AND closed_at IS NOT NULL AND closure_mailed_at IS NULL",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET closed_at = COALESCE(closed_at, ?),\n               sender_version = sender_version + 1 WHERE id = ?",
        params: [5000, "wsp_srec_b"],
      },
      {
        sql: "SELECT closed_at, name FROM workspaces WHERE id = ?",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET closed_at = COALESCE(closed_at, ?),\n               sender_version = sender_version + 1 WHERE id = ?",
        params: [6000, "wsp_srec_b"],
      },
      {
        sql: "SELECT closed_at, name FROM workspaces WHERE id = ?",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET closed_at = COALESCE(closed_at, ?),\n               sender_version = sender_version + 1 WHERE id = ?",
        params: [5000, "wsp_srec_none"],
      },
      {
        sql: "SELECT closed_at, name FROM workspaces WHERE id = ?",
        params: ["wsp_srec_none"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant, provider_region, sender_version, closed_at\n             FROM workspaces WHERE id = ?",
        params: ["wsp_srec_b"],
      },
      {
        sql: "SELECT domain FROM sending_domains WHERE workspace_id = ? AND status = 'verified'\n             ORDER BY domain",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closure_mailed_at = closed_at\n           WHERE id = ? AND closed_at IS NOT NULL AND closure_mailed_at IS NULL",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closure_mailed_at = closed_at\n           WHERE id = ? AND closed_at IS NOT NULL AND closure_mailed_at IS NULL",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closure_mailed_at = NULL\n           WHERE id = ?1 AND closed_at = ?2 AND closure_mailed_at = ?2",
        params: ["wsp_srec_b", 6000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closure_mailed_at = closed_at\n           WHERE id = ? AND closed_at IS NOT NULL AND closure_mailed_at IS NULL",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closure_mailed_at = NULL\n           WHERE id = ?1 AND closed_at = ?2 AND closure_mailed_at = ?2",
        params: ["wsp_srec_b", 5000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closure_mailed_at = closed_at\n           WHERE id = ? AND closed_at IS NOT NULL AND closure_mailed_at IS NULL",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closed_at = NULL, closure_mailed_at = NULL,\n             sender_version = sender_version + 1\n           WHERE id = ? AND purge_started_at IS NULL",
        params: ["wsp_srec_b"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closed_at = NULL, closure_mailed_at = NULL,\n             sender_version = sender_version + 1\n           WHERE id = ? AND purge_started_at IS NULL",
        params: ["wsp_srec_none"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT 1 FROM workspaces WHERE id = ?",
        params: ["wsp_srec_none"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET closed_at = COALESCE(closed_at, ?),\n               sender_version = sender_version + 1 WHERE id = ?",
        params: [7000, "wsp_srec_gone"],
      },
      {
        sql: "SELECT closed_at, name FROM workspaces WHERE id = ?",
        params: ["wsp_srec_gone"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET closed_at = NULL, closure_mailed_at = NULL,\n             sender_version = sender_version + 1\n           WHERE id = ? AND purge_started_at IS NULL",
        params: ["wsp_srec_gone"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT 1 FROM workspaces WHERE id = ?",
        params: ["wsp_srec_gone"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "UPDATE workspaces SET sender_version = sender_version + 1,\n               provider_region = COALESCE(provider_region, ?1) WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))",
        params: [
          "eu-west-1",
          "wsp_srec_gone",
          "mail.gone.test",
          null,
          null,
          '["gone.test","test"]',
        ],
      },
      {
        sql: "INSERT INTO sending_domains\n               (id, workspace_id, domain, status, managed_by, verified_at, created_at, updated_at)\n             SELECT ?1, id, ?3, ?4, 'operator', CASE WHEN ?4 = 'verified' THEN ?5 END, ?5, ?5\n             FROM workspaces WHERE id = ?2 AND purge_started_at IS NULL AND NOT EXISTS (\n        SELECT 1 FROM sending_domains s WHERE s.managed_by = 'runtime' AND (\n          (s.workspace_id = ?2 AND s.domain = ?3)\n          OR (s.workspace_id <> ?2 AND (\n            (s.domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.mail_from_domain = ?3 AND s.status IN ('provisioning', 'pending_dns', 'verified', 'removing'))\n            OR (s.domain IN (SELECT value FROM json_each(?6)) AND s.status = 'verified')))))\n             ON CONFLICT (workspace_id, domain) DO UPDATE SET\n               status = excluded.status,\n               verified_at = CASE WHEN excluded.status = 'verified'\n                 THEN COALESCE(sending_domains.verified_at, excluded.verified_at) END,\n               updated_at = excluded.updated_at\n             WHERE sending_domains.managed_by = 'operator'",
        params: [
          "sdm_srec_9",
          "wsp_srec_gone",
          "mail.gone.test",
          "verified",
          1009,
          '["gone.test","test"]',
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_gone"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: ["tenant_g2", null, null, "wsp_srec_gone", null],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT purge_started_at FROM workspaces WHERE id = ?",
        params: ["wsp_srec_gone"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE workspaces SET provider_tenant = ?1,\n             provider_region = COALESCE(?2, provider_region, ?3),\n             sender_version = sender_version + 1\n           WHERE id = ?4 AND (?1 IS NULL OR purge_started_at IS NULL)\n             AND (?1 IS NULL OR ?5 IS NULL\n               OR COALESCE(?2, provider_region, ?3) IN (SELECT value FROM json_each(?5)))",
        params: [null, null, null, "wsp_srec_gone", null],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "SELECT provider_tenant, provider_region, sender_version, closed_at\n             FROM workspaces WHERE id = ?",
        params: ["wsp_srec_gone"],
      },
      {
        sql: "SELECT domain FROM sending_domains WHERE workspace_id = ? AND status = 'verified'\n             ORDER BY domain",
        params: ["wsp_srec_gone"],
      },
    ],
  },
];
