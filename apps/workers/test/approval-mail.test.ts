// SPDX-License-Identifier: AGPL-3.0-only
import { approvalDecision } from "@customer-lite/core/testing";
import { openSignUpTestEnv } from "./turnstile";
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorker } from "../src/worker";
import { seedIsolationFixture, type ApiResponse, type TestProject } from "./fixture";
import { inPaidOrganization } from "./paid-organization";
import { clock } from "./worker";

// Approval links by mail (ADR 0033, plan row A4b) on what the Worker serves with
// `SEND_APPROVAL_DELIVERY=email`: a workspace's approvers are its current admins
// (ADR 0041), and each gets their own link through the Cloudflare Email Service
// binding (stubbed here). No response or log line carries a
// link secret or an approver's address.

afterEach(() => vi.restoreAllMocks());

const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const SYSTEM_FROM = "approvals@system.test";

interface SentSystemMail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** A `send_email` binding that records each mail, refusing those to `refuse` as Email Service would. */
function systemMailBinding(refuse: string[] = []) {
  const sent: SentSystemMail[] = [];
  const binding = {
    async send(message: SentSystemMail) {
      if (refuse.includes(message.to)) {
        throw Object.assign(new Error("recipient suppressed"), { code: "E_RECIPIENT_SUPPRESSED" });
      }
      sent.push(message);
      return { messageId: `system-${sent.length}` };
    },
  } as unknown as SendEmail;
  return { binding, sent, refuse };
}

function emailWorker(mail = systemMailBinding(), extra: Partial<Cloudflare.Env> = {}) {
  const worker = createWorker({ clock });
  const overrides = {
    SEND_APPROVAL_DELIVERY: "email",
    SYSTEM_MAIL: mail.binding,
    SYSTEM_MAIL_FROM: SYSTEM_FROM,
    // An admin is an approver only while sign-in admits them.
    ALLOWED_EMAILS: ["ada", "bob", "cy", "dee"].map((name) => `${name}@approvers.test`).join(","),
    ...extra,
  };
  const fetch = async (path: string, init: RequestInit): Promise<ApiResponse> => {
    const response = await worker.fetch!(
      new Request(`https://api.test${path}`, init) as Parameters<
        NonNullable<typeof worker.fetch>
      >[0],
      { ...env, ...overrides },
      ctx,
    );
    const text = await response.text();
    return { status: response.status, body: text === "" ? null : JSON.parse(text) };
  };
  const json = (method: string, body?: unknown, apiKey?: string): RequestInit => ({
    method,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    mail,
    /** Every response body, to check that none holds a secret or an address. */
    responses: [] as string[],
    async api(project: TestProject, method: string, path: string, body?: unknown) {
      const response = await fetch(path, json(method, body, project.apiKey));
      this.responses.push(JSON.stringify(response.body));
      return response;
    },
    async tool(project: TestProject, name: string, args: unknown) {
      const response = await fetch(
        "/mcp",
        json(
          "POST",
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
          project.apiKey,
        ),
      );
      this.responses.push(JSON.stringify(response.body));
      return response.body.result;
    },
    /** `workflows.activate` over REST through both calls of ADR 0050; a `done` body becomes its result. */
    async activate(project: TestProject, workflowId: string) {
      const path = `/api/workflows/${workflowId}/activate`;
      let answer = await this.api(project, "POST", path, {});
      if (answer.status === 200 && answer.body.status === "confirmation_required") {
        const confirmation = answer.body.confirmation.token;
        answer = await this.api(project, "POST", path, { confirmation });
      }
      return answer.status === 200 && answer.body.status === "done"
        ? { status: 200, body: answer.body.result }
        : answer;
    },
    /** `workflows_activate` over MCP through both calls of ADR 0050; a `done` result's content becomes its result. */
    async activateTool(project: TestProject, workflowId: string) {
      let result = await this.tool(project, "workflows_activate", { id: workflowId });
      if (!result.isError && result.structuredContent.status === "confirmation_required") {
        const confirmation = result.structuredContent.confirmation.token;
        result = await this.tool(project, "workflows_activate", { id: workflowId, confirmation });
      }
      return result.isError
        ? result
        : { ...result, structuredContent: result.structuredContent.result };
    },
    /** Opens an approval link, as its page does. */
    async view(link: string) {
      const { path, body } = approvalDecision(link, "approve");
      return fetch(path.replace(/decision$/, "view"), json("POST", { secret: body.secret }));
    },
    async decide(link: string, decision: "approve" | "decline" = "approve") {
      const request = approvalDecision(link, decision);
      const response = await fetch(request.path, json("POST", request.body));
      this.responses.push(JSON.stringify(response.body));
      return response;
    },
  };
}

const welcome = {
  name: "Welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      {
        id: "mail",
        type: "send_email",
        from: "team@example.test",
        subject: "Welcome aboard",
        body: "Hello there",
      },
    ],
  },
};

