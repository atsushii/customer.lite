// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by control-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14
// moved it to shared statements (P4): the SQL, exactly as sent, and the values bound to it.
// It stays as a pin: a change to the SQL the store sends fails that test, and a deliberate one
// re-records this file in its own pull request. Do not edit by hand.

export const CONTROL_STORE_STATEMENTS: SentCall[] = [
  {
    call: "first",
    statements: [
      {
        sql: "SELECT k.id AS key_id, k.last_used_at, p.id, p.workspace_id\n           FROM api_keys k JOIN projects p ON p.id = k.project_id\n           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL\n           WHERE k.key_hash = ? AND k.revoked_at IS NULL",
        params: ["hash_crec"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT k.id AS key_id, k.last_used_at, p.id, p.workspace_id\n           FROM api_keys k JOIN projects p ON p.id = k.project_id\n           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL\n           WHERE k.key_hash = ? AND k.revoked_at IS NULL",
        params: ["hash_none"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE api_keys SET last_used_at = ?3\n           WHERE id = ?2 AND project_id = ?1 AND revoked_at IS NULL\n             AND (last_used_at IS NULL OR last_used_at <= ?4)",
        params: ["prj_crec", "key_crec", 2000, 1000],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT p.id, p.workspace_id FROM projects p\n           JOIN workspaces w ON w.id = p.workspace_id AND w.purge_started_at IS NULL\n           WHERE p.id = ?",
        params: ["prj_crec"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT p.id, p.workspace_id FROM projects p\n           JOIN workspaces w ON w.id = p.workspace_id AND w.purge_started_at IS NULL\n           WHERE p.id = ?",
        params: ["prj_crec_closed"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT p.id, p.workspace_id FROM projects p\n           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL\n           WHERE p.id = ?",
        params: ["prj_crec"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT p.id, p.workspace_id FROM projects p\n           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL\n           WHERE p.id = ?",
        params: ["prj_crec_closed"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT u.id, u.email FROM memberships m JOIN users u ON u.id = m.user_id\n         WHERE m.workspace_id = ? AND m.role = 'admin' AND u.email_verified = 1\n         ORDER BY m.created_at, m.user_id",
        params: ["wsp_crec"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT u.email FROM organization_admins a JOIN users u ON u.id = a.user_id\n           WHERE a.organization_id = ? AND u.email_verified = 1\n           ORDER BY a.created_at, a.user_id",
        params: ["org_crec"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT u.id, u.email FROM memberships m JOIN users u ON u.id = m.user_id\n         WHERE m.workspace_id = ? AND m.role = 'admin' AND u.email_verified = 1\n         ORDER BY m.created_at, m.user_id",
        params: ["wsp_crec"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      { sql: "SELECT send_approval_required FROM workspaces WHERE id = ?", params: ["wsp_crec"] },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT id, email, email_verified FROM users WHERE id = ?",
        params: ["usr_crec_member"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      { sql: "SELECT id, email, email_verified FROM users WHERE id = ?", params: ["usr_none"] },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT m.role FROM memberships m\n           JOIN workspaces w ON w.id = m.workspace_id AND w.closed_at IS NULL\n           WHERE m.workspace_id = ? AND m.user_id = ?",
        params: ["wsp_crec", "usr_crec_member"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?1 AND user_id = ?2) AS found",
        params: ["org_crec", "usr_crec_admin"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?1 AND user_id = ?2) AS found",
        params: ["org_crec", "usr_crec_member"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT o.id, o.name AS organization_name, o.created_at, w.id AS workspace_id,\n                  w.name AS workspace_name,\n                  w.closed_at\n           FROM organization_admins a\n           JOIN organizations o ON o.id = a.organization_id\n           LEFT JOIN organization_workspaces ow ON ow.organization_id = o.id\n           LEFT JOIN workspaces w ON w.id = ow.workspace_id\n           WHERE a.user_id = ?\n           ORDER BY o.created_at, o.id, w.created_at, w.id",
        params: ["usr_crec_admin"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT p.id, p.workspace_id, m.role FROM projects p\n           JOIN memberships m ON m.workspace_id = p.workspace_id AND m.user_id = ?\n           JOIN workspaces w ON w.id = p.workspace_id AND w.closed_at IS NULL\n           WHERE p.id = ?",
        params: ["usr_crec_member", "prj_crec"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "INSERT INTO mcp_grants (id, user_id, client_id, workspace_id, project_id, api_scopes,\n             created_at, expires_at, revoked_at, last_used_at)\n           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params: [
          "grt_crec_0",
          "usr_crec_admin",
          "https://client.test/oauth/metadata.json",
          "wsp_crec",
          "prj_crec",
          "read write",
          1000,
          9000,
          null,
          null,
        ],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT id, user_id, client_id, workspace_id, project_id, api_scopes, created_at, expires_at, revoked_at, last_used_at FROM mcp_grants WHERE id = ?",
        params: ["grt_crec_0"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT id, user_id, client_id, workspace_id, project_id, api_scopes, created_at, expires_at, revoked_at, last_used_at FROM mcp_grants WHERE id IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params: [
          "grt_crec_0",
          "grt_crec_1",
          "grt_crec_2",
          "grt_crec_3",
          "grt_crec_4",
          "grt_crec_5",
          "grt_crec_6",
          "grt_crec_7",
          "grt_crec_8",
          "grt_crec_9",
          "grt_crec_10",
          "grt_crec_11",
          "grt_crec_12",
          "grt_crec_13",
          "grt_crec_14",
          "grt_crec_15",
          "grt_crec_16",
          "grt_crec_17",
          "grt_crec_18",
          "grt_crec_19",
          "grt_crec_20",
          "grt_crec_21",
          "grt_crec_22",
          "grt_crec_23",
          "grt_crec_24",
          "grt_crec_25",
          "grt_crec_26",
          "grt_crec_27",
          "grt_crec_28",
          "grt_crec_29",
          "grt_crec_30",
          "grt_crec_31",
          "grt_crec_32",
          "grt_crec_33",
          "grt_crec_34",
          "grt_crec_35",
          "grt_crec_36",
          "grt_crec_37",
          "grt_crec_38",
          "grt_crec_39",
          "grt_crec_40",
          "grt_crec_41",
          "grt_crec_42",
          "grt_crec_43",
          "grt_crec_44",
          "grt_crec_45",
          "grt_crec_46",
          "grt_crec_47",
          "grt_crec_48",
          "grt_crec_49",
          "grt_crec_50",
          "grt_crec_51",
          "grt_crec_52",
          "grt_crec_53",
          "grt_crec_54",
          "grt_crec_55",
          "grt_crec_56",
          "grt_crec_57",
          "grt_crec_58",
          "grt_crec_59",
          "grt_crec_60",
          "grt_crec_61",
          "grt_crec_62",
          "grt_crec_63",
          "grt_crec_64",
          "grt_crec_65",
          "grt_crec_66",
          "grt_crec_67",
          "grt_crec_68",
          "grt_crec_69",
          "grt_crec_70",
          "grt_crec_71",
          "grt_crec_72",
          "grt_crec_73",
          "grt_crec_74",
          "grt_crec_75",
          "grt_crec_76",
          "grt_crec_77",
          "grt_crec_78",
          "grt_crec_79",
          "grt_crec_80",
          "grt_crec_81",
          "grt_crec_82",
          "grt_crec_83",
          "grt_crec_84",
          "grt_crec_85",
          "grt_crec_86",
          "grt_crec_87",
          "grt_crec_88",
          "grt_crec_89",
          "grt_crec_90",
          "grt_crec_91",
          "grt_crec_92",
          "grt_crec_93",
          "grt_crec_94",
          "grt_crec_95",
          "grt_crec_96",
          "grt_crec_97",
          "grt_crec_98",
          "grt_crec_99",
        ],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT id, user_id, client_id, workspace_id, project_id, api_scopes, created_at, expires_at, revoked_at, last_used_at FROM mcp_grants WHERE id IN (?)",
        params: ["grt_crec_100"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT g.id, g.user_id, g.client_id, g.workspace_id, g.project_id, g.api_scopes, g.created_at, g.expires_at, g.revoked_at, g.last_used_at, w.name AS workspace_name\n           FROM mcp_grants g\n           JOIN memberships m ON m.workspace_id = g.workspace_id AND m.user_id = g.user_id\n           JOIN workspaces w ON w.id = g.workspace_id AND w.closed_at IS NULL\n           WHERE g.user_id = ? AND g.revoked_at IS NULL AND g.expires_at > ?\n           ORDER BY g.created_at DESC, g.id DESC",
        params: ["usr_crec_admin", 2000],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE mcp_grants SET last_used_at = ?\n           WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)",
        params: [3000, "grt_crec_0", 2500],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE mcp_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
        params: [4000, "grt_crec_0"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT l.organization_id FROM organization_workspaces l\n           WHERE l.workspace_id = ?\n             AND NOT EXISTS (\n               SELECT 1 FROM organization_workspaces o JOIN workspaces w ON w.id = o.workspace_id\n               WHERE o.organization_id = l.organization_id AND w.closed_at IS NULL\n             )",
        params: ["wsp_crec"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE organizations SET no_workspace_mailed_at = (SELECT MAX(w.closed_at) FROM organization_workspaces o\n        JOIN workspaces w ON w.id = o.workspace_id WHERE o.organization_id = organizations.id)\n           WHERE id = ?\n             AND (SELECT MAX(w.closed_at) FROM organization_workspaces o\n        JOIN workspaces w ON w.id = o.workspace_id WHERE o.organization_id = organizations.id) IS NOT NULL\n             AND NOT EXISTS (\n               SELECT 1 FROM organization_workspaces o JOIN workspaces w ON w.id = o.workspace_id\n               WHERE o.organization_id = organizations.id AND w.closed_at IS NULL\n             )\n             AND (no_workspace_mailed_at IS NULL OR no_workspace_mailed_at < (SELECT MAX(w.closed_at) FROM organization_workspaces o\n        JOIN workspaces w ON w.id = o.workspace_id WHERE o.organization_id = organizations.id))\n           RETURNING no_workspace_mailed_at",
        params: ["org_crec"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT l.organization_id FROM organization_workspaces l\n           WHERE l.workspace_id = ?\n             AND NOT EXISTS (\n               SELECT 1 FROM organization_workspaces o JOIN workspaces w ON w.id = o.workspace_id\n               WHERE o.organization_id = l.organization_id AND w.closed_at IS NULL\n             )",
        params: ["wsp_crec"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "UPDATE organizations SET no_workspace_mailed_at = (SELECT MAX(w.closed_at) FROM organization_workspaces o\n        JOIN workspaces w ON w.id = o.workspace_id WHERE o.organization_id = organizations.id)\n           WHERE id = ?\n             AND (SELECT MAX(w.closed_at) FROM organization_workspaces o\n        JOIN workspaces w ON w.id = o.workspace_id WHERE o.organization_id = organizations.id) IS NOT NULL\n             AND NOT EXISTS (\n               SELECT 1 FROM organization_workspaces o JOIN workspaces w ON w.id = o.workspace_id\n               WHERE o.organization_id = organizations.id AND w.closed_at IS NULL\n             )\n             AND (no_workspace_mailed_at IS NULL OR no_workspace_mailed_at < (SELECT MAX(w.closed_at) FROM organization_workspaces o\n        JOIN workspaces w ON w.id = o.workspace_id WHERE o.organization_id = organizations.id))\n           RETURNING no_workspace_mailed_at",
        params: ["org_crec"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE organizations SET no_workspace_mailed_at = NULL\n           WHERE id = ? AND no_workspace_mailed_at = ?",
        params: ["org_crec", 6],
      },
    ],
  },
];
