// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by workspace-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14
// moved it to shared statements (P5): the SQL, exactly as sent, and the values bound to it.
// It stays as a pin: a change to the SQL the store sends fails that test, and a deliberate one
// re-records this file in its own pull request. Do not edit by hand.

export const WORKSPACE_STORE_STATEMENTS: SentCall[] = [
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspaces (id, name, created_by, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4, ?5\n             WHERE (SELECT count(*) FROM workspaces WHERE created_by = ?3) < ?6\n               AND NOT EXISTS (\n                 SELECT 1 FROM workspaces WHERE created_by = ?3 AND create_idempotency_key = ?4\n               )\n               AND (?7 = 1 OR EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?8 AND user_id = ?3))",
        params: ["wsp_wrec_ann", "ann", "usr_wrec_ann", "once", 10, 3, 1, "org_wrec_ann"],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, ?2, 'admin', ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?2)",
        params: ["wsp_wrec_ann", "usr_wrec_ann", 10],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, 'admin', ?2 FROM users u\n             WHERE EXISTS (SELECT 1 FROM users\n    WHERE id = u.id AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?3)))\n               AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?4)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: [
          "wsp_wrec_ann",
          10,
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "usr_wrec_ann",
        ],
      },
      {
        sql: "INSERT INTO projects (id, workspace_id, created_at)\n             SELECT ?1, ?2, ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?2 AND created_by = ?4)",
        params: ["prj_wrec_ann", "wsp_wrec_ann", 10, "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organizations (id, created_at, name) SELECT ?1, ?2, (SELECT name FROM workspaces WHERE id = ?3) WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_ann", 10, "wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organization_workspaces (workspace_id, organization_id) SELECT ?3, ?1 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_ann", 10, "wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organization_admins (organization_id, user_id, created_at) SELECT ?1, ?4, ?2 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_ann", 10, "wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspaces (id, name, created_by, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4, ?5\n             WHERE (SELECT count(*) FROM workspaces WHERE created_by = ?3) < ?6\n               AND NOT EXISTS (\n                 SELECT 1 FROM workspaces WHERE created_by = ?3 AND create_idempotency_key = ?4\n               )\n               AND (?7 = 1 OR EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?8 AND user_id = ?3))",
        params: [
          "wsp_wrec_ann_again",
          "ann_again",
          "usr_wrec_ann",
          "once",
          10,
          3,
          1,
          "org_wrec_again",
        ],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, ?2, 'admin', ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?2)",
        params: ["wsp_wrec_ann_again", "usr_wrec_ann", 10],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, 'admin', ?2 FROM users u\n             WHERE EXISTS (SELECT 1 FROM users\n    WHERE id = u.id AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?3)))\n               AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?4)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: [
          "wsp_wrec_ann_again",
          10,
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "usr_wrec_ann",
        ],
      },
      {
        sql: "INSERT INTO projects (id, workspace_id, created_at)\n             SELECT ?1, ?2, ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?2 AND created_by = ?4)",
        params: ["prj_wrec_ann_again", "wsp_wrec_ann_again", 10, "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organizations (id, created_at, name) SELECT ?1, ?2, (SELECT name FROM workspaces WHERE id = ?3) WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_again", 10, "wsp_wrec_ann_again", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organization_workspaces (workspace_id, organization_id) SELECT ?3, ?1 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_again", 10, "wsp_wrec_ann_again", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organization_admins (organization_id, user_id, created_at) SELECT ?1, ?4, ?2 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_again", 10, "wsp_wrec_ann_again", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.id, w.name, w.created_at, w.send_approval_required, m.role,\n                    p.id AS project_id, p.created_at AS project_created_at, ow.organization_id\n             FROM workspaces w\n             LEFT JOIN memberships m\n               ON m.workspace_id = w.id AND m.user_id = ?1 AND w.closed_at IS NULL\n             LEFT JOIN projects p ON p.id = (\n               SELECT id FROM projects WHERE workspace_id = w.id ORDER BY created_at, id LIMIT 1\n             )\n             LEFT JOIN organization_workspaces ow ON ow.workspace_id = w.id\n             WHERE w.created_by = ?1 AND w.create_idempotency_key = ?2",
        params: ["usr_wrec_ann", "once"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspaces (id, name, created_by, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4, ?5\n             WHERE (SELECT count(*) FROM workspaces WHERE created_by = ?3) < ?6\n               AND NOT EXISTS (\n                 SELECT 1 FROM workspaces WHERE created_by = ?3 AND create_idempotency_key = ?4\n               )\n               AND (?7 = 1 OR EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?8 AND user_id = ?3))",
        params: ["wsp_wrec_ann_two", "ann_two", "usr_wrec_ann", null, 10, 3, 0, "org_wrec_ann"],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, ?2, 'admin', ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?2)",
        params: ["wsp_wrec_ann_two", "usr_wrec_ann", 10],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, 'admin', ?2 FROM users u\n             WHERE EXISTS (SELECT 1 FROM users\n    WHERE id = u.id AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?3)))\n               AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?4)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_ann_two", 10, "[]", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO projects (id, workspace_id, created_at)\n             SELECT ?1, ?2, ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?2 AND created_by = ?4)",
        params: ["prj_wrec_ann_two", "wsp_wrec_ann_two", 10, "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organization_workspaces (workspace_id, organization_id) SELECT ?3, ?1 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_ann", 10, "wsp_wrec_ann_two", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspaces (id, name, created_by, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4, ?5\n             WHERE (SELECT count(*) FROM workspaces WHERE created_by = ?3) < ?6\n               AND NOT EXISTS (\n                 SELECT 1 FROM workspaces WHERE created_by = ?3 AND create_idempotency_key = ?4\n               )\n               AND (?7 = 1 OR EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?8 AND user_id = ?3))",
        params: [
          "wsp_wrec_bob_in_ann",
          "bob_in_ann",
          "usr_wrec_bob",
          null,
          10,
          3,
          0,
          "org_wrec_ann",
        ],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, ?2, 'admin', ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?2)",
        params: ["wsp_wrec_bob_in_ann", "usr_wrec_bob", 10],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, 'admin', ?2 FROM users u\n             WHERE EXISTS (SELECT 1 FROM users\n    WHERE id = u.id AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?3)))\n               AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?4)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_bob_in_ann", 10, "[]", "usr_wrec_bob"],
      },
      {
        sql: "INSERT INTO projects (id, workspace_id, created_at)\n             SELECT ?1, ?2, ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?2 AND created_by = ?4)",
        params: ["prj_wrec_bob_in_ann", "wsp_wrec_bob_in_ann", 10, "usr_wrec_bob"],
      },
      {
        sql: "INSERT INTO organization_workspaces (workspace_id, organization_id) SELECT ?3, ?1 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_ann", 10, "wsp_wrec_bob_in_ann", "usr_wrec_bob"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?1 AND user_id = ?2) AS found",
        params: ["org_wrec_ann", "usr_wrec_bob"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspaces (id, name, created_by, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4, ?5\n             WHERE (SELECT count(*) FROM workspaces WHERE created_by = ?3) < ?6\n               AND NOT EXISTS (\n                 SELECT 1 FROM workspaces WHERE created_by = ?3 AND create_idempotency_key = ?4\n               )\n               AND (?7 = 1 OR EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?8 AND user_id = ?3))",
        params: ["wsp_wrec_ann_over", "ann_over", "usr_wrec_ann", null, 10, 2, 1, "org_wrec_over"],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, ?2, 'admin', ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?2)",
        params: ["wsp_wrec_ann_over", "usr_wrec_ann", 10],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, 'admin', ?2 FROM users u\n             WHERE EXISTS (SELECT 1 FROM users\n    WHERE id = u.id AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?3)))\n               AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?1 AND created_by = ?4)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_ann_over", 10, "[]", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO projects (id, workspace_id, created_at)\n             SELECT ?1, ?2, ?3\n             WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?2 AND created_by = ?4)",
        params: ["prj_wrec_ann_over", "wsp_wrec_ann_over", 10, "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organizations (id, created_at, name) SELECT ?1, ?2, (SELECT name FROM workspaces WHERE id = ?3) WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_over", 10, "wsp_wrec_ann_over", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organization_workspaces (workspace_id, organization_id) SELECT ?3, ?1 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_over", 10, "wsp_wrec_ann_over", "usr_wrec_ann"],
      },
      {
        sql: "INSERT INTO organization_admins (organization_id, user_id, created_at) SELECT ?1, ?4, ?2 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?3 AND created_by = ?4)",
        params: ["org_wrec_over", 10, "wsp_wrec_ann_over", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT w.id, w.name, w.created_at, w.send_approval_required, m.role FROM memberships m\n           JOIN workspaces w ON w.id = m.workspace_id\n           WHERE m.user_id = ? AND w.closed_at IS NULL ORDER BY w.created_at, w.id",
        params: ["usr_wrec_ann"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.id, w.name, w.created_at, w.send_approval_required FROM workspaces w WHERE w.id = ?",
        params: ["wsp_wrec_ann"],
      },
    ],
  },
  {
    call: "first",
    statements: [
      {
        sql: "SELECT w.id, w.name, w.created_at, w.send_approval_required FROM workspaces w WHERE w.id = ?",
        params: ["wsp_wrec_none"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?4, ?5, 'send_approval_setting_changed', json_object('required', json(CASE ?2 WHEN 1 THEN 'true' ELSE 'false' END)), 'user', ?3\n       FROM workspaces WHERE id = ?1 AND send_approval_required <> ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_ann", 1, "usr_wrec_ann", "chg_wrec_1", 101],
      },
      {
        sql: "UPDATE workspaces SET send_approval_required = ?2 WHERE id = ?1 AND send_approval_required <> ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_ann", 1, "usr_wrec_ann"],
      },
      {
        sql: "SELECT w.id, w.name, w.created_at, w.send_approval_required FROM workspaces w WHERE w.id = ?",
        params: ["wsp_wrec_ann"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?4, ?5, 'send_approval_setting_changed', json_object('required', json(CASE ?2 WHEN 1 THEN 'true' ELSE 'false' END)), 'user', ?3\n       FROM workspaces WHERE id = ?1 AND send_approval_required <> ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_ann", 1, "usr_wrec_ann", "chg_wrec_2", 102],
      },
      {
        sql: "UPDATE workspaces SET send_approval_required = ?2 WHERE id = ?1 AND send_approval_required <> ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_ann", 1, "usr_wrec_ann"],
      },
      {
        sql: "SELECT w.id, w.name, w.created_at, w.send_approval_required FROM workspaces w WHERE w.id = ?",
        params: ["wsp_wrec_ann"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?4, ?5, 'send_approval_setting_changed', json_object('required', json(CASE ?2 WHEN 1 THEN 'true' ELSE 'false' END)), 'user', ?3\n       FROM workspaces WHERE id = ?1 AND send_approval_required <> ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_ann", 0, "usr_wrec_bob", "chg_wrec_3", 103],
      },
      {
        sql: "UPDATE workspaces SET send_approval_required = ?2 WHERE id = ?1 AND send_approval_required <> ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_ann", 0, "usr_wrec_bob"],
      },
      {
        sql: "SELECT w.id, w.name, w.created_at, w.send_approval_required FROM workspaces w WHERE w.id = ?",
        params: ["wsp_wrec_ann"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_added', json_object('userId', u.id, 'role', ?3), 'user', ?5\n       FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob@example.test",
          "member",
          20,
          "usr_wrec_ann",
          "chg_wrec_4",
          104,
        ],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, ?3, ?4 FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_ann", "usr_wrec_bob@example.test", "member", 20, "usr_wrec_ann"],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND email = ?3 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 104, "usr_wrec_bob@example.test", "chg_wrec_4"],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND u.email = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_bob@example.test"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_added', json_object('userId', u.id, 'role', ?3), 'user', ?5\n       FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob@example.test",
          "admin",
          21,
          "usr_wrec_ann",
          "chg_wrec_5",
          105,
        ],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, ?3, ?4 FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_ann", "usr_wrec_bob@example.test", "admin", 21, "usr_wrec_ann"],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND email = ?3 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 105, "usr_wrec_bob@example.test", "chg_wrec_5"],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND u.email = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_bob@example.test"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_added', json_object('userId', u.id, 'role', ?3), 'user', ?5\n       FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_none@example.test",
          "member",
          22,
          "usr_wrec_ann",
          "chg_wrec_6",
          106,
        ],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, ?3, ?4 FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_ann", "usr_wrec_none@example.test", "member", 22, "usr_wrec_ann"],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND email = ?3 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 106, "usr_wrec_none@example.test", "chg_wrec_6"],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND u.email = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_none@example.test"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_added', json_object('userId', u.id, 'role', ?3), 'user', ?5\n       FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_carl@example.test",
          "member",
          23,
          "usr_wrec_bob",
          "chg_wrec_7",
          107,
        ],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, ?3, ?4 FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_ann", "usr_wrec_carl@example.test", "member", 23, "usr_wrec_bob"],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND email = ?3 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 107, "usr_wrec_carl@example.test", "chg_wrec_7"],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND u.email = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_carl@example.test"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_added', json_object('userId', u.id, 'role', ?3), 'user', ?5\n       FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_carl@example.test",
          "member",
          24,
          "usr_wrec_ann",
          "chg_wrec_8",
          108,
        ],
      },
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n             SELECT ?1, u.id, ?3, ?4 FROM users u\n        WHERE u.email = ?2 AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?5 AND role = 'admin')\n          AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = u.id)\n             ON CONFLICT (workspace_id, user_id) DO NOTHING",
        params: ["wsp_wrec_ann", "usr_wrec_carl@example.test", "member", 24, "usr_wrec_ann"],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND email = ?3 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 108, "usr_wrec_carl@example.test", "chg_wrec_8"],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND u.email = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_carl@example.test"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at, m.user_id",
        params: ["wsp_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_role_changed', json_object('userId', user_id, 'role', ?3), 'user', ?4\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin') AND role <> ?3",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_root",
          "member",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_9",
          109,
        ],
      },
      {
        sql: "UPDATE memberships SET role = ?3 WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_root",
          "member",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND m.user_id = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_root"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_root",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_role_changed', json_object('userId', user_id, 'role', ?3), 'user', ?4\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin') AND role <> ?3",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_none",
          "member",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_10",
          110,
        ],
      },
      {
        sql: "UPDATE memberships SET role = ?3 WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_none",
          "member",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND m.user_id = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_none"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_none",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_role_changed', json_object('userId', user_id, 'role', ?3), 'user', ?4\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin') AND role <> ?3",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_carl",
          "admin",
          "usr_wrec_bob",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_11",
          111,
        ],
      },
      {
        sql: "UPDATE memberships SET role = ?3 WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_carl",
          "admin",
          "usr_wrec_bob",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND m.user_id = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_carl"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_carl",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_role_changed', json_object('userId', user_id, 'role', ?3), 'user', ?4\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin') AND role <> ?3",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "admin",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_12",
          112,
        ],
      },
      {
        sql: "UPDATE memberships SET role = ?3 WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "admin",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND m.user_id = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_bob",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_role_changed', json_object('userId', user_id, 'role', ?3), 'user', ?4\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin') AND role <> ?3",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "admin",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_13",
          113,
        ],
      },
      {
        sql: "UPDATE memberships SET role = ?3 WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "admin",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND m.user_id = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_bob",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_role_changed', json_object('userId', user_id, 'role', ?3), 'user', ?4\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin') AND role <> ?3",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "member",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_14",
          114,
        ],
      },
      {
        sql: "UPDATE memberships SET role = ?3 WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "member",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND m.user_id = ?2",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_bob",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?6, ?7, 'member_role_changed', json_object('userId', user_id, 'role', ?3), 'user', ?4\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin') AND role <> ?3",
        params: [
          "wsp_wrec_old",
          "usr_wrec_bob",
          "member",
          "usr_wrec_bob",
          "[]",
          "chg_wrec_15",
          115,
        ],
      },
      {
        sql: "UPDATE memberships SET role = ?3 WHERE workspace_id = ?1 AND user_id = ?2\n        AND (?3 = 'admin'\n          OR ((role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1) AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?5)))))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?4 AND role = 'admin')",
        params: ["wsp_wrec_old", "usr_wrec_bob", "member", "usr_wrec_bob", "[]"],
      },
      {
        sql: "SELECT m.user_id, u.email, m.role, m.created_at\n  FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 AND m.user_id = ?2",
        params: ["wsp_wrec_old", "usr_wrec_bob"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_old", "usr_wrec_bob"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: ["usr_wrec_bob", "[]"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?5, ?6, 'member_removed', json_object('userId', user_id), 'user', ?3\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "usr_wrec_carl",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_16",
          116,
        ],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "usr_wrec_carl",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND email = (SELECT email FROM users WHERE id = ?3)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 116, "usr_wrec_bob", "chg_wrec_16"],
      },
      {
        sql: "DELETE FROM invitations\n             WHERE workspace_id = ?1 AND accepted_at IS NOT NULL\n               AND email = (SELECT email FROM users WHERE id = ?2)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?3)",
        params: ["wsp_wrec_ann", "usr_wrec_bob", "chg_wrec_16"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_carl"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_bob",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?5, ?6, 'member_removed', json_object('userId', user_id), 'user', ?3\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_root",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_17",
          117,
        ],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_root",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND email = (SELECT email FROM users WHERE id = ?3)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 117, "usr_wrec_root", "chg_wrec_17"],
      },
      {
        sql: "DELETE FROM invitations\n             WHERE workspace_id = ?1 AND accepted_at IS NOT NULL\n               AND email = (SELECT email FROM users WHERE id = ?2)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?3)",
        params: ["wsp_wrec_ann", "usr_wrec_root", "chg_wrec_17"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_root"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_root",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?5, ?6, 'member_removed', json_object('userId', user_id), 'user', ?3\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_none",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_18",
          118,
        ],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_none",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND email = (SELECT email FROM users WHERE id = ?3)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 118, "usr_wrec_none", "chg_wrec_18"],
      },
      {
        sql: "DELETE FROM invitations\n             WHERE workspace_id = ?1 AND accepted_at IS NOT NULL\n               AND email = (SELECT email FROM users WHERE id = ?2)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?3)",
        params: ["wsp_wrec_ann", "usr_wrec_none", "chg_wrec_18"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_none"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_none",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?5, ?6, 'member_removed', json_object('userId', user_id), 'user', ?3\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_carl",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_19",
          119,
        ],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_carl",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND email = (SELECT email FROM users WHERE id = ?3)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 119, "usr_wrec_carl", "chg_wrec_19"],
      },
      {
        sql: "DELETE FROM invitations\n             WHERE workspace_id = ?1 AND accepted_at IS NOT NULL\n               AND email = (SELECT email FROM users WHERE id = ?2)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?3)",
        params: ["wsp_wrec_ann", "usr_wrec_carl", "chg_wrec_19"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_carl"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_carl",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?5, ?6, 'member_removed', json_object('userId', user_id), 'user', ?3\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          "chg_wrec_20",
          120,
        ],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: [
          "wsp_wrec_ann",
          "usr_wrec_bob",
          "usr_wrec_ann",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND email = (SELECT email FROM users WHERE id = ?3)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_ann", 120, "usr_wrec_bob", "chg_wrec_20"],
      },
      {
        sql: "DELETE FROM invitations\n             WHERE workspace_id = ?1 AND accepted_at IS NOT NULL\n               AND email = (SELECT email FROM users WHERE id = ?2)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?3)",
        params: ["wsp_wrec_ann", "usr_wrec_bob", "chg_wrec_20"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_bob"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: [
          "usr_wrec_bob",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?1, NULL, ?5, ?6, 'member_removed', json_object('userId', user_id), 'user', ?3\n       FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_old", "usr_wrec_bob", "usr_wrec_bob", "[]", "chg_wrec_21", 121],
      },
      {
        sql: "DELETE FROM memberships WHERE workspace_id = ?1 AND user_id = ?2\n        AND (role <> 'admin'\n    OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)\n        AND NOT EXISTS (SELECT 1 FROM users\n    WHERE id = ?2 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?4)))\n        AND EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?1 AND user_id = ?3 AND role = 'admin')",
        params: ["wsp_wrec_old", "usr_wrec_bob", "usr_wrec_bob", "[]"],
      },
      {
        sql: "UPDATE invitations SET revoked_at = ?2\n             WHERE workspace_id = ?1 AND accepted_at IS NULL AND revoked_at IS NULL\n               AND email = (SELECT email FROM users WHERE id = ?3)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?4)",
        params: ["wsp_wrec_old", 121, "usr_wrec_bob", "chg_wrec_21"],
      },
      {
        sql: "DELETE FROM invitations\n             WHERE workspace_id = ?1 AND accepted_at IS NOT NULL\n               AND email = (SELECT email FROM users WHERE id = ?2)\n               AND EXISTS (SELECT 1 FROM workspace_changes WHERE id = ?3)",
        params: ["wsp_wrec_old", "usr_wrec_bob", "chg_wrec_21"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_old", "usr_wrec_bob"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_old", "usr_wrec_bob"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2))) AS listed",
        params: ["usr_wrec_bob", "[]"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO projects (id, workspace_id, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4\n             WHERE EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?2 AND user_id = ?5 AND role = 'admin')\n               AND NOT EXISTS (SELECT 1 FROM projects WHERE workspace_id = ?2)",
        params: ["prj_wrec_second", "wsp_wrec_ann", null, 30, "usr_wrec_ann"],
      },
      {
        sql: "SELECT id, created_at FROM projects WHERE workspace_id = ? AND create_idempotency_key = ?",
        params: ["wsp_wrec_ann", null],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_ann", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO projects (id, workspace_id, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4\n             WHERE EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?2 AND user_id = ?5 AND role = 'admin')\n               AND NOT EXISTS (SELECT 1 FROM projects WHERE workspace_id = ?2)",
        params: ["prj_wrec_refused", "wsp_wrec_old", "proj", 31, "usr_wrec_ann"],
      },
      {
        sql: "SELECT id, created_at FROM projects WHERE workspace_id = ? AND create_idempotency_key = ?",
        params: ["wsp_wrec_old", "proj"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_old", "usr_wrec_ann"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO projects (id, workspace_id, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4\n             WHERE EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?2 AND user_id = ?5 AND role = 'admin')\n               AND NOT EXISTS (SELECT 1 FROM projects WHERE workspace_id = ?2)",
        params: ["prj_wrec_old", "wsp_wrec_old", "proj", 32, "usr_wrec_bob"],
      },
      {
        sql: "SELECT id, created_at FROM projects WHERE workspace_id = ? AND create_idempotency_key = ?",
        params: ["wsp_wrec_old", "proj"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_old", "usr_wrec_bob"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO projects (id, workspace_id, create_idempotency_key, created_at)\n             SELECT ?1, ?2, ?3, ?4\n             WHERE EXISTS (SELECT 1 FROM memberships\n    WHERE workspace_id = ?2 AND user_id = ?5 AND role = 'admin')\n               AND NOT EXISTS (SELECT 1 FROM projects WHERE workspace_id = ?2)",
        params: ["prj_wrec_old_again", "wsp_wrec_old", "proj", 33, "usr_wrec_bob"],
      },
      {
        sql: "SELECT id, created_at FROM projects WHERE workspace_id = ? AND create_idempotency_key = ?",
        params: ["wsp_wrec_old", "proj"],
      },
      {
        sql: "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?",
        params: ["wsp_wrec_old", "usr_wrec_bob"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT id, created_at FROM projects WHERE workspace_id = ? ORDER BY created_at, id",
        params: ["wsp_wrec_old"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n           SELECT w.id, ?1, 'admin', ?3 FROM workspaces w\n           WHERE EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2)))\n           ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'admin'\n           WHERE role <> 'admin'",
        params: [
          "usr_wrec_root",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          40,
        ],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "INSERT INTO memberships (workspace_id, user_id, role, created_at)\n           SELECT w.id, ?1, 'admin', ?3 FROM workspaces w\n           WHERE EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2)))\n           ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'admin'\n           WHERE role <> 'admin'",
        params: [
          "usr_wrec_carl",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
          41,
        ],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "DELETE FROM memberships AS gone\n           WHERE gone.user_id = ?1 AND EXISTS (SELECT 1 FROM users\n    WHERE id = ?1 AND email_verified = 1\n      AND email IN (SELECT value FROM json_each(?2)))\n             AND (gone.role <> 'admin'\n               OR NOT EXISTS (SELECT 1 FROM memberships other\n                 WHERE other.workspace_id = gone.workspace_id AND other.user_id <> ?1\n                   AND other.role <> 'admin')\n               OR EXISTS (SELECT 1 FROM memberships other\n                 WHERE other.workspace_id = gone.workspace_id AND other.user_id <> ?1\n                   AND other.role = 'admin'))",
        params: [
          "usr_wrec_root",
          '["usr_wrec_root@example.test","usr_wrec_unverified@example.test"]',
        ],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE organizations SET name = ?3\n           WHERE id = ?1 AND EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?1 AND user_id = ?2)",
        params: ["org_wrec_ann", "usr_wrec_ann", "Renamed"],
      },
    ],
  },
  {
    call: "run",
    statements: [
      {
        sql: "UPDATE organizations SET name = ?3\n           WHERE id = ?1 AND EXISTS (SELECT 1 FROM organization_admins\n    WHERE organization_id = ?1 AND user_id = ?2)",
        params: ["org_wrec_ann", "usr_wrec_bob", "Refused"],
      },
    ],
  },
];
