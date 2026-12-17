// SPDX-License-Identifier: AGPL-3.0-only
import { createDurableObjectProjectExecutor } from "@customer-lite/adapter-cloudflare";
import { sendingDomainOfInput, type ProjectCommands } from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, callAction, makeLive, seedIsolationFixture, type TestProject } from "./fixture";
import { applyGrantEnv, grantFor } from "./grants";
import { addMembership, asUser, signInUser, type SessionUser } from "./session";
import { abuseScreen, envOverrides } from "./worker";

// The sendingDomains.* actions on the Cloudflare target (ADR 0039, "API actions", and its
// amendments of 2026-11-28 and 2026-11-29): a workspace admin adds, checks, and removes the
// workspace's own domains by session or MCP connection; any member and a project key read them;
// another workspace's are never seen; an installation that provisions by hand only reads.

beforeEach(() => {
  applyGrantEnv();
  envOverrides.PROVIDER_PROVISIONING = "fake";
});

let names = 0;
/** A domain no other test adds: the claim is installation-wide. */
const freshDomain = () =>
  `d${(names += 1)}x${crypto.randomUUID().slice(0, 8)}.example.test`.toLowerCase();

async function setUp() {
  const { p1, p2, p3 } = await seedIsolationFixture();
  const admin = await signInUser("admin");
  const member = await signInUser("member");
  await addMembership(p1.workspaceId, admin.userId, "admin");
  await addMembership(p1.workspaceId, member.userId, "member");
  const as = (user: SessionUser, method: string, path: string, body?: unknown) =>
    asUser(user, method, path, {
      workspace: p1.workspaceId,
      ...(body === undefined ? {} : { body }),
    });
  const add = (domain: string, user = admin) =>
    as(user, "POST", "/api/sending-domains", { domain });
  return { p1, p2, p3, admin, member, as, add };
}

