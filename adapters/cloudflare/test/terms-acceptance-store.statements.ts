// SPDX-License-Identifier: AGPL-3.0-only
import type { SentCall } from "./statement-recorder";

// Recorded by terms-acceptance-store.statements.test.ts from the D1 store as it was before ADR 0079 decision 14's
// trial (X1) moved it to shared statements: the SQL, exactly as sent, and the values bound to it.
// It stays as a pin: a change to the SQL the store sends fails that test, and a deliberate one
// re-records this file in its own pull request. Do not edit by hand.

export const TERMS_ACCEPTANCE_STORE_STATEMENTS: SentCall[] = [
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO terms_acceptances (user_id, version, accepted_at, sign_in_method) VALUES (?, ?, ?, ?)\n             ON CONFLICT (user_id, version) DO NOTHING",
        params: ["usr_rec_terms", "2026-12-01", 1000, "google"],
      },
      {
        sql: "SELECT user_id, version, accepted_at, sign_in_method FROM terms_acceptances WHERE user_id = ? AND version = ?",
        params: ["usr_rec_terms", "2026-12-01"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO terms_acceptances (user_id, version, accepted_at, sign_in_method) VALUES (?, ?, ?, ?)\n             ON CONFLICT (user_id, version) DO NOTHING",
        params: ["usr_rec_terms", "2026-12-01", 2000, null],
      },
      {
        sql: "SELECT user_id, version, accepted_at, sign_in_method FROM terms_acceptances WHERE user_id = ? AND version = ?",
        params: ["usr_rec_terms", "2026-12-01"],
      },
    ],
  },
  {
    call: "batch",
    statements: [
      {
        sql: "INSERT INTO terms_acceptances (user_id, version, accepted_at, sign_in_method) VALUES (?, ?, ?, ?)\n             ON CONFLICT (user_id, version) DO NOTHING",
        params: ["usr_rec_terms", "2027-01-01", 3000, null],
      },
      {
        sql: "SELECT user_id, version, accepted_at, sign_in_method FROM terms_acceptances WHERE user_id = ? AND version = ?",
        params: ["usr_rec_terms", "2027-01-01"],
      },
    ],
  },
];
