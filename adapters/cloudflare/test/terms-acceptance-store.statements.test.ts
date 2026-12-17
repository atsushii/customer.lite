// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1TermsAcceptanceStore } from "../src/index";
import { normalizeCalls, recordStatements } from "./statement-recorder";
import { TERMS_ACCEPTANCE_STORE_STATEMENTS } from "./terms-acceptance-store.statements";

// The SQL the D1 TermsAcceptanceStore sends, against the baseline recorded from the store before
// it moved to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from
// formatting.

it("sends the SQL of its baseline, apart from formatting", async () => {
  await env.CONTROL_DB.prepare(
    `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
     VALUES ('usr_rec_terms', '', 'usr_rec_terms@example.test', 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
  ).run();
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1TermsAcceptanceStore(db);
  const accept = (version: string, acceptedAt: number, signInMethod: "google" | null) =>
    store.record({ userId: "usr_rec_terms", version, acceptedAt, signInMethod });

  expect([
    await accept("2026-12-01", 1_000, "google"),
    await accept("2026-12-01", 2_000, null),
    await accept("2027-01-01", 3_000, null),
  ]).toEqual([
    { userId: "usr_rec_terms", version: "2026-12-01", acceptedAt: 1_000, signInMethod: "google" },
    { userId: "usr_rec_terms", version: "2026-12-01", acceptedAt: 1_000, signInMethod: "google" },
    { userId: "usr_rec_terms", version: "2027-01-01", acceptedAt: 3_000, signInMethod: null },
  ]);
  expect(normalizeCalls(calls)).toEqual(normalizeCalls(TERMS_ACCEPTANCE_STORE_STATEMENTS));
});
