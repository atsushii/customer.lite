// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by workspace-change-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14
// moved it to shared statements (P6): the SQL, exactly as sent, and the values bound to it, and
// what the store answered. It stays as a pin: a change to the SQL the store sends fails that test,
// and a deliberate one re-records this file in its own pull request. Do not edit by hand.

/** What the WorkspaceChangeStore answered, in the order of the test's calls. */
export const WORKSPACE_CHANGE_STORE_OUTCOMES: unknown[] = [
  {
    rows: [
      {
        userId: "usr_x",
        kind: "member_removed",
        id: "chg_crec_5",
        createdAt: 5,
        by: { kind: "user", id: "usr_admin" },
      },
      {
        userId: "usr_x",
        kind: "member_removed",
        id: "chg_crec_4",
        createdAt: 4,
        by: { kind: "user", id: "usr_admin" },
      },
    ],
    stoppedAt: { at: 3, id: "chg_crec_3" },
  },
  {
    rows: [
      {
        userId: "usr_x",
        kind: "member_removed",
        id: "chg_crec_2",
        createdAt: 2,
        by: { kind: "user", id: "usr_admin" },
      },
      {
        userId: "usr_x",
        kind: "member_removed",
        id: "chg_crec_1",
        createdAt: 1,
        by: { kind: "user", id: "usr_admin" },
      },
    ],
    stoppedAt: null,
  },
  { rows: [], stoppedAt: null },
];

export const WORKSPACE_CHANGE_STORE_STATEMENTS: SentCall[] = [
  {
    call: "all",
    statements: [
      {
        sql: "SELECT * FROM (SELECT id, created_at, kind, detail, by_kind, by_id FROM workspace_changes\n   WHERE workspace_id = ?1 AND project_id = ?2\n     \n   ORDER BY created_at DESC, id DESC LIMIT ?3)\n   UNION ALL\n   SELECT * FROM (SELECT id, created_at, kind, detail, by_kind, by_id FROM workspace_changes\n   WHERE workspace_id = ?1 AND project_id IS NULL\n     \n   ORDER BY created_at DESC, id DESC LIMIT ?3)\n   ORDER BY created_at DESC, id DESC LIMIT ?3",
        params: ["wsp_crec", "prj_crec", 3],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT * FROM (SELECT id, created_at, kind, detail, by_kind, by_id FROM workspace_changes\n   WHERE workspace_id = ?1 AND project_id = ?2\n     AND (created_at, id) < (?4, ?5)\n   ORDER BY created_at DESC, id DESC LIMIT ?3)\n   UNION ALL\n   SELECT * FROM (SELECT id, created_at, kind, detail, by_kind, by_id FROM workspace_changes\n   WHERE workspace_id = ?1 AND project_id IS NULL\n     AND (created_at, id) < (?4, ?5)\n   ORDER BY created_at DESC, id DESC LIMIT ?3)\n   ORDER BY created_at DESC, id DESC LIMIT ?3",
        params: ["wsp_crec", "prj_crec", 3, 3, "chg_crec_3"],
      },
    ],
  },
  {
    call: "all",
    statements: [
      {
        sql: "SELECT * FROM (SELECT id, created_at, kind, detail, by_kind, by_id FROM workspace_changes\n   WHERE workspace_id = ?1 AND project_id = ?2\n     \n   ORDER BY created_at DESC, id DESC LIMIT ?3)\n   UNION ALL\n   SELECT * FROM (SELECT id, created_at, kind, detail, by_kind, by_id FROM workspace_changes\n   WHERE workspace_id = ?1 AND project_id IS NULL\n     \n   ORDER BY created_at DESC, id DESC LIMIT ?3)\n   ORDER BY created_at DESC, id DESC LIMIT ?3",
        params: ["wsp_crec_none", "prj_crec", 3],
      },
    ],
  },
];
