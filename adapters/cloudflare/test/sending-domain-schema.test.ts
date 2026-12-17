// SPDX-License-Identifier: AGPL-3.0-only
import {
  CLAIM_HOLDING_SENDING_DOMAIN_STATUSES,
  SENDING_DOMAIN_MANAGERS,
  SENDING_DOMAIN_REMOVAL_REASONS,
  SENDING_DOMAIN_STATUSES,
  SENDING_DOMAIN_WAITING_REASONS,
} from "@customer-lite/core";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createD1SenderSetupStore } from "../src/index";

// The control plane's sending-domain lifecycle, jobs, and alert outbox (ADR 0039, migration 0024):
// the constraints that hold whoever writes the rows.

const db = env.CONTROL_DB;
const hex = () => crypto.randomUUID().replaceAll("-", "");

async function workspace(): Promise<string> {
  const id = `wsp_${hex()}`;
  await db.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(id).run();
  return id;
}

interface Row {
  workspaceId: string;
  domain: string;
  status: string;
  managedBy?: string;
  ownershipToken?: string | null;
  removalReason?: string | null;
  waitingReason?: string | null;
  mailFromDomain?: string | null;
  dkimMissingChecks?: number;
}

async function insert(row: Row): Promise<string> {
  const id = `sdm_${hex()}`;
  const managedBy = row.managedBy ?? "runtime";
  await db
    .prepare(
      `INSERT INTO sending_domains
         (id, workspace_id, domain, status, managed_by, ownership_token, removal_reason,
          waiting_reason, mail_from_domain, dkim_missing_checks, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
    )
    .bind(
      id,
      row.workspaceId,
      row.domain,
      row.status,
      managedBy,
      row.ownershipToken !== undefined
        ? row.ownershipToken
        : managedBy === "runtime"
          ? hex()
          : null,
      row.removalReason !== undefined
        ? row.removalReason
        : row.status === "removing"
          ? "removed"
          : null,
      row.waitingReason ?? null,
      row.mailFromDomain !== undefined
        ? row.mailFromDomain
        : managedBy === "runtime"
          ? `bounce.${row.domain}`
          : null,
      row.dkimMissingChecks ?? 0,
    )
    .run();
  return id;
}

const domain = () => `${hex().slice(0, 12)}.example.test`;

describe("sending_domains (ADR 0039)", () => {
  it("takes every status core names for a runtime row, pending_dns and verified for an operator row, and no other", async () => {
    const ws = await workspace();
    for (const status of SENDING_DOMAIN_STATUSES) {
      await insert({ workspaceId: ws, domain: domain(), status, managedBy: "runtime" });
      const operator = insert({ workspaceId: ws, domain: domain(), status, managedBy: "operator" });
      if (status === "pending_dns" || status === "verified") await operator;
      else await expect(operator, status).rejects.toThrow(/CHECK constraint failed/);
    }
    await expect(insert({ workspaceId: ws, domain: domain(), status: "pending" })).rejects.toThrow(
      /CHECK constraint failed/,
    );
    expect(SENDING_DOMAIN_MANAGERS).toEqual(["runtime", "operator"]);
    await expect(
      insert({ workspaceId: ws, domain: domain(), status: "verified", managedBy: "user" }),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("holds a removal reason exactly while removing, one of those core names", async () => {
    const ws = await workspace();
    for (const removalReason of SENDING_DOMAIN_REMOVAL_REASONS) {
      await insert({ workspaceId: ws, domain: domain(), status: "removing", removalReason });
    }
    for (const [status, removalReason] of [
      ["removing", null],
      ["removing", "gone"],
      ["verified", "removed"],
    ] as const) {
      await expect(
        insert({ workspaceId: ws, domain: domain(), status, removalReason }),
      ).rejects.toThrow(/CHECK constraint failed/);
    }
  });

  it("gives every runtime row an ownership token, and no operator row one", async () => {
    const ws = await workspace();
    await expect(
      insert({
        workspaceId: ws,
        domain: domain(),
        status: "pending_ownership",
        ownershipToken: null,
      }),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(
      insert({
        workspaceId: ws,
        domain: domain(),
        status: "verified",
        managedBy: "operator",
        ownershipToken: hex(),
      }),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("holds a waiting reason, one of those core names, only while pending_ownership", async () => {
    const ws = await workspace();
    expect(SENDING_DOMAIN_WAITING_REASONS).toEqual(["sending_held", "no_plan", "domain_limit"]);
    for (const waitingReason of SENDING_DOMAIN_WAITING_REASONS) {
      await insert({
        workspaceId: ws,
        domain: domain(),
        status: "pending_ownership",
        waitingReason,
      });
    }
    await insert({ workspaceId: ws, domain: domain(), status: "pending_ownership" });
    for (const [status, waitingReason] of [
      ["pending_ownership", "domain_in_use"],
      ["failed", "sending_held"],
      ["verified", "no_plan"],
    ] as const) {
      await expect(
        insert({ workspaceId: ws, domain: domain(), status, waitingReason }),
      ).rejects.toThrow(/CHECK constraint failed/);
    }
  });

  it("records a MAIL FROM domain, one label under the domain, on every runtime row and no operator row", async () => {
    const ws = await workspace();
    for (const label of ["bounce", "mail-from"]) {
      const name = domain();
      await insert({
        workspaceId: ws,
        domain: name,
        status: "pending_ownership",
        mailFromDomain: `${label}.${name}`,
      });
    }
    const name = domain();
    for (const mailFromDomain of [
      null,
      name,
      `.${name}`,
      `a.b.${name}`,
      "bounce.other.example.test",
      `bounce${name}`,
    ]) {
      await expect(
        insert({ workspaceId: ws, domain: name, status: "pending_ownership", mailFromDomain }),
        String(mailFromDomain),
      ).rejects.toThrow(/CHECK constraint failed/);
    }
    await expect(
      insert({
        workspaceId: ws,
        domain: name,
        status: "verified",
        managedBy: "operator",
        mailFromDomain: `bounce.${name}`,
      }),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("counts the daily checks that missed the DKIM records, from zero", async () => {
    const ws = await workspace();
    await db
      .prepare(
        "INSERT INTO sending_domains (workspace_id, domain, status) VALUES (?, ?, 'verified')",
      )
      .bind(ws, domain())
      .run();
    expect(
      await db
        .prepare("SELECT dkim_missing_checks FROM sending_domains WHERE workspace_id = ?")
        .bind(ws)
        .first(),
    ).toEqual({ dkim_missing_checks: 0 });
    await insert({ workspaceId: ws, domain: domain(), status: "verified", dkimMissingChecks: 3 });
    await expect(
      insert({ workspaceId: ws, domain: domain(), status: "verified", dkimMissingChecks: -1 }),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("keeps one row per domain in a workspace", async () => {
    const ws = await workspace();
    const name = domain();
    await insert({ workspaceId: ws, domain: name, status: "pending_ownership" });
    await expect(insert({ workspaceId: ws, domain: name, status: "failed" })).rejects.toThrow(
      /UNIQUE constraint failed/,
    );
  });

  it.each(CLAIM_HOLDING_SENDING_DOMAIN_STATUSES)(
    "lets one workspace's runtime row in %s hold the claim, beside rows that hold none",
    async (held) => {
      const name = domain();
      await insert({ workspaceId: await workspace(), domain: name, status: held });
      for (const claim of CLAIM_HOLDING_SENDING_DOMAIN_STATUSES) {
        await expect(
          insert({ workspaceId: await workspace(), domain: name, status: claim }),
          claim,
        ).rejects.toThrow(/UNIQUE constraint failed/);
      }
      for (const status of ["pending_ownership", "expired", "failed"]) {
        await insert({ workspaceId: await workspace(), domain: name, status });
      }
      // Operator rows are not in the claim until the operator endpoints refuse a held domain.
      await insert({
        workspaceId: await workspace(),
        domain: name,
        status: "verified",
        managedBy: "operator",
      });
    },
  );
});

describe("provisioning_jobs (ADR 0039)", () => {
  const job = (values: {
    workspaceId: string;
    domainId: string | null;
    kind: string;
    id?: string;
  }) =>
    db
      .prepare(
        "INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at) VALUES (?, ?, ?, ?, 0)",
      )
      .bind(values.id ?? `pjb_${hex()}`, values.workspaceId, values.domainId, values.kind)
      .run();

  it("holds one job per domain, and one of each workspace kind per workspace", async () => {
    const ws = await workspace();
    const domainId = await insert({ workspaceId: ws, domain: domain(), status: "provisioning" });
    await job({ workspaceId: ws, domainId, kind: "create_domain" });
    await expect(job({ workspaceId: ws, domainId, kind: "remove_domain" })).rejects.toThrow(
      /UNIQUE constraint failed/,
    );
    await job({ workspaceId: ws, domainId: null, kind: "tenant" });
    await job({ workspaceId: ws, domainId: null, kind: "replicate" });
    await expect(job({ workspaceId: ws, domainId: null, kind: "replicate" })).rejects.toThrow(
      /UNIQUE constraint failed/,
    );
    // Another domain and another workspace have their own.
    const second = await insert({ workspaceId: ws, domain: domain(), status: "provisioning" });
    await job({ workspaceId: ws, domainId: second, kind: "create_domain" });
    await job({ workspaceId: await workspace(), domainId: null, kind: "replicate" });
  });

  it("takes every domain job kind ADR 0039 names, set_mail_from among them", async () => {
    const ws = await workspace();
    for (const kind of [
      "check_ownership",
      "create_domain",
      "set_mail_from",
      "associate",
      "check_verification",
      "check_integrity",
      "remove_domain",
    ]) {
      const domainId = await insert({ workspaceId: ws, domain: domain(), status: "provisioning" });
      await job({ workspaceId: ws, domainId, kind });
    }
  });

  it("names a domain for a domain job only, of a kind ADR 0039 names", async () => {
    const ws = await workspace();
    const domainId = await insert({ workspaceId: ws, domain: domain(), status: "pending_dns" });
    await expect(
      job({ workspaceId: ws, domainId: null, kind: "check_verification" }),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(job({ workspaceId: ws, domainId, kind: "tenant" })).rejects.toThrow(
      /CHECK constraint failed/,
    );
    await expect(job({ workspaceId: ws, domainId, kind: "send" })).rejects.toThrow(
      /CHECK constraint failed/,
    );
    // Its domain must exist in the job's own workspace, and outlives none of its jobs.
    await expect(
      job({ workspaceId: ws, domainId: `sdm_${hex()}`, kind: "check_verification" }),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    const elsewhere = await insert({
      workspaceId: await workspace(),
      domain: domain(),
      status: "pending_dns",
    });
    await expect(
      job({ workspaceId: ws, domainId: elsewhere, kind: "check_verification" }),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await job({ workspaceId: ws, domainId, kind: "check_verification" });
    await expect(
      db.prepare("DELETE FROM sending_domains WHERE id = ?").bind(domainId).run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });
});

describe("provisioning_alerts (ADR 0039)", () => {
  it("names a domain by an ID it does not reference, and starts unraised", async () => {
    const ws = await workspace();
    const { meta } = await db
      .prepare(
        `INSERT INTO provisioning_alerts (workspace_id, domain_id, condition, provider_reason, occurred_at)
         VALUES (?, ?, 'provisioning:remove_domain:failed', 'NotFoundException', 5)`,
      )
      .bind(ws, `sdm_${hex()}`)
      .run();
    expect(
      await db
        .prepare("SELECT raised_at FROM provisioning_alerts WHERE id = ?")
        .bind(meta.last_row_id)
        .first(),
    ).toEqual({ raised_at: null });
  });
});

describe("an operator row written through SenderSetupStore (ADR 0039)", () => {
  it("keeps its ID and first verification time, and clears that time while pending_dns", async () => {
    const store = createD1SenderSetupStore(db);
    const ws = await workspace();
    const name = domain();
    const put = (id: string, status: "pending_dns" | "verified", at: number) =>
      store.putOperatorSendingDomain(ws, name, { id, status, at, parents: [] }, null);
    const row = () =>
      db
        .prepare(
          `SELECT id, status, managed_by, verified_at, created_at, updated_at
           FROM sending_domains WHERE workspace_id = ? AND domain = ?`,
        )
        .bind(ws, name)
        .first();
    const first = `sdm_${hex()}`;
    await put(first, "pending_dns", 10);
    expect(await row()).toEqual({
      id: first,
      status: "pending_dns",
      managed_by: "operator",
      verified_at: null,
      created_at: 10,
      updated_at: 10,
    });
    await put(`sdm_${hex()}`, "verified", 20);
    await put(`sdm_${hex()}`, "verified", 30);
    expect(await row()).toMatchObject({
      id: first,
      verified_at: 20,
      created_at: 10,
      updated_at: 30,
    });
    await put(`sdm_${hex()}`, "pending_dns", 40);
    expect(await row()).toMatchObject({ id: first, verified_at: null, updated_at: 40 });
    await put(`sdm_${hex()}`, "verified", 50);
    expect(await row()).toMatchObject({ id: first, verified_at: 50 });
  });

  it("records the verification time of a row whose first write verifies it", async () => {
    const store = createD1SenderSetupStore(db);
    const ws = await workspace();
    const name = domain();
    await store.putOperatorSendingDomain(
      ws,
      name,
      { id: `sdm_${hex()}`, status: "verified", at: 7, parents: [] },
      null,
    );
    expect(
      await db
        .prepare("SELECT verified_at FROM sending_domains WHERE workspace_id = ? AND domain = ?")
        .bind(ws, name)
        .first(),
    ).toEqual({ verified_at: 7 });
  });
});
