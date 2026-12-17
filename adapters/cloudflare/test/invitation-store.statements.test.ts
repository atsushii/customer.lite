// SPDX-License-Identifier: AGPL-3.0-only
import { actorScopeForTest, workspaceScopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1InvitationStore } from "../src/index";
import {
  INVITATION_STORE_OUTCOMES,
  INVITATION_STORE_STATEMENTS,
} from "./invitation-store.statements";
import { normalizeCalls, recordStatements, type SentCall } from "./statement-recorder";

// The SQL the D1 InvitationStore sends, against the baseline recorded from the store before it
// moved to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from
// formatting. D1 runs a statement sent alone, by `all`, `first`, `run`, or as a batch of one, as
// one implicit transaction, so calls compare as batches of several statements or single statements.

const sent = (calls: readonly SentCall[]) =>
  normalizeCalls(calls).map(({ call, statements }) => ({
    call: call === "batch" && statements.length > 1 ? "batch" : "single",
    statements,
  }));
const sql = (query: string) => env.CONTROL_DB.prepare(query);

const NOW = 1_900_000_000_000;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const OPEN = { since: 0, perWorkspace: 99, perUser: 99, perAddress: 99 };

it("sends the SQL of its baseline, apart from formatting", async () => {
  const user = (id: string, verified = 1) =>
    sql(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, '', ?, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    ).bind(id, `${id}@example.test`, verified);
  const member = (workspace: string, id: string, role: string) =>
    sql(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 1)",
    ).bind(workspace, id, role);
  await env.CONTROL_DB.batch([
    ...["ann", "bob", "carl", "frank", "gina", "hank"].map((id) => user(`usr_irec_${id}`)),
    user("usr_irec_dan", 0),
    sql("INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, 'Ann', ?, 1)").bind(
      "wsp_irec_ann",
      "usr_irec_ann",
    ),
    sql(
      "INSERT INTO workspaces (id, name, created_by, created_at, closed_at) VALUES (?, 'Shut', ?, 1, 5)",
    ).bind("wsp_irec_shut", "usr_irec_ann"),
    member("wsp_irec_ann", "usr_irec_ann", "admin"),
    member("wsp_irec_ann", "usr_irec_carl", "member"),
    member("wsp_irec_shut", "usr_irec_ann", "admin"),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1InvitationStore(db);
  const inAnn = (who: string) => workspaceScopeForTest("wsp_irec_ann", `usr_irec_${who}`);
  const actor = (who: string) => actorScopeForTest(`usr_irec_${who}`);
  const change = (n: number) => ({ id: `chg_irec_${n}`, createdAt: NOW + n });
  const invitation = (id: string, who: string, role: "admin" | "member", at = NOW) => ({
    id: `inv_irec_${id}`,
    email: `usr_irec_${who}@example.test`,
    role,
    tokenHash: `hash_irec_${id}`,
    issuedAt: at,
    expiresAt: at + WEEK,
  });
  const listed = ["usr_irec_ann@example.test"];

  const outcomes = [
    await store.issue(inAnn("ann"), invitation("bob", "bob", "member"), OPEN, change(1)),
    // A re-issue: the pending invitation keeps its ID.
    await store.issue(inAnn("ann"), invitation("bob2", "bob", "admin", NOW + 2), OPEN, change(2)),
    await store.issue(inAnn("ann"), invitation("carl", "carl", "member"), OPEN, change(3)),
    await store.issue(inAnn("carl"), invitation("x1", "gina", "member"), OPEN, change(4)),
    await store.issue(
      workspaceScopeForTest("wsp_irec_shut", "usr_irec_ann"),
      invitation("x2", "gina", "member"),
      OPEN,
      change(5),
    ),
    await store.issue(
      inAnn("ann"),
      invitation("x3", "gina", "member"),
      { ...OPEN, perWorkspace: 2 },
      change(6),
    ),
    await store.issue(
      inAnn("ann"),
      invitation("x4", "gina", "member"),
      { ...OPEN, perUser: 2 },
      change(7),
    ),
    await store.issue(
      inAnn("ann"),
      invitation("x5", "bob", "member"),
      { ...OPEN, perAddress: 2 },
      change(8),
    ),
    await store.issue(inAnn("ann"), invitation("dan", "dan", "member"), OPEN, change(9)),
    await store.issue(inAnn("ann"), invitation("frank", "frank", "member"), OPEN, change(10)),
    await store.issue(inAnn("ann"), invitation("gina", "gina", "member", 0), OPEN, change(11)),
    await store.issue(inAnn("ann"), invitation("hank", "hank", "admin"), OPEN, change(12)),
    await store.list(inAnn("ann")),
    await store.revoke(inAnn("carl"), "inv_irec_frank", NOW + 13, change(13)),
    await store.revoke(inAnn("ann"), "inv_irec_none", NOW + 14, change(14)),
    await store.revoke(inAnn("ann"), "inv_irec_frank", NOW + 15, change(15)),
    await store.revoke(inAnn("ann"), "inv_irec_frank", NOW + 16, change(16)),
    await store.accept(actor("bob"), "hash_irec_none", NOW + 17, change(17), null),
    await store.accept(actor("carl"), "hash_irec_bob2", NOW + 18, change(18), null),
    await store.accept(actor("dan"), "hash_irec_dan", NOW + 19, change(19), null),
    await store.accept(actor("frank"), "hash_irec_frank", NOW + 20, change(20), null),
    await store.accept(actor("gina"), "hash_irec_gina", NOW + 21, change(21), null),
    await store.accept(actor("bob"), "hash_irec_bob2", NOW + 22, change(22), ["other@x.test"]),
    await store.admitsUnlisted("usr_irec_bob@example.test", listed, NOW + 23),
    // Off the list, as the accept that follows records.
    await store.accept(actor("bob"), "hash_irec_bob2", NOW + 24, change(24), listed),
    await store.accept(actor("bob"), "hash_irec_bob2", NOW + 25, change(25), listed),
    await store.admitsUnlisted("usr_irec_bob@example.test", listed, NOW + 26),
    await store.admitsUnlisted("usr_irec_dan@example.test", listed, NOW + 27),
    await store.admitsUnlisted("usr_irec_none@example.test", listed, NOW + 28),
    // A member who holds a pending invitation keeps their role.
    await env.CONTROL_DB.batch([member("wsp_irec_ann", "usr_irec_hank", "member")]).then(
      () => "joined",
    ),
    await store.accept(actor("hank"), "hash_irec_hank", NOW + 29, change(29), null),
    // A removed member's accepted invitation is used.
    await env.CONTROL_DB.batch([
      sql("DELETE FROM memberships WHERE user_id = 'usr_irec_bob'"),
    ]).then(() => "removed"),
    await store.accept(actor("bob"), "hash_irec_bob2", NOW + 30, change(30), null),
    // A closed workspace's invitation is not found.
    await env.CONTROL_DB.batch([
      sql(`INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by,
             issued_at, expires_at)
           VALUES ('inv_irec_shut', 'wsp_irec_shut', 'usr_irec_gina@example.test', 'member',
             'hash_irec_shut', 'usr_irec_ann', ${NOW}, ${NOW + WEEK})`),
    ]).then(() => "invited"),
    await store.accept(actor("gina"), "hash_irec_shut", NOW + 31, change(31), null),
    await store.deleteEnded(NOW + 32),
    await store.list(inAnn("ann")),
  ];
  // As JSON, so a write that answers nothing reads as null.
  expect(JSON.parse(JSON.stringify(outcomes))).toEqual(INVITATION_STORE_OUTCOMES);
  expect(sent(calls)).toEqual(sent(INVITATION_STORE_STATEMENTS));
});
