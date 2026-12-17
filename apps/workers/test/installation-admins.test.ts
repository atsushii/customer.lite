// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudModeTestEnv } from "./fixture";
import {
  applySessionEnv,
  asUser,
  newEmail,
  codeSignIn,
  signInUser,
  type SessionUser,
} from "./session";
import { envOverrides } from "./worker";

// The installation admins of a self-hosted installation (ADR 0041), users whose
// address ADMIN_EMAILS lists: admin of every workspace, through membership rows
// written when a workspace is created and at each of their sign-ins, and never
// demoted or removed by a workspace admin while listed. The sign-in step is also
// the backfill of the workspaces created before it existed. Each test lists its
// own address, and checks only the workspaces it creates: the control plane is
// shared.

beforeEach(applySessionEnv);
afterEach(() => vi.restoreAllMocks());

/** Lists these addresses in ADMIN_EMAILS, which needs approval links by mail. */
function setAdminEmails(...emails: string[]): void {
  Object.assign(envOverrides, {
    ADMIN_EMAILS: emails.join(","),
    SEND_APPROVAL_DELIVERY: "email",
  });
}

const createWorkspace = async (user: SessionUser, name: string) => {
  const created = await asUser(user, "POST", "/api/workspaces", { body: { name } });
  expect(created.status).toBe(200);
  return created.body.id as string;
};

/** Each member's role in the workspace, read from the control plane. */
async function roles(workspace: string): Promise<Record<string, string>> {
  const { results } = await env.CONTROL_DB.prepare(
    "SELECT user_id, role FROM memberships WHERE workspace_id = ?",
  )
    .bind(workspace)
    .all<{ user_id: string; role: string }>();
  return Object.fromEntries(results.map((r) => [r.user_id, r.role]));
}

const roleIn = async (user: SessionUser, workspace: string) => {
  const listed = await asUser(user, "GET", "/api/workspaces");
  const found = (listed.body.workspaces as Array<{ id: string; role: string }>).find(
    (w) => w.id === workspace,
  );
  return found?.role ?? null;
};

describe("an installation admin", () => {
  it("becomes admin of the workspaces that exist when they first sign in", async () => {
    const rootEmail = newEmail("root");
    setAdminEmails(rootEmail);
    const ann = await signInUser("ann");
    const workspace = await createWorkspace(ann, "Ann's");
    const root = await signInUser("root", rootEmail);
    expect(await roleIn(root, workspace)).toBe("admin");
    const listed = await asUser(root, "GET", "/api/workspace/members", { workspace });
    expect(listed.status).toBe(200);
  });

  it("becomes admin of a workspace the operator made before users existed", async () => {
    const rootEmail = newEmail("root");
    setAdminEmails(rootEmail);
    const workspace = `wsp_operator_${crypto.randomUUID().slice(0, 8)}`;
    await env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)")
      .bind(workspace)
      .run();
    const root = await signInUser("root", rootEmail);
    expect(await roles(workspace)).toEqual({ [root.userId]: "admin" });
  });

  it("becomes admin of a workspace another user creates after they signed in", async () => {
    const rootEmail = newEmail("root");
    setAdminEmails(rootEmail);
    const root = await signInUser("root", rootEmail);
    const ann = await signInUser("ann");
    const workspace = await createWorkspace(ann, "Ann's");
    expect(await roles(workspace)).toEqual({ [ann.userId]: "admin", [root.userId]: "admin" });
  });

  it("who signed in before their address was listed, becomes admin at their next sign-in", async () => {
    const ann = await signInUser("ann");
    const root = await signInUser("root");
    const workspace = await createWorkspace(ann, "Ann's");
    expect(await roleIn(root, workspace)).toBeNull();
    setAdminEmails(root.email);
    const again = await signInUser("root", root.email);
    expect(await roleIn(again, workspace)).toBe("admin");
    // Again, and nothing changes.
    await signInUser("root", root.email);
    expect(await roles(workspace)).toEqual({ [ann.userId]: "admin", [root.userId]: "admin" });
  });

  it("is found with ADMIN_EMAILS in another case and with spaces", async () => {
    const rootEmail = newEmail("root");
    setAdminEmails(` ${rootEmail.toUpperCase()} `, "other@example.test");
    const ann = await signInUser("ann");
    const workspace = await createWorkspace(ann, "Ann's");
    const root = await signInUser("root", rootEmail);
    expect(await roles(workspace)).toEqual({ [ann.userId]: "admin", [root.userId]: "admin" });
  });

  it("cannot be demoted or removed by a workspace admin while listed (conflict naming ADMIN_EMAILS)", async () => {
    const rootEmail = newEmail("root");
    setAdminEmails(rootEmail);
    const root = await signInUser("root", rootEmail);
    const ann = await signInUser("ann");
    const workspace = await createWorkspace(ann, "Ann's");
    const conflict = {
      status: 409,
      body: { error: { code: "conflict", message: expect.stringContaining("ADMIN_EMAILS") } },
    };
    expect(
      await asUser(ann, "PUT", `/api/workspace/members/${root.userId}/role`, {
        workspace,
        body: { role: "member" },
      }),
    ).toMatchObject(conflict);
    expect(
      await asUser(ann, "POST", `/api/workspace/members/${root.userId}/remove`, { workspace }),
    ).toMatchObject(conflict);
    expect(await roles(workspace)).toEqual({ [ann.userId]: "admin", [root.userId]: "admin" });
  });

  it("is signed in with no session cookie when writing the memberships fails", async () => {
    const rootEmail = newEmail("root");
    setAdminEmails(rootEmail);
    await signInUser("root", rootEmail);
    // The control plane, except that the sign-in step's statement throws.
    const failing = new Proxy(env.CONTROL_DB, {
      get(target, key) {
        if (key === "prepare") {
          return (query: string) => {
            if (/INSERT INTO memberships[\s\S]*FROM workspaces w/.test(query)) {
              throw new Error("injected D1 failure");
            }
            return target.prepare(query);
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    Object.assign(envOverrides, { CONTROL_DB: failing });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { response } = await codeSignIn(rootEmail);
    expect(response.status).toBe(500);
    expect(response.headers.getSetCookie().join()).not.toMatch(/__Host-cl_session=[^;]/);
    expect(errors.mock.calls).toEqual([["auth route /sign-in/email-otp threw Error"]]);
  });
});

describe("other users of an installation with ADMIN_EMAILS", () => {
  it("never become members of another user's workspace by signing in or creating one", async () => {
    setAdminEmails(newEmail("root"));
    const ann = await signInUser("ann");
    const workspace = await createWorkspace(ann, "Ann's");
    const bob = await signInUser("bob");
    const bobs = await createWorkspace(bob, "Bob's");
    expect(await roles(workspace)).toEqual({ [ann.userId]: "admin" });
    expect(await roles(bobs)).toEqual({ [bob.userId]: "admin" });
    const notFound = await asUser(bob, "GET", "/api/workspace/members", { workspace });
    expect(notFound.status).toBe(404);
  });
});

describe("the managed service", () => {
  it("writes no membership in another user's workspace, since it refuses ADMIN_EMAILS", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    const ann = await signInUser("ann");
    const workspace = await createWorkspace(ann, "Ann's");
    const bob = await signInUser("bob");
    await createWorkspace(bob, "Bob's");
    expect(await roles(workspace)).toEqual({ [ann.userId]: "admin" });
  });
});