describe("sendingDomains.add", () => {
  it("reads the domain leniently: an address, a URL, upper case, and a trailing dot, under workerd", () => {
    for (const [input, domain] of [
      ["jane@Example.com", "example.com"],
      ["https://example.com/pricing?x=1#top", "example.com"],
      ["  EXAMPLE.com.  ", "example.com"],
      ["http://Mail.Example.com:8443/", "mail.example.com"],
      ["mailto:jane@mail.example.com", "mail.example.com"],
      ["Bücher.example", "xn--bcher-kva.example"],
      ["localhost", null],
      ["https://", null],
      ["192.0.2.1", null],
    ] as const) {
      expect(sendingDomainOfInput(input), input).toBe(domain);
    }
  });

  it("adds the domain in pending_ownership with its TXT record, by its full name and its host", async () => {
    const t = await setUp();
    const domain = freshDomain();
    const added = await t.add(`https://Jane@${domain.toUpperCase()}./pricing`);
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({
      domain,
      status: "pending_ownership",
      managedBy: "runtime",
      mailFromDomain: `bounce.${domain}`,
      records: [
        {
          purpose: "ownership",
          type: "TXT",
          name: `_customer-lite.${domain}`,
          host: "_customer-lite",
          value: expect.stringMatching(/^customer-lite-domain-verification=dv_/),
          priority: null,
          required: true,
          state: "unchecked",
        },
      ],
    });
    expect(added.body.id).toMatch(/^sdm_/);
    // Again: the same domain, unchanged, with the same record (the runner, woken, may have checked it).
    const again = await t.add(domain);
    expect(again.body).toMatchObject({
      id: added.body.id,
      records: [{ name: added.body.records[0].name, value: added.body.records[0].value }],
    });
    // The job for the runner, and the default Region given to the workspace with it.
    const job = await env.CONTROL_DB.prepare(
      "SELECT kind FROM provisioning_jobs WHERE domain_id = ?",
    )
      .bind(added.body.id)
      .first<{ kind: string }>();
    expect(job).toEqual({ kind: "check_ownership" });
    const ws = await env.CONTROL_DB.prepare("SELECT provider_region FROM workspaces WHERE id = ?")
      .bind(t.p1.workspaceId)
      .first<{ provider_region: string | null }>();
    expect(ws?.provider_region).toBe("eu-west-1");
  });

  it("answers validation_error for no domain, and sending_domain_refused for a public suffix", async () => {
    const t = await setUp();
    expect(await t.add("not a domain")).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error", issues: [{ path: "domain" }] } },
    });
    expect(await t.add("co.uk")).toMatchObject({
      status: 422,
      body: { error: { code: "sending_domain_refused" } },
    });
  });

  it("is for workspace admins: a member, a project key, and a read-only MCP connection are refused", async () => {
    const t = await setUp();
    expect((await t.add(freshDomain(), t.member)).body.error.code).toBe("forbidden");
    const byKey = await callAction("rest", t.p1, "sendingDomains.add", { domain: freshDomain() });
    expect(byKey).toMatchObject({ ok: false, body: { error: { code: "forbidden" } } });
    const readOnly = await grantFor(t.admin, t.p1, ["read"]);
    const byReader = await callAction("mcp", readOnly, "sendingDomains.add", {
      domain: freshDomain(),
    });
    expect(byReader).toMatchObject({ ok: false, body: { error: { code: "forbidden" } } });
    // A member cannot even grant an assistant `admin`; a grant's scopes are also cut to its
    // user's current role at every call, which session-principal.test.ts covers.
    await expect(grantFor(t.member, t.p1, ["read", "admin"])).rejects.toThrow("scope_not_allowed");
    // An admin's MCP connection with `admin` adds.
    const adminGrant = await grantFor(t.admin, t.p1, ["read", "admin"]);
    const domain = freshDomain();
    const added = await callAction("mcp", adminGrant, "sendingDomains.add", { domain });
    expect(added).toMatchObject({ ok: true, body: { domain, status: "pending_ownership" } });
    // The same grant, once its user is only a member: scope ∩ the current role.
    await env.CONTROL_DB.prepare(
      "UPDATE memberships SET role = 'member' WHERE workspace_id = ? AND user_id = ?",
    )
      .bind(t.p1.workspaceId, t.admin.userId)
      .run();
    expect(
      (await callAction("mcp", adminGrant, "sendingDomains.add", { domain: freshDomain() })).body
        .error.code,
    ).toBe("forbidden");
    expect((await callAction("mcp", adminGrant, "sendingDomains.list", {})).ok).toBe(true);
  });

  it("answers rate_limited past the adds a day and domain_limit_reached past the unverified domains", async () => {
    const t = await setUp();
    envOverrides.SENDING_DOMAINS_ADDED_PER_DAY = "1";
    expect((await t.add(freshDomain())).status).toBe(200);
    expect(await t.add(freshDomain())).toMatchObject({
      status: 429,
      body: { error: { code: "rate_limited" } },
    });
    delete envOverrides.SENDING_DOMAINS_ADDED_PER_DAY;
    envOverrides.SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE = "1";
    const claimed = (await t.add(freshDomain())).body.id as string;
    await env.CONTROL_DB.prepare("UPDATE sending_domains SET status = 'pending_dns' WHERE id = ?")
      .bind(claimed)
      .run();
    expect(await t.add(freshDomain())).toMatchObject({
      status: 422,
      body: { error: { code: "domain_limit_reached" } },
    });
  });

  it("checks the limits before the screen, and counts a refused add as one of the day's", async () => {
    const t = await setUp();
    envOverrides.SENDING_DOMAINS_ADDED_PER_DAY = "1";
    const screened: string[] = [];
    abuseScreen.current = {
      screenSendingDomain: async ({ domain }) => {
        screened.push(domain);
        return { decision: "refuse", reason: "lookalike" };
      },
    };
    expect((await t.add(freshDomain())).body.error.code).toBe("sending_domain_refused");
    abuseScreen.current = {
      screenSendingDomain: async ({ domain }) => {
        screened.push(domain);
        return { decision: "allow" };
      },
    };
    // The refusal used the day's one add, so the screen is not asked about the next name.
    expect(await t.add(freshDomain())).toMatchObject({
      status: 429,
      body: { error: { code: "rate_limited" } },
    });
    expect(screened).toHaveLength(1);
  });

  it("answers conflict for a domain being removed, and starts an expired one again with a new token", async () => {
    const t = await setUp();
    const domain = freshDomain();
    const first = await t.add(domain);
    const id = first.body.id as string;
    const token = first.body.records[0].value as string;
    await env.CONTROL_DB.prepare(
      "UPDATE sending_domains SET status = 'removing', removal_reason = 'removed' WHERE id = ?",
    )
      .bind(id)
      .run();
    let screened = 0;
    abuseScreen.current = {
      screenSendingDomain: async () => {
        screened += 1;
        return { decision: "allow" };
      },
    };
    expect(await t.add(domain)).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    // Answered before the screen, which is never asked about a domain the workspace holds.
    expect(screened).toBe(0);
    await env.CONTROL_DB.prepare(
      "UPDATE sending_domains SET status = 'expired', removal_reason = NULL WHERE id = ?",
    )
      .bind(id)
      .run();
    const again = await t.add(domain);
    expect(again).toMatchObject({ status: 200, body: { id, status: "pending_ownership" } });
    expect(again.body.records[0].value).not.toBe(token);
  });

  it("refuses a domain the screen refuses, and fails closed with an operator alert, logging no domain", async () => {
    const t = await setUp();
    abuseScreen.current = {
      screenSendingDomain: async () => ({ decision: "refuse", reason: "lookalike" }),
    };
    const refused = freshDomain();
    expect(await t.add(refused)).toMatchObject({
      status: 422,
      body: { error: { code: "sending_domain_refused" } },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    abuseScreen.current = {
      screenSendingDomain: async () => {
        throw new Error("screen down");
      },
    };
    const failed = freshDomain();
    expect((await t.add(failed)).body.error.code).toBe("sending_domain_refused");
    const logged = JSON.stringify(log.mock.calls);
    log.mockRestore();
    expect(logged).not.toContain(failed);
    expect(logged).not.toContain(refused);
    const { results } = await env.CONTROL_DB.prepare(
      "SELECT condition, domain_id FROM provisioning_alerts WHERE workspace_id = ?",
    )
      .bind(t.p1.workspaceId)
      .all();
    expect(results).toEqual([{ condition: "provisioning:screening:failed", domain_id: null }]);
    const rows = await env.CONTROL_DB.prepare(
      "SELECT COUNT(*) AS n FROM sending_domains WHERE domain IN (?, ?)",
    )
      .bind(refused, failed)
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("answers provisioning_unavailable where the installation provisions by hand; reads still work", async () => {
    const t = await setUp();
    const domain = freshDomain();
    const id = (await t.add(domain)).body.id as string;
    for (const mode of ["manual", undefined] as const) {
      if (mode === undefined) delete envOverrides.PROVIDER_PROVISIONING;
      else envOverrides.PROVIDER_PROVISIONING = mode;
      expect(await t.add(freshDomain())).toMatchObject({
        status: 503,
        body: { error: { code: "provisioning_unavailable" } },
      });
      expect((await t.as(t.admin, "POST", `/api/sending-domains/${id}/verify`, {})).status).toBe(
        503,
      );
      expect((await t.as(t.admin, "POST", `/api/sending-domains/${id}/remove`, {})).status).toBe(
        503,
      );
      expect((await t.as(t.member, "GET", `/api/sending-domains/${id}`)).status).toBe(200);
    }
  });
});

describe("a provisioning setting the Worker refuses", () => {
  it("fails the writes with internal_error and a log line naming it, and leaves the reads serving", async () => {
    const t = await setUp();
    envOverrides.MAIL_FROM_LABEL = "Mail.From";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const domain = freshDomain();
    expect(await t.add(domain)).toMatchObject({
      status: 500,
      body: { error: { code: "internal_error" } },
    });
    expect(JSON.stringify(log.mock.calls)).toContain("MAIL_FROM_LABEL");
    expect(JSON.stringify(log.mock.calls)).not.toContain(domain);
    log.mockRestore();
    expect((await t.as(t.member, "GET", "/api/sending-domains")).status).toBe(200);
  });
});

describe("sendingDomains.list and get", () => {
  it("show the workspace's domains to its members and its projects' keys, never another workspace's", async () => {
    const t = await setUp();
    const domain = freshDomain();
    const id = (await t.add(domain)).body.id as string;
    const listed = await t.as(t.member, "GET", "/api/sending-domains");
    expect(listed.status).toBe(200);
    // The operator's example.test, and the domain added.
    expect(listed.body.sendingDomains.map((d: { domain: string }) => d.domain)).toEqual(
      expect.arrayContaining(["example.test", domain]),
    );
    // A key of the other project of the workspace reads it, over REST and MCP.
    for (const surface of ["rest", "mcp"] as const) {
      expect(await callAction(surface, t.p2, "sendingDomains.get", { domainId: id })).toMatchObject(
        { ok: true, body: { id, domain } },
      );
    }
    // Another workspace's key: not found, and not in its list.
    expect(await callAction("rest", t.p3, "sendingDomains.get", { domainId: id })).toMatchObject({
      ok: false,
      body: { error: { code: "not_found" } },
    });
    const elsewhere = await callAction("mcp", t.p3, "sendingDomains.list", {});
    expect(JSON.stringify(elsewhere.body)).not.toContain(domain);
  });
});

describe("sendingDomains.verify", () => {
  it("returns the domain, and answers conflict for one that expired", async () => {
    const t = await setUp();
    const id = (await t.add(freshDomain())).body.id as string;
    const verified = await t.as(t.admin, "POST", `/api/sending-domains/${id}/verify`, {});
    expect(verified).toMatchObject({ status: 200, body: { id, status: "pending_ownership" } });
    expect((await t.as(t.member, "POST", `/api/sending-domains/${id}/verify`, {})).status).toBe(
      403,
    );
    await env.CONTROL_DB.prepare("UPDATE sending_domains SET status = 'expired' WHERE id = ?")
      .bind(id)
      .run();
    expect(await t.as(t.admin, "POST", `/api/sending-domains/${id}/verify`, {})).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
  });
});

// ADR 0077: a domain that failed for a provider's code answers in provider-neutral words.
describe("sendingDomains.verify of a domain that failed for a provider's code", () => {
  it("names no provider code, in the error or the domain", async () => {
    const t = await setUp();
    const id = (await t.add(freshDomain())).body.id as string;
    await env.CONTROL_DB.prepare(
      "UPDATE sending_domains SET status = 'failed', failure_reason = 'provider_auth' WHERE id = ?",
    )
      .bind(id)
      .run();
    const refused = await t.as(t.admin, "POST", `/api/sending-domains/${id}/verify`, {});
    expect(refused).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(JSON.stringify(refused.body)).not.toContain("provider_auth");
    expect(refused.body.error.message).toContain("setup_failed");
    const got = await t.as(t.admin, "GET", `/api/sending-domains/${id}`);
    expect(got.body).toMatchObject({ status: "failed", failureReason: "setup_failed" });
    expect(JSON.stringify(got.body)).not.toContain("provider_auth");
  });
});

describe("sendingDomains.verify's schedule", () => {
  const FAR = () => Date.now() + 10 * 86_400_000;
  async function jobOf(id: string) {
    return env.CONTROL_DB.prepare(
      "SELECT kind, step, next_at FROM provisioning_jobs WHERE domain_id = ?",
    )
      .bind(id)
      .first<{ kind: string; step: string | null; next_at: number }>();
  }
  async function setJob(id: string, set: { step?: string | null; kind?: string; status?: string }) {
    const far = FAR();
    await env.CONTROL_DB.prepare(
      "UPDATE provisioning_jobs SET next_at = ?, kind = COALESCE(?, kind), step = ? WHERE domain_id = ?",
    )
      .bind(far, set.kind ?? null, set.step ?? null, id)
      .run();
    if (set.status !== undefined) {
      await env.CONTROL_DB.prepare("UPDATE sending_domains SET status = ? WHERE id = ?")
        .bind(set.status, id)
        .run();
    }
    return far;
  }
  /** Waits for the check `add` woke the runner for, so it cannot land between a set-up and a call. */
  async function checkedByRunner(id: string) {
    for (let i = 0; i < 200; i++) {
      const row = await env.CONTROL_DB.prepare(
        "SELECT last_checked_at AS at FROM sending_domains WHERE id = ?",
      )
        .bind(id)
        .first<{ at: number | null }>();
      if (row?.at != null) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("the runner did not check the domain");
  }
  /** A domain added, once the runner's first check of it is done, as if never checked since. */
  async function added(t: Awaited<ReturnType<typeof setUp>>) {
    const id = (await t.add(freshDomain())).body.id as string;
    await checkedByRunner(id);
    await env.CONTROL_DB.prepare("UPDATE sending_domains SET last_checked_at = NULL WHERE id = ?")
      .bind(id)
      .run();
    return id;
  }
  const verify = (t: Awaited<ReturnType<typeof setUp>>, id: string) =>
    t.as(t.admin, "POST", `/api/sending-domains/${id}/verify`, {});

  it("brings the DNS check forward and says it is queued, but not within a minute of the last check, which it says too", async () => {
    const t = await setUp();
    const id = await added(t);
    const far = await setJob(id, {});
    const queued = await verify(t, id);
    expect(queued).toMatchObject({
      status: 200,
      body: { id, check: { outcome: "queued", nextAllowedAt: null } },
    });
    // Due now, or already run by the woken runner and due again sooner.
    expect((await jobOf(id))?.next_at).toBeLessThan(far);
    // The check verify queued lands before the set-up below, never after it.
    await checkedByRunner(id);
    const later = await setJob(id, {});
    const checkedAt = Date.now();
    await env.CONTROL_DB.prepare("UPDATE sending_domains SET last_checked_at = ? WHERE id = ?")
      .bind(checkedAt, id)
      .run();
    const recent = await verify(t, id);
    expect(recent).toMatchObject({
      status: 200,
      body: {
        lastCheckedAt: checkedAt,
        check: { outcome: "checked_recently", nextAllowedAt: checkedAt + 60_000 },
      },
    });
    expect((await jobOf(id))?.next_at).toBe(later);
  });

  it("says a check already due is queued, and wakes the runner for it", async () => {
    const t = await setUp();
    const id = (await t.add(freshDomain())).body.id as string;
    const due = Date.now() - 1_000;
    await checkedByRunner(id);
    // Due now, and never checked as far as the domain says.
    await env.CONTROL_DB.prepare("UPDATE provisioning_jobs SET next_at = ? WHERE domain_id = ?")
      .bind(due, id)
      .run();
    await env.CONTROL_DB.prepare("UPDATE sending_domains SET last_checked_at = NULL WHERE id = ?")
      .bind(id)
      .run();
    expect((await verify(t, id)).body.check).toEqual({ outcome: "queued", nextAllowedAt: null });
    // The runner was woken for it: its alarm was set for the later time it scheduled.
    await checkedByRunner(id);
  });

  it("says a check a runner holds is queued without moving it, unless the last check was within a minute", async () => {
    const t = await setUp();
    const id = (await t.add(freshDomain())).body.id as string;
    await checkedByRunner(id);
    const far = await setJob(id, {});
    const lease = (until: number) =>
      env.CONTROL_DB.prepare(
        "UPDATE provisioning_jobs SET lease_owner = 'lse_x', lease_expires_at = ? WHERE domain_id = ?",
      )
        .bind(until, id)
        .run();
    const checkedAt = async (at: number | null) =>
      env.CONTROL_DB.prepare("UPDATE sending_domains SET last_checked_at = ? WHERE id = ?")
        .bind(at, id)
        .run();
    await checkedAt(null);
    await lease(Date.now() + 120_000);
    expect((await verify(t, id)).body.check).toEqual({ outcome: "queued", nextAllowedAt: null });
    expect((await jobOf(id))?.next_at).toBe(far);
    // Within a minute of the last check, the limit comes first: nothing is queued or woken.
    const at = Date.now();
    await checkedAt(at);
    expect((await verify(t, id)).body.check).toEqual({
      outcome: "checked_recently",
      nextAllowedAt: at + 60_000,
    });
  });

  it("never moves a step that calls the provider, and says the domain's checks keep their schedule", async () => {
    const t = await setUp();
    const id = await added(t);
    for (const step of ["poll:2", "probe"]) {
      const far = await setJob(id, { kind: "check_verification", step, status: "pending_dns" });
      const answer = await verify(t, id);
      expect(answer).toMatchObject({
        status: 200,
        body: { check: { outcome: "on_schedule", nextAllowedAt: null } },
      });
      expect(await jobOf(id)).toEqual({ kind: "check_verification", step, next_at: far });
    }
  });

  it("says a domain with no DNS check to bring forward keeps its schedule, however recently it was checked", async () => {
    const t = await setUp();
    const id = await added(t);
    const far = await setJob(id, { kind: "check_integrity", status: "verified" });
    await env.CONTROL_DB.prepare("UPDATE sending_domains SET last_checked_at = ? WHERE id = ?")
      .bind(Date.now(), id)
      .run();
    expect((await verify(t, id)).body.check).toEqual({
      outcome: "on_schedule",
      nextAllowedAt: null,
    });
    expect((await jobOf(id))?.next_at).toBe(far);
  });

  it("says an operator's domain keeps its schedule, moving nothing", async () => {
    const t = await setUp();
    const listed = await t.as(t.admin, "GET", "/api/sending-domains");
    const operatorRow = listed.body.sendingDomains.find(
      (d: { domain: string }) => d.domain === "example.test",
    );
    expect(await verify(t, operatorRow.id)).toMatchObject({
      status: 200,
      body: { id: operatorRow.id, check: { outcome: "on_schedule", nextAllowedAt: null } },
    });
  });

  it("answers not_found to another workspace's admin, by session or MCP connection, moving nothing", async () => {
    const t = await setUp();
    const id = (await t.add(freshDomain())).body.id as string;
    const far = await setJob(id, {});
    const other = await signInUser("other");
    await addMembership(t.p3.workspaceId, other.userId, "admin");
    for (const action of ["verify", "remove"]) {
      expect(
        await asUser(other, "POST", `/api/sending-domains/${id}/${action}`, {
          workspace: t.p3.workspaceId,
          body: {},
        }),
      ).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    }
    const grant = await grantFor(other, t.p3, ["read", "admin"]);
    for (const name of ["sendingDomains.verify", "sendingDomains.remove"]) {
      expect((await callAction("mcp", grant, name, { domainId: id })).body.error.code).toBe(
        "not_found",
      );
    }
    expect((await jobOf(id))?.next_at).toBe(far);
    const row = await env.CONTROL_DB.prepare("SELECT status FROM sending_domains WHERE id = ?")
      .bind(id)
      .first<{ status: string }>();
    expect(row?.status).toBe("pending_ownership");
  });
});

describe("sendingDomains.remove", () => {
  /** Marks the domain verified and gives it to the project stores, as the runner would. */
  async function verify(project: TestProject, id: string, domain: string) {
    await env.CONTROL_DB.prepare(
      "UPDATE sending_domains SET status = 'verified', identity_created_at = 1 WHERE id = ?",
    )
      .bind(id)
      .run();
    const executor = createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS);
    await executor.execute(
      scopeForTest(project.workspaceId, project.projectId),
      "replaceSenderReplica",
      {
        version: 1_000,
        providerTenant: null,
        providerRegion: "eu-west-1",
        verifiedDomains: ["example.test", domain],
        workspaceState: "open",
      },
    );
  }

  it("deletes a domain not yet claimed", async () => {
    const t = await setUp();
    const id = (await t.add(freshDomain())).body.id as string;
    expect(await t.as(t.admin, "POST", `/api/sending-domains/${id}/remove`, {})).toMatchObject({
      status: 200,
      body: { outcome: "deleted", sendingDomain: null },
    });
    expect((await t.as(t.admin, "GET", `/api/sending-domains/${id}`)).status).toBe(404);
  });

  it("refuses with domain_in_use_by_sends while an active workflow sends from the domain, naming it", async () => {
    const t = await setUp();
    const domain = freshDomain();
    const id = (await t.add(domain)).body.id as string;
    await verify(t.p2, id, domain);
    const saved = await api(t.p2, "PUT", "/api/workflows/welcome", {
      name: "Welcome",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [
          { id: "mail", type: "send_email", from: `team@${domain}`, subject: "Hi", body: "Hello" },
        ],
      },
    });
    expect(saved.status).toBe(200);
    await makeLive(t.p2, "welcome");
    const refused = await t.as(t.admin, "POST", `/api/sending-domains/${id}/remove`, {});
    expect(refused).toMatchObject({
      status: 409,
      body: { error: { code: "domain_in_use_by_sends" } },
    });
    expect(refused.body.error.message).toContain(`welcome (project ${t.p2.projectId})`);
    // Paused, the workflow no longer keeps it.
    expect((await api(t.p2, "POST", "/api/workflows/welcome/pause", {})).status).toBe(200);
    expect(await t.as(t.admin, "POST", `/api/sending-domains/${id}/remove`, {})).toMatchObject({
      status: 200,
      body: { outcome: "removing", sendingDomain: { id, status: "removing" } },
    });
  });

  it("checks the sends only of a verified domain, and returns a domain already removing unchanged", async () => {
    const t = await setUp();
    const domain = freshDomain();
    const id = (await t.add(domain)).body.id as string;
    await verify(t.p2, id, domain);
    const saved = await api(t.p2, "PUT", "/api/workflows/notice", {
      name: "Notice",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [
          { id: "mail", type: "send_email", from: `team@${domain}`, subject: "Hi", body: "Hello" },
        ],
      },
    });
    expect(saved.status).toBe(200);
    await makeLive(t.p2, "notice");
    // Back to pending_dns in the control database (as after a provider revocation), it sends
    // nothing, so the workflow does not keep it.
    await env.CONTROL_DB.prepare("UPDATE sending_domains SET status = 'pending_dns' WHERE id = ?")
      .bind(id)
      .run();
    const removed = await t.as(t.admin, "POST", `/api/sending-domains/${id}/remove`, {});
    expect(removed.status).toBe(200);
    expect(["removing", "deleted"]).toContain(removed.body.outcome);
    // Again: unchanged while it is still removing, or not_found once the runner has deleted it.
    const again = await t.as(t.admin, "POST", `/api/sending-domains/${id}/remove`, {});
    if (again.status === 200) expect(["removing", "deleted"]).toContain(again.body.outcome);
    else expect(again).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  });

  it("answers conflict for an operator's domain, and not_found for another workspace's", async () => {
    const t = await setUp();
    const listed = await t.as(t.admin, "GET", "/api/sending-domains");
    const operatorRow = listed.body.sendingDomains.find(
      (d: { domain: string }) => d.domain === "example.test",
    );
    expect(
      (await t.as(t.admin, "POST", `/api/sending-domains/${operatorRow.id}/remove`, {})).body.error
        .code,
    ).toBe("conflict");
    const other = await signInUser("other");
    await addMembership(t.p3.workspaceId, other.userId, "admin");
    const id = (await t.add(freshDomain())).body.id as string;
    expect(
      await asUser(other, "POST", `/api/sending-domains/${id}/remove`, {
        workspace: t.p3.workspaceId,
        body: {},
      }),
    ).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  });
});