const linkIn = (mail: SentSystemMail) => {
  const found = mail.text.match(/https:\/\/api\.test\/approvals\/\S+/);
  expect(found).not.toBeNull();
  return found![0];
};

/** Gives each address's user, signed up if new, `role` in the workspace; returns their user IDs. */
async function seedMembers(
  workspaceId: string,
  emails: string[],
  role: "admin" | "member" = "admin",
) {
  const ids: string[] = [];
  for (const email of emails) {
    const now = new Date().toISOString();
    const user = await env.CONTROL_DB.prepare(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?1, '', ?2, 1, ?3, ?3)
       ON CONFLICT (email) DO UPDATE SET updated_at = ?3 RETURNING id`,
    )
      .bind(`usr_${crypto.randomUUID()}`, email, now)
      .first<{ id: string }>();
    await env.CONTROL_DB.prepare(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 0)",
    )
      .bind(workspaceId, user!.id, role)
      .run();
    ids.push(user!.id);
  }
  return ids;
}

// What only the Worker shows: the wiring of the binding and the approver
// sources, both surfaces, and what reaches responses and logs. The approval
// rules themselves are in the contract suite (testing/contracts).
describe("approval links by mail", () => {
  it("mails each admin of the workspace through the binding, over REST and MCP, with no secret or address in any answer or log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { p1, p3 } = await seedIsolationFixture({ sendApprovalRequired: true });
    const [adaId, bobId] = await seedMembers(p1.workspaceId, [
      "ada@approvers.test",
      "bob@approvers.test",
    ]);
    await seedMembers(p1.workspaceId, ["member@approvers.test"], "member");
    await seedMembers(p3.workspaceId, ["carol@approvers.test"]);
    const w = emailWorker();
    expect((await w.api(p1, "PUT", "/api/workflows/welcome", welcome)).status).toBe(200);

    const activated = await w.activate(p1, "welcome");
    expect(activated).toMatchObject({
      status: 200,
      body: { status: "draft", sendApproval: { status: "pending", version: 1 } },
    });
    expect(activated.body.approvalLink).toBeUndefined();
    // One mail per admin of p1's workspace, from the system address; none to its member or p3's admin.
    expect(w.mail.sent.map((m) => `${m.from} -> ${m.to}`).sort()).toEqual([
      `${SYSTEM_FROM} -> ada@approvers.test`,
      `${SYSTEM_FROM} -> bob@approvers.test`,
    ]);
    expect(w.mail.sent[0]!.subject).toBe(
      "Please review workflow welcome, version 1, before it sends email",
    );
    // Signed off with the logo the dashboard serves on APP_ORIGIN (ADR 0029).
    expect(w.mail.sent[0]!.text).toMatch(/\n\nThanks,\nCustomer\.lite$/);
    expect(w.mail.sent[0]!.html).toContain('<img src="https://api.test/mail-logo.png"');

    const again = await w.activateTool(p1, "welcome");
    expect(again.structuredContent).toMatchObject({ sendApproval: { status: "pending" } });
    expect(again.structuredContent.approvalLink).toBeUndefined();
    expect(w.mail.sent).toHaveLength(4);

    const decided = await w.decide(linkIn(w.mail.sent[3]!));
    expect(decided).toMatchObject({ status: 200, body: { sendApproval: { status: "approved" } } });
    expect([adaId, bobId]).toContain(decided.body.sendApproval.decidedBy);

    const secrets = w.mail.sent.map((m) => linkIn(m).split("#")[1]!);
    const logged = log.mock.calls.flat().join("\n");
    for (const text of [w.responses.join("\n"), logged]) {
      for (const secret of secrets) expect(text).not.toContain(secret);
      expect(text).not.toContain("approvers.test");
    }
  });

  it("answers a refused mail with approval_delivery_failed and its counts, the same over REST and MCP", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    await seedMembers(p1.workspaceId, ["ada@approvers.test", "bob@approvers.test"]);
    const w = emailWorker(systemMailBinding(["bob@approvers.test"]));
    await w.api(p1, "PUT", "/api/workflows/welcome", welcome);
    const rest = await w.activate(p1, "welcome");
    expect(rest).toMatchObject({
      status: 502,
      body: { error: { code: "approval_delivery_failed", delivery: { delivered: 1, total: 2 } } },
    });
    // The retry tries only Bob, who is still refused.
    const tool = await w.activateTool(p1, "welcome");
    expect(tool.isError).toBe(true);
    expect(JSON.parse(tool.content[0].text)).toMatchObject({
      error: { code: "approval_delivery_failed", delivery: { delivered: 0, total: 1 } },
    });
    const logged = log.mock.calls.flat().join("\n");
    for (const text of [w.responses.join("\n"), logged]) {
      expect(text).not.toContain("approvers.test");
    }
  });

  it("in cloud mode, lets only who is an admin of the workspace now open or decide a mailed link", async () => {
    const { p1, p3 } = await seedIsolationFixture({ sendApprovalRequired: true });
    // In cloud mode a project key reaches only an organization in a paid period (ADR 0076).
    await inPaidOrganization(p1.workspaceId, p3.workspaceId);
    const addresses = ["ada", "bob", "cy", "dee"].map((name) => `${name}@approvers.test`);
    const [, bob, cy, dee] = await seedMembers(p1.workspaceId, addresses);
    // Bob stays an admin of another workspace.
    await seedMembers(p3.workspaceId, ["bob@approvers.test"]);
    const w = emailWorker(systemMailBinding(), { CUSTOMER_LITE_CLOUD: "1" });
    await w.api(p1, "PUT", "/api/workflows/welcome", welcome);
    expect(await w.activate(p1, "welcome")).toMatchObject({
      status: 200,
      body: { sendApproval: { status: "pending" } },
    });
    expect(w.mail.sent).toHaveLength(4);
    const linkTo = (name: string) =>
      linkIn(w.mail.sent.find((m) => m.to === `${name}@approvers.test`)!);

    // Removed, demoted, and gone from the installation's users.
    const run = (sql: string, ...values: unknown[]) =>
      env.CONTROL_DB.prepare(sql)
        .bind(...values)
        .run();
    await run(
      "DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?",
      p1.workspaceId,
      bob,
    );
    await run(
      "UPDATE memberships SET role = 'member' WHERE workspace_id = ? AND user_id = ?",
      p1.workspaceId,
      cy,
    );
    await run("DELETE FROM memberships WHERE user_id = ?", dee);
    await run("DELETE FROM users WHERE id = ?", dee);
    const removed = {
      status: 409,
      body: { error: { code: "conflict", reason: "approver_removed" } },
    };
    for (const name of ["bob", "cy", "dee"]) {
      expect(await w.view(linkTo(name))).toMatchObject(removed);
      expect(await w.decide(linkTo(name))).toMatchObject(removed);
      expect(await w.decide(linkTo(name), "decline")).toMatchObject(removed);
    }

    // An admin again, with no request in between: the link is theirs again.
    await run(
      "UPDATE memberships SET role = 'admin' WHERE workspace_id = ? AND user_id = ?",
      p1.workspaceId,
      cy,
    );
    expect((await w.view(linkTo("ada"))).status).toBe(200);
    expect(await w.decide(linkTo("cy"))).toMatchObject({
      status: 200,
      body: { sendApproval: { status: "approved", decidedBy: cy } },
    });
  });

  it("refuses an admin's link once their address is changed to one not verified", async () => {
    const { p1 } = await seedIsolationFixture({ sendApprovalRequired: true });
    // In cloud mode a project key reaches only an organization in a paid period (ADR 0076).
    await inPaidOrganization(p1.workspaceId);
    const [ada] = await seedMembers(p1.workspaceId, ["ada@approvers.test"]);
    // Open sign-in, so only the verification can refuse them.
    const w = emailWorker(systemMailBinding(), {
      CUSTOMER_LITE_CLOUD: "1",
      ALLOWED_EMAILS: "",
      ...openSignUpTestEnv,
    });
    await w.api(p1, "PUT", "/api/workflows/welcome", welcome);
    await w.activate(p1, "welcome");
    const link = linkIn(w.mail.sent[0]!);
    const setUser = (email: string, verified: number) =>
      env.CONTROL_DB.prepare("UPDATE users SET email = ?, email_verified = ? WHERE id = ?")
        .bind(email, verified, ada)
        .run();
    const moved = `moved-${p1.workspaceId}@approvers.test`;
    await setUser(moved, 0);
    expect((await w.view(link)).body.error.reason).toBe("approver_removed");
    for (const decision of ["approve", "decline"] as const) {
      expect((await w.decide(link, decision)).body.error.reason).toBe("approver_removed");
    }
    expect((await w.activate(p1, "welcome")).body.error.code).toBe("no_approvers");
    // Verified again, the link is the user's again, and they decline it as themselves.
    await setUser(moved, 1);
    expect((await w.decide(link, "decline")).body).toMatchObject({
      sendApproval: { status: "declined", decidedBy: ada },
    });
    const changes = (await w.api(p1, "GET", "/api/changes")).body.changes;
    expect(changes).toContainEqual(expect.objectContaining({ by: { kind: "approver", id: ada } }));
  });

  it("counts an admin as an approver only while sign-in admits their address", async () => {
    const { p1, p3 } = await seedIsolationFixture({ sendApprovalRequired: true });
    // In cloud mode a project key reaches only an organization in a paid period (ADR 0076).
    await inPaidOrganization(p1.workspaceId, p3.workspaceId);
    await seedMembers(p1.workspaceId, [
      "ada@approvers.test",
      "bob@approvers.test",
      "guest@approvers.test",
    ]);
    // Invited while the list did not name them, so ADR 0070 lets them sign in.
    await env.CONTROL_DB.prepare(
      `INSERT INTO invitations (id, workspace_id, email, role, token_hash, issued_at,
         expires_at, accepted_at, accepted_while_unlisted)
       VALUES (?1, ?2, 'guest@approvers.test', 'admin', ?1, ?3, ?3, ?3, 1)`,
    )
      .bind(`inv_${p1.workspaceId}`, p1.workspaceId, clock.now())
      .run();
    const list = (...names: string[]) => ({
      ALLOWED_EMAILS: names.map((name) => `${name}@approvers.test`).join(","),
    });
    const mail = systemMailBinding();
    const both = emailWorker(mail, { CUSTOMER_LITE_CLOUD: "1", ...list("ada", "bob") });
    await both.api(p1, "PUT", "/api/workflows/welcome", welcome);
    expect((await both.activate(p1, "welcome")).status).toBe(200);
    expect(mail.sent.map((m) => m.to).sort()).toEqual([
      "ada@approvers.test",
      "bob@approvers.test",
      "guest@approvers.test",
    ]);
    const linkTo = (name: string) =>
      linkIn(mail.sent.find((m) => m.to === `${name}@approvers.test`)!);

    // Bob is taken off the list but is still an admin, as their sessions and grants they lose the link.
    const fewer = emailWorker(mail, { CUSTOMER_LITE_CLOUD: "1", ...list("ada") });
    for (const decision of ["approve", "decline"] as const) {
      expect((await fewer.decide(linkTo("bob"), decision)).body.error.reason).toBe(
        "approver_removed",
      );
    }
    expect((await fewer.view(linkTo("bob"))).status).toBe(409);
    expect((await fewer.view(linkTo("guest"))).status).toBe(200);
    // A pending invitation from a listed admin, even of another workspace, admits Bob while it lasts.
    const [ada] = await seedMembers(p3.workspaceId, ["ada@approvers.test"]);
    await env.CONTROL_DB.prepare(
      `INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by, issued_at,
         expires_at)
       VALUES (?1, ?2, 'bob@approvers.test', 'member', ?1, ?3, ?4, ?4 + 1)`,
    )
      .bind(`inv_${p3.workspaceId}`, p3.workspaceId, ada, clock.now())
      .run();
    expect((await fewer.view(linkTo("bob"))).status).toBe(200);
    await env.CONTROL_DB.prepare("UPDATE invitations SET expires_at = ? WHERE id = ?")
      .bind(clock.now(), `inv_${p3.workspaceId}`)
      .run();
    expect((await fewer.view(linkTo("bob"))).status).toBe(409);
    // Listed again, with no request in between, the link is his again.
    expect((await both.view(linkTo("bob"))).status).toBe(200);
    await fewer.activate(p1, "welcome");
    expect(
      mail.sent
        .slice(3)
        .map((m) => m.to)
        .sort(),
    ).toEqual(["ada@approvers.test", "guest@approvers.test"]);
    // Sign-in that lets in nobody has no approvers either.
    const closed = emailWorker(mail, { CUSTOMER_LITE_CLOUD: "1", ALLOWED_EMAILS: "" });
    expect((await closed.activate(p1, "welcome")).body.error.code).toBe("no_approvers");
    // Open sign-in admits every admin again.
    const open = emailWorker(mail, {
      CUSTOMER_LITE_CLOUD: "1",
      ALLOWED_EMAILS: "",
      ...openSignUpTestEnv,
    });
    expect((await open.activate(p1, "welcome")).status).toBe(200);
    expect(mail.sent).toHaveLength(8);
  });

  it("on a self-hosted installation, mails the approvers of ADMIN_EMAILS instead of the workspace's admins", async () => {
    const { p1, p3 } = await seedIsolationFixture({ sendApprovalRequired: true });
    await seedMembers(p1.workspaceId, ["ada@approvers.test"]);
    const mail = systemMailBinding();
    const admins = emailWorker(mail, { ADMIN_EMAILS: "Root@Admins.test, ops@admins.test" });
    for (const project of [p1, p3]) {
      await admins.api(project, "PUT", "/api/workflows/welcome", welcome);
      expect((await admins.activate(project, "welcome")).status).toBe(200);
    }
    expect(mail.sent.map((m) => m.to).sort()).toEqual([
      "ops@admins.test",
      "ops@admins.test",
      "root@admins.test",
      "root@admins.test",
    ]);
    const rootLink = linkIn(mail.sent.find((m) => m.to === "root@admins.test")!);
    const opsLink = linkIn(mail.sent.find((m) => m.to === "ops@admins.test")!);

    // ADMIN_EMAILS unset: its users' admin rows stay, but sign-in no longer admits Root.
    await seedMembers(p1.workspaceId, ["root@admins.test"]);
    const unset = emailWorker(mail);
    await unset.api(p1, "PUT", "/api/workflows/other", welcome);
    const before = mail.sent.length;
    expect((await unset.activate(p1, "other")).status).toBe(200);
    expect(mail.sent.slice(before).map((m) => m.to)).toEqual(["ada@approvers.test"]);

    // Root is no longer listed: their link cannot decide; the one still listed can.
    const fewer = emailWorker(mail, { ADMIN_EMAILS: "ops@admins.test" });
    expect((await fewer.decide(rootLink)).status).toBe(409);
    expect((await fewer.decide(opsLink)).status).toBe(200);
  });
});
