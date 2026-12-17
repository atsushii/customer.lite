// SPDX-License-Identifier: AGPL-3.0-only
import { parentDomainsOf, type OperatorRecordedSendingDomainStatus } from "@customer-lite/core";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1SenderSetupStore } from "../src/index";
import {
  SENDER_SETUP_STORE_OUTCOMES,
  SENDER_SETUP_STORE_STATEMENTS,
} from "./sender-setup-store.statements";
import { normalizeCalls, recordStatements, type SentCall } from "./statement-recorder";

// The SQL the D1 SenderSetupStore sends, against the baseline recorded from the store before it
// moved to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from
// formatting. D1 runs a statement sent alone, by `all`, `first`, `run`, or as a batch of one, as
// one implicit transaction, so calls compare as batches of several statements or single statements.

const sent = (calls: readonly SentCall[]) =>
  normalizeCalls(calls).map(({ call, statements }) => ({
    call: call === "batch" && statements.length > 1 ? "batch" : "single",
    statements,
  }));
const sql = (query: string) => env.CONTROL_DB.prepare(query);

const REGIONS = { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1", "ap-southeast-2"] };

it("sends the SQL of its baseline, apart from formatting", async () => {
  const runtime = (workspace: string, id: string, domain: string, status: string) =>
    sql(
      `INSERT INTO sending_domains
         (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
          removal_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'runtime', 'token', ?, ?, 0, 0)`,
    ).bind(
      id,
      workspace,
      domain,
      status,
      `bounce.${domain}`,
      status === "removing" ? "removed" : null,
    );
  await env.CONTROL_DB.batch([
    sql("INSERT INTO workspaces (id, name, created_at) VALUES ('wsp_srec_a', 'Acme', 0)"),
    sql("INSERT INTO workspaces (id, name, created_at) VALUES ('wsp_srec_b', 'Beta', 0)"),
    sql("INSERT INTO workspaces (id, name, created_at) VALUES ('wsp_srec_gone', 'Gone', 0)"),
    sql(
      "INSERT INTO projects (id, workspace_id, created_at) VALUES ('prj_srec_a2', 'wsp_srec_a', 0)",
    ),
    sql(
      "INSERT INTO projects (id, workspace_id, created_at) VALUES ('prj_srec_a1', 'wsp_srec_a', 0)",
    ),
    runtime("wsp_srec_a", "sdm_srec_own", "own.srec.test", "verified"),
    runtime("wsp_srec_b", "sdm_srec_held", "held.srec.test", "pending_dns"),
    runtime("wsp_srec_b", "sdm_srec_parent", "srec.test", "verified"),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1SenderSetupStore(db);
  const put = (
    workspace: string,
    domain: string,
    status: OperatorRecordedSendingDomainStatus,
    n: number,
    region: string | null = "eu-west-1",
  ) =>
    store.putOperatorSendingDomain(
      workspace,
      domain,
      { id: `sdm_srec_${n}`, status, at: 1_000 + n, parents: parentDomainsOf(domain) },
      region,
    );

  const outcomes = [
    await store.replicaOf("wsp_srec_a"),
    await store.replicaOf("wsp_srec_none"),
    await store.listProjects("wsp_srec_a"),
    await store.listProjects("wsp_srec_none"),
    await store.listWorkspaceIds(),
    await put("wsp_srec_a", "mail.acme.test", "pending_dns", 1),
    // The same domain again, verified: the row keeps its ID and gets a verification time.
    await put("wsp_srec_a", "mail.acme.test", "verified", 2, null),
    // Verified again: the first verification time stays.
    await put("wsp_srec_a", "mail.acme.test", "verified", 3),
    await put("wsp_srec_a", "other.acme.test", "verified", 4),
    // A runtime row of the workspace, another workspace's claim, and a parent another verified.
    await put("wsp_srec_a", "own.srec.test", "verified", 5),
    await put("wsp_srec_a", "held.srec.test", "verified", 6),
    await put("wsp_srec_a", "sub.srec.test", "verified", 7),
    await put("wsp_srec_none", "mail.none.test", "verified", 8),
    await store.replicaOf("wsp_srec_a"),
    await store.deleteOperatorSendingDomain("wsp_srec_a", "other.acme.test", "ap-southeast-2"),
    await store.deleteOperatorSendingDomain("wsp_srec_a", "own.srec.test", null),
    await store.deleteOperatorSendingDomain("wsp_srec_none", "mail.none.test", null),
    await store.setProviderTenant("wsp_srec_b", "tenant_b", null, REGIONS),
    await store.setProviderTenant("wsp_srec_b", "tenant_b2", "us-east-1", REGIONS),
    await store.setProviderTenant("wsp_srec_b", "tenant_b3", "ap-southeast-2", REGIONS),
    await store.setProviderTenant("wsp_srec_b", null, "us-east-1", REGIONS),
    await store.setProviderTenant("wsp_srec_gone", "tenant_g", null, null),
    await store.setProviderTenant("wsp_srec_none", "tenant_n", null, REGIONS),
    await store.assignProviderRegion("wsp_srec_gone", "eu-west-1").then(() => "assigned"),
    await store.assignProviderRegion("wsp_srec_gone", "ap-southeast-2").then(() => "assigned"),
    await store.claimClosureMail("wsp_srec_b"),
    await store.closeWorkspace("wsp_srec_b", 5_000),
    // A second close keeps the first closing time.
    await store.closeWorkspace("wsp_srec_b", 6_000),
    await store.closeWorkspace("wsp_srec_none", 5_000),
    await store.replicaOf("wsp_srec_b"),
    await store.claimClosureMail("wsp_srec_b"),
    await store.claimClosureMail("wsp_srec_b"),
    // A release of another closure leaves the claim; its own releases it.
    await store.releaseClosureMail("wsp_srec_b", 6_000).then(() => "released"),
    await store.claimClosureMail("wsp_srec_b"),
    await store.releaseClosureMail("wsp_srec_b", 5_000).then(() => "released"),
    await store.claimClosureMail("wsp_srec_b"),
    await store.reopenWorkspace("wsp_srec_b"),
    await store.reopenWorkspace("wsp_srec_none"),
    await store.closeWorkspace("wsp_srec_gone", 7_000),
    await env.CONTROL_DB.batch([
      sql("UPDATE workspaces SET purge_started_at = 8000 WHERE id = 'wsp_srec_gone'"),
    ]).then(() => "purge started"),
    await store.reopenWorkspace("wsp_srec_gone"),
    await put("wsp_srec_gone", "mail.gone.test", "verified", 9),
    await store.setProviderTenant("wsp_srec_gone", "tenant_g2", null, null),
    await store.setProviderTenant("wsp_srec_gone", null, null, null),
    await store.replicaOf("wsp_srec_gone"),
  ];
  // As JSON, so a write that answers nothing reads as null.
  expect(JSON.parse(JSON.stringify(outcomes))).toEqual(SENDER_SETUP_STORE_OUTCOMES);
  expect(sent(calls)).toEqual(sent(SENDER_SETUP_STORE_STATEMENTS));
});
