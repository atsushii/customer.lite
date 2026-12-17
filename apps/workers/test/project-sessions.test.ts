// SPDX-License-Identifier: AGPL-3.0-only
import { PROJECT_HEADER } from "@customer-lite/core";
import { SELF } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activate, api, seedIsolationFixture, signupWorkflow, type TestProject } from "./fixture";
import {
  addMembership,
  applySessionEnv,
  asUser,
  codeSignIn,
  newEmail,
  signInUser,
  type SessionUser,
} from "./session";

// Project actions with a session on the Worker (ADR 0041): the dashboard calls
// them with its session cookie and the Customer-Lite-Project header, and the
// user's current membership in the project's workspace decides, on every
// request. The acceptance suite's isolation run runs every project action as a session on the
// isolation fixture.

let p1: TestProject;
let p3: TestProject;

beforeEach(applySessionEnv);

beforeAll(async () => {
  ({ p1, p3 } = await seedIsolationFixture());
});

/** A new user with `role` in p1's workspace. */
async function memberOfP1(role: "admin" | "member"): Promise<SessionUser> {
  const user = await signInUser(role);
  await addMembership(p1.workspaceId, user.userId, role);
  return user;
}

describe("a project action with a session", () => {
  it("acts on the project the header names", async () => {
    const ann = await memberOfP1("member");
    const body = { email: "session@example.test", attributes: { plan: "trial" } };
    const put = await asUser(ann, "PUT", "/api/customers/by-session", {
      project: p1.projectId,
      body,
    });
    expect(put).toMatchObject({ status: 200, body: { id: "by-session", ...body } });
    expect((await api(p1, "GET", "/api/customers/by-session")).body).toMatchObject(body);
    expect((await api(p3, "GET", "/api/customers/by-session")).status).toBe(404);
  });

  it("needs the project header", async () => {
    const ann = await memberOfP1("member");
    expect(await asUser(ann, "GET", "/api/metrics")).toEqual({
      status: 400,
      body: {
        error: {
          code: "validation_error",
          message: `the ${PROJECT_HEADER} header is required`,
          issues: [{ path: PROJECT_HEADER, message: "required" }],
        },
      },
    });
  });

  it("needs the admin role to activate a workflow, and reads the role on every request", async () => {
    const admin = await memberOfP1("admin");
    const bob = await memberOfP1("member");
    const project = p1.projectId;
    const draft = { ...signupWorkflow, name: "Role check" };
    expect(
      (await asUser(bob, "PUT", "/api/workflows/role-check", { project, body: draft })).status,
    ).toBe(200);
    // Only the preview (ADR 0050): the role is checked before it, as before a commit.
    const activateAs = (user: SessionUser) =>
      asUser(user, "POST", "/api/workflows/role-check/activate", { project });
    expect(await activateAs(bob)).toEqual({
      status: 403,
      body: { error: { code: "forbidden", message: "this action needs the admin role" } },
    });
    const promoted = await asUser(admin, "PUT", `/api/workspace/members/${bob.userId}/role`, {
      workspace: p1.workspaceId,
      body: { role: "admin" },
    });
    expect(promoted.status).toBe(200);
    expect((await activateAs(bob)).status).toBe(200);
    const removed = await asUser(admin, "POST", `/api/workspace/members/${bob.userId}/remove`, {
      workspace: p1.workspaceId,
    });
    expect(removed.status).toBe(200);
    expect(await asUser(bob, "GET", "/api/metrics", { project })).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
  });

  it("reads workflows and their versions with the member role, as the dashboard does", async () => {
    const ann = await memberOfP1("member");
    const project = p1.projectId;
    const saved = await asUser(ann, "PUT", "/api/workflows/member-reads", {
      project,
      body: { ...signupWorkflow, name: "Member reads" },
    });
    expect(saved.status).toBe(200);
    for (const path of [
      "/api/workflows",
      "/api/workflows/member-reads",
      "/api/workflows/member-reads/versions",
      "/api/workflows/member-reads/versions/1",
    ]) {
      expect((await asUser(ann, "GET", path, { project })).status, path).toBe(200);
    }
    expect(
      (await asUser(ann, "GET", "/api/workflows/member-reads", { project })).body,
    ).toMatchObject({
      name: "Member reads",
      definition: signupWorkflow.definition,
      pendingApproval: null,
    });
  });

  it("lists customers and events with the member role, as the dashboard does", async () => {
    const ann = await memberOfP1("member");
    const project = p1.projectId;
    await api(p1, "PUT", "/api/customers/member-lists", {});
    await api(p1, "POST", "/api/events", { customerId: "member-lists", name: "seen" });
    const customers = await asUser(ann, "GET", "/api/customers?limit=100", { project });
    expect(customers.status).toBe(200);
    expect(customers.body.customers).toContainEqual(
      expect.objectContaining({ id: "member-lists" }),
    );
    expect(
      await asUser(ann, "GET", "/api/events?customerId=member-lists", { project }),
    ).toMatchObject({
      status: 200,
      body: { events: [{ customerId: "member-lists", name: "seen" }], nextCursor: null },
    });
  });

  it("is not changed by a project key's header: a key acts on its own project", async () => {
    const response = await SELF.fetch("https://api.test/api/customers/key-with-header", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${p3.apiKey}`,
        "content-type": "application/json",
        [PROJECT_HEADER]: p1.projectId,
      },
      body: JSON.stringify({ email: null }),
    });
    expect(response.status).toBe(200);
    expect((await api(p3, "GET", "/api/customers/key-with-header")).status).toBe(200);
    expect((await api(p1, "GET", "/api/customers/key-with-header")).status).toBe(404);
  });
});

describe("a session in two workspaces", () => {
  it("acts on the project the header names, in that project's workspace, whatever the workspace header says", async () => {
    const both = await memberOfP1("member");
    await addMembership(p3.workspaceId, both.userId, "member");
    const body = { email: null };
    const put = await asUser(both, "PUT", "/api/customers/two-workspaces", {
      project: p3.projectId,
      workspace: p1.workspaceId,
      body,
    });
    expect(put.status).toBe(200);
    expect((await api(p3, "GET", "/api/customers/two-workspaces")).status).toBe(200);
    expect((await api(p1, "GET", "/api/customers/two-workspaces")).status).toBe(404);
  });
});

describe("a session that is an admin of one workspace and a member of another", () => {
  it("needs the admin role in the project's workspace, whatever the workspace header names", async () => {
    const user = await memberOfP1("admin");
    await addMembership(p3.workspaceId, user.userId, "member");
    const workflow = { ...signupWorkflow, name: "Role in its workspace" };
    expect((await api(p3, "PUT", "/api/workflows/role-in-workspace", workflow)).status).toBe(200);
    const activated = await asUser(user, "POST", "/api/workflows/role-in-workspace/activate", {
      project: p3.projectId,
      workspace: p1.workspaceId,
    });
    expect(activated).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
  });
});

describe("an approval link in the response (SEND_APPROVAL_DELIVERY=response)", () => {
  it("goes to a project key, never to a session: the dashboard never approves", async () => {
    const admin = await memberOfP1("admin");
    const project = p1.projectId;
    // Approval links exist only where the workspace requires approval (ADR 0044).
    const required = await asUser(admin, "PUT", "/api/workspace/send-approval", {
      workspace: p1.workspaceId,
      body: { required: true },
    });
    expect(required).toMatchObject({ status: 200, body: { sendApprovalRequired: true } });
    const workflow = { ...signupWorkflow, name: "Link check" };
    expect((await api(p1, "PUT", "/api/workflows/link-check", workflow)).status).toBe(200);
    const path = "/api/workflows/link-check/activate";
    // Preview-then-confirm (ADR 0050) for the session, and a retry of its confirm.
    const previewed = await asUser(admin, "POST", path, { project });
    expect(previewed.body.status).toBe("confirmation_required");
    const confirmation = previewed.body.confirmation.token;
    const bySession = await asUser(admin, "POST", path, { project, body: { confirmation } });
    expect(bySession.status).toBe(200);
    expect(bySession.body.result.sendApproval).toMatchObject({ status: "pending" });
    expect(bySession.body.result).not.toHaveProperty("approvalLink");
    const retried = await asUser(admin, "POST", path, { project, body: { confirmation } });
    expect(retried.body.result).toEqual(bySession.body.result);
    const byKey = await activate(p1, "link-check");
    expect(byKey.body.approvalLink).toEqual(expect.stringMatching(/^https?:\/\//));
  });
});

// ADR 0040's 8-day session test: sessions last 7 days and roll, and only the
// auth routes extend them, so the dashboard's daily session read is what keeps
// an `api` action working. The browser is modelled: a cookie is dropped once
// its own Max-Age has passed, so the test fails if only the session row is
// extended.

const DAY = 24 * 60 * 60 * 1000;

/** A model browser: one session cookie, dropped once its own Max-Age has passed. */
class Browser {
  private value = "";
  private expiresAt = 0;

  store(response: Response): boolean {
    const set = response.headers.getSetCookie().find((c) => c.startsWith("__Host-cl_session="));
    if (set === undefined) return false;
    const maxAge = /;\s*max-age=(\d+)/i.exec(set);
    this.value = set.split(";")[0]!;
    this.expiresAt = maxAge ? Date.now() + Number(maxAge[1]) * 1000 : Infinity;
    return true;
  }

  get cookie(): string {
    return Date.now() >= this.expiresAt ? "" : this.value;
  }
}

/** Signs a new member of p1's workspace in, into a model browser. */
async function signInBrowser(): Promise<{ browser: Browser; ip: string }> {
  const browser = new Browser();
  const { response, ip } = await codeSignIn(newEmail("browser"));
  const set = response.headers.getSetCookie().find((c) => c.startsWith("__Host-cl_session="));
  // Seven days: the browser model drops the cookie at its own Max-Age.
  expect(set).toMatch(/;\s*Max-Age=604800(;|$)/i);
  expect(browser.store(response)).toBe(true);
  const read = await sessionRead(browser, ip);
  const { user } = (await read.json()) as { user: { id: string } };
  await addMembership(p1.workspaceId, user.id, "member");
  return { browser, ip };
}

function sessionRead(browser: Browser, ip: string): Promise<Response> {
  return SELF.fetch("https://api.test/api/auth/get-session", {
    headers: { cookie: browser.cookie, "cf-connecting-ip": ip },
  });
}

/** A project action as the dashboard calls it, with whatever cookie the browser still holds. */
async function metrics(browser: Browser): Promise<number> {
  const response = await SELF.fetch("https://api.test/api/metrics", {
    headers: { cookie: browser.cookie, [PROJECT_HEADER]: p1.projectId },
  });
  await response.body?.cancel();
  return response.status;
}

describe("a session used daily", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("still calls project actions on day 8 when the dashboard reads the session daily", async () => {
    const { browser, ip } = await signInBrowser();
    vi.useFakeTimers({ toFake: ["Date"] });
    let renewals = 0;
    for (let day = 1; day <= 8; day++) {
      vi.setSystemTime(Date.now() + DAY);
      // The dashboard's session read on load: the only request that extends the session.
      const read = await sessionRead(browser, ip);
      expect(read.status, `day ${day}`).toBe(200);
      expect(await read.json(), `day ${day}`).not.toBeNull();
      const renewed = read.headers.getSetCookie().find((c) => c.startsWith("__Host-cl_session="));
      if (renewed !== undefined) {
        expect(renewed).toMatch(/;\s*Max-Age=604800(;|$)/i);
        browser.store(read);
        renewals++;
      }
      expect(await metrics(browser), `day ${day}`).toBe(200);
    }
    expect(renewals).toBeGreaterThan(0);
  });

  it("lapses within 8 days when only project actions use it", async () => {
    const { browser } = await signInBrowser();
    vi.useFakeTimers({ toFake: ["Date"] });
    const statuses: number[] = [];
    for (let day = 1; day <= 8; day++) {
      vi.setSystemTime(Date.now() + DAY);
      statuses.push(await metrics(browser));
    }
    expect(statuses.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(statuses.at(-1)).toBe(401);
  });
});
