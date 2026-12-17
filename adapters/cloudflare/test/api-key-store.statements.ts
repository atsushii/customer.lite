// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by api-key-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14's
// trial (X1) moved it to shared statements: the SQL, exactly as sent, and the values bound to it.
// It stays as a pin: a change to the SQL the store sends fails that test, and a deliberate one
// re-records this file in its own pull request. Do not edit by hand.

export const API_KEY_STORE_STATEMENTS: SentCall[] = [
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?9, ?3, ?11, ?12, 'api_key_created', json_object('apiKeyId', ?1, 'prefix', ?4, 'last4', ?5), 'user', ?6\n       WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_aaaa",
          "hash_key_rec_aaaa",
          "prj_rec",
          "cl_sk_",
          "aaaa",
          "usr_rec_admin",
          "once",
          1000,
          "wsp_rec",
          "Web server",
          "chg_rec_1",
          2001,
        ],
      },
      {
        sql: "INSERT INTO api_keys\n               (id, key_hash, project_id, prefix, last4, created_by, create_idempotency_key, created_at,\n                name)\n             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?10\n             WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_aaaa",
          "hash_key_rec_aaaa",
          "prj_rec",
          "cl_sk_",
          "aaaa",
          "usr_rec_admin",
          "once",
          1000,
          "wsp_rec",
          "Web server",
        ],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE id = ? AND project_id = ?",
        params: ["key_rec_aaaa", "prj_rec"],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE project_id = ? AND create_idempotency_key = ?",
        params: ["prj_rec", "once"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?1 AND p.workspace_id = ?2\n      AND m.user_id = ?3 AND m.role = 'admin') AS admin",
        params: ["prj_rec", "wsp_rec", "usr_rec_admin"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?9, ?3, ?11, ?12, 'api_key_created', json_object('apiKeyId', ?1, 'prefix', ?4, 'last4', ?5), 'user', ?6\n       WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_bbbb",
          "hash_key_rec_bbbb",
          "prj_rec",
          "cl_sk_",
          "bbbb",
          "usr_rec_admin",
          "once",
          1000,
          "wsp_rec",
          "Web server",
          "chg_rec_2",
          2002,
        ],
      },
      {
        sql: "INSERT INTO api_keys\n               (id, key_hash, project_id, prefix, last4, created_by, create_idempotency_key, created_at,\n                name)\n             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?10\n             WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_bbbb",
          "hash_key_rec_bbbb",
          "prj_rec",
          "cl_sk_",
          "bbbb",
          "usr_rec_admin",
          "once",
          1000,
          "wsp_rec",
          "Web server",
        ],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE id = ? AND project_id = ?",
        params: ["key_rec_bbbb", "prj_rec"],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE project_id = ? AND create_idempotency_key = ?",
        params: ["prj_rec", "once"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?1 AND p.workspace_id = ?2\n      AND m.user_id = ?3 AND m.role = 'admin') AS admin",
        params: ["prj_rec", "wsp_rec", "usr_rec_admin"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?9, ?3, ?11, ?12, 'api_key_created', json_object('apiKeyId', ?1, 'prefix', ?4, 'last4', ?5), 'user', ?6\n       WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_cccc",
          "hash_key_rec_cccc",
          "prj_rec",
          "cl_sk_",
          "cccc",
          "usr_rec_member",
          null,
          1000,
          "wsp_rec",
          "Web server",
          "chg_rec_3",
          2003,
        ],
      },
      {
        sql: "INSERT INTO api_keys\n               (id, key_hash, project_id, prefix, last4, created_by, create_idempotency_key, created_at,\n                name)\n             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?10\n             WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_cccc",
          "hash_key_rec_cccc",
          "prj_rec",
          "cl_sk_",
          "cccc",
          "usr_rec_member",
          null,
          1000,
          "wsp_rec",
          "Web server",
        ],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE id = ? AND project_id = ?",
        params: ["key_rec_cccc", "prj_rec"],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE project_id = ? AND create_idempotency_key = ?",
        params: ["prj_rec", null],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?1 AND p.workspace_id = ?2\n      AND m.user_id = ?3 AND m.role = 'admin') AS admin",
        params: ["prj_rec", "wsp_rec", "usr_rec_member"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?9, ?3, ?11, ?12, 'api_key_created', json_object('apiKeyId', ?1, 'prefix', ?4, 'last4', ?5), 'user', ?6\n       WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_dddd",
          "hash_key_rec_dddd",
          "prj_rec",
          "cl_sk_",
          "dddd",
          "usr_rec_admin",
          null,
          1000,
          "wsp_rec",
          null,
          "chg_rec_4",
          2004,
        ],
      },
      {
        sql: "INSERT INTO api_keys\n               (id, key_hash, project_id, prefix, last4, created_by, create_idempotency_key, created_at,\n                name)\n             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?10\n             WHERE EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?3 AND p.workspace_id = ?9\n      AND m.user_id = ?6 AND m.role = 'admin')\n        AND NOT EXISTS (\n          SELECT 1 FROM api_keys WHERE project_id = ?3 AND create_idempotency_key = ?7\n        )",
        params: [
          "key_rec_dddd",
          "hash_key_rec_dddd",
          "prj_rec",
          "cl_sk_",
          "dddd",
          "usr_rec_admin",
          null,
          1000,
          "wsp_rec",
          null,
        ],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE id = ? AND project_id = ?",
        params: ["key_rec_dddd", "prj_rec"],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE project_id = ? AND create_idempotency_key = ?",
        params: ["prj_rec", null],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?1 AND p.workspace_id = ?2\n      AND m.user_id = ?3 AND m.role = 'admin') AS admin",
        params: ["prj_rec", "wsp_rec", "usr_rec_admin"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE project_id = ? ORDER BY created_at, id",
        params: ["prj_rec"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?4, project_id, ?6, ?7, 'api_key_revoked', json_object('apiKeyId', id, 'prefix', prefix, 'last4', last4), 'user', ?5\n       FROM api_keys WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL\n        AND EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?2 AND p.workspace_id = ?4\n      AND m.user_id = ?5 AND m.role = 'admin')",
        params: ["key_rec_aaaa", "prj_rec", 3000, "wsp_rec", "usr_rec_admin", "chg_rec_5", 2005],
      },
      {
        sql: "UPDATE api_keys SET revoked_at = ?3 WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL\n        AND EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?2 AND p.workspace_id = ?4\n      AND m.user_id = ?5 AND m.role = 'admin')",
        params: ["key_rec_aaaa", "prj_rec", 3000, "wsp_rec", "usr_rec_admin"],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE id = ? AND project_id = ?",
        params: ["key_rec_aaaa", "prj_rec"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?1 AND p.workspace_id = ?2\n      AND m.user_id = ?3 AND m.role = 'admin') AS admin",
        params: ["prj_rec", "wsp_rec", "usr_rec_admin"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?4, project_id, ?6, ?7, 'api_key_revoked', json_object('apiKeyId', id, 'prefix', prefix, 'last4', last4), 'user', ?5\n       FROM api_keys WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL\n        AND EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?2 AND p.workspace_id = ?4\n      AND m.user_id = ?5 AND m.role = 'admin')",
        params: ["key_rec_dddd", "prj_rec", 3000, "wsp_rec", "usr_rec_member", "chg_rec_6", 2006],
      },
      {
        sql: "UPDATE api_keys SET revoked_at = ?3 WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL\n        AND EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?2 AND p.workspace_id = ?4\n      AND m.user_id = ?5 AND m.role = 'admin')",
        params: ["key_rec_dddd", "prj_rec", 3000, "wsp_rec", "usr_rec_member"],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE id = ? AND project_id = ?",
        params: ["key_rec_dddd", "prj_rec"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?1 AND p.workspace_id = ?2\n      AND m.user_id = ?3 AND m.role = 'admin') AS admin",
        params: ["prj_rec", "wsp_rec", "usr_rec_member"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO workspace_changes\n         (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)\n       SELECT ?4, project_id, ?6, ?7, 'api_key_revoked', json_object('apiKeyId', id, 'prefix', prefix, 'last4', last4), 'user', ?5\n       FROM api_keys WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL\n        AND EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?2 AND p.workspace_id = ?4\n      AND m.user_id = ?5 AND m.role = 'admin')",
        params: ["key_rec_none", "prj_rec", 3000, "wsp_rec", "usr_rec_admin", "chg_rec_7", 2007],
      },
      {
        sql: "UPDATE api_keys SET revoked_at = ?3 WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL\n        AND EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?2 AND p.workspace_id = ?4\n      AND m.user_id = ?5 AND m.role = 'admin')",
        params: ["key_rec_none", "prj_rec", 3000, "wsp_rec", "usr_rec_admin"],
      },
      {
        sql: "SELECT id, name, prefix, last4, created_at, created_by, revoked_at, last_used_at FROM api_keys WHERE id = ? AND project_id = ?",
        params: ["key_rec_none", "prj_rec"],
      },
      {
        sql: "SELECT EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id\n    WHERE p.id = ?1 AND p.workspace_id = ?2\n      AND m.user_id = ?3 AND m.role = 'admin') AS admin",
        params: ["prj_rec", "wsp_rec", "usr_rec_admin"],
      },
    ],
  },
];
