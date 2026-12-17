// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from "vitest";
import { chooseWorkspace } from "../src/workspaces/current-workspace";
import {
  createFakeWorkspacesClient,
  FAKE_INVITATIONS_PER_DAY,
  FAKE_WORKSPACE_LIMIT,
  FAKE_WORKSPACES_STORAGE_KEY,
} from "../src/workspaces/fake-workspaces-client";
import {
  workspacesErrorCode,
  type IssuedInvitation,
  type Workspace,
} from "../src/workspaces/workspaces-client";

/** The link of an invitation the fake issued with link delivery. */
function linkOf(issued: IssuedInvitation): string {
  if (issued.delivery !== "link") throw new Error("expected link delivery");
  return issued.link;
}

afterEach(() => sessionStorage.clear());

const ADA = { id: "user-ada", email: "ada@example.test" };
const BOB = { id: "fake-bob@example.test", email: "bob@example.test" };

function fakeAs(
  user: { id: string; email: string },
  signedIn?: (email: string) => boolean,
  options: { now?: () => number; delivery?: "email" | "link" } = {},
) {
  return createFakeWorkspacesClient({
    currentUser: async () => user,
    signedIn,
    now: () => 1,
    ...options,
  });
}

async function refusal(promise: Promise<unknown>) {
  return workspacesErrorCode(
    await promise.then(
      () => null,
      (error: unknown) => error,
    ),
  );
}

describe("choosing the workspace to show", () => {
  const one: Workspace = {
    id: "ws_1",
    name: "One",
    createdAt: 1,
    role: "admin",
    sendApprovalRequired: false,
  };
  const two: Workspace = {
    id: "ws_2",
    name: "Two",
    createdAt: 2,
    role: "member",
    sendApprovalRequired: false,
  };

  it("shows the one chosen last while the user is still a member of it", () => {
    expect(chooseWorkspace([one, two], "ws_2")).toBe(two);
  });

  it("falls back to the first when the remembered one is gone or none is remembered", () => {
    expect(chooseWorkspace([one, two], "ws_gone")).toBe(one);
    expect(chooseWorkspace([one, two], null)).toBe(one);
  });

  it("has none for a user without a workspace", () => {
    expect(chooseWorkspace([], "ws_1")).toBeNull();
  });
});

describe("the fake workspace actions answer as the API does", () => {
  it("makes the creator the admin, and a retry with the same key returns the same workspace", async () => {
    const client = fakeAs(ADA);
    expect(await client.listWorkspaces()).toEqual([]);
    const first = await client.createWorkspace("Acme", "key-1");
    expect(first).toMatchObject({ name: "Acme", role: "admin" });
    expect(await client.createWorkspace("Acme", "key-1")).toEqual(first);
    expect(await refusal(client.createWorkspace("Other", "key-1"))).toBe("conflict");
    expect(await client.listMembers(first.id)).toEqual([
      { userId: ADA.id, email: ADA.email, role: "admin", createdAt: 1 },
    ]);
  });

  it("refuses a workspace over the per-user limit", async () => {
    const client = fakeAs(ADA);
    for (let n = 0; n < FAKE_WORKSPACE_LIMIT; n++) await client.createWorkspace(`W${n}`, `k${n}`);
    expect(await refusal(client.createWorkspace("One more", "k-more"))).toBe(
      "workspace_limit_reached",
    );
  });

  it("adds only addresses that have signed in, and refuses the same member with another role", async () => {
    const client = fakeAs(ADA, (email) => email === BOB.email);
    const { id } = await client.createWorkspace("Acme", "k");
    expect(await refusal(client.addMember(id, "nobody@example.test", "member"))).toBe("not_found");
    await client.addMember(id, BOB.email, "member");
    expect(await client.addMember(id, BOB.email, "member")).toMatchObject({ role: "member" });
    expect(await refusal(client.addMember(id, BOB.email, "admin"))).toBe("conflict");
  });

  it("always keeps an admin", async () => {
    const client = fakeAs(ADA);
    const { id } = await client.createWorkspace("Acme", "k");
    expect(await refusal(client.setMemberRole(id, ADA.id, "member"))).toBe("conflict");
    expect(await refusal(client.removeMember(id, ADA.id))).toBe("conflict");
  });

  it("lets only admins manage members, and hides other users' workspaces", async () => {
    const ada = fakeAs(ADA);
    const { id } = await ada.createWorkspace("Acme", "k");
    await ada.addMember(id, BOB.email, "member");
    const bob = fakeAs(BOB);
    expect(await bob.listWorkspaces()).toEqual([expect.objectContaining({ id, role: "member" })]);
    expect(await refusal(bob.addMember(id, "carol@example.test", "member"))).toBe("forbidden");
    expect(await refusal(bob.removeMember(id, ADA.id))).toBe("forbidden");

    const carol = fakeAs({ id: "user-carol", email: "carol@example.test" });
    expect(await carol.listWorkspaces()).toEqual([]);
    expect(await refusal(carol.listMembers(id))).toBe("not_found");
  });
});

describe("the fake's installation settings answer as the API does", () => {
  it("refuses demoting or removing an installation admin", async () => {
    const client = createFakeWorkspacesClient({
      currentUser: async () => ADA,
      installationAdmins: [BOB.email],
      now: () => 1,
    });
    const { id } = await client.createWorkspace("Acme", "k");
    await client.addMember(id, BOB.email, "admin");
    expect(await refusal(client.setMemberRole(id, BOB.id, "member"))).toBe("conflict");
    expect(await refusal(client.removeMember(id, BOB.id))).toBe("conflict");
    // Ada is no installation admin, and Bob keeps the workspace an admin.
    expect(await client.setMemberRole(id, ADA.id, "member")).toMatchObject({ role: "member" });
  });
});

/** The project a new workspace of the client's user was created with. */
async function newProject(client: ReturnType<typeof fakeAs>) {
  const { id } = await client.createWorkspace("Acme", "k");
  return (await client.listProjects(id))[0]!;
}

/**
 * A workspace of Ada's with no project, as the fake stored them before
 * workspaces were created with their project; the next fake loads it.
 */
function storeOlderWorkspace(): string {
  const id = "ws_older";
  const ada = { userId: ADA.id, email: ADA.email, role: "admin", createdAt: 1 };
  const older = { id, name: "Older", createdAt: 1, createdBy: ADA.id, idempotencyKey: "o" };
  sessionStorage.setItem(
    FAKE_WORKSPACES_STORAGE_KEY,
    JSON.stringify([{ ...older, members: [ada] }]),
  );
  return id;
}

describe("the fake project and API key actions answer as the API does", () => {
  it("creates a workspace with its one project, which a replay names again", async () => {
    const client = fakeAs(ADA);
    const workspace = await client.createWorkspace("Acme", "k");
    const projects = await client.listProjects(workspace.id);
    expect(projects).toEqual([{ id: expect.stringMatching(/^prj_/), createdAt: 1 }]);
    expect(await client.createWorkspace("Acme", "k")).toEqual(workspace);
    expect(await client.listProjects(workspace.id)).toEqual(projects);
    expect(await refusal(client.createProject(workspace.id, "p-1"))).toBe("conflict");
  });

  it("gives a workspace created after a reload IDs that no stored record has", async () => {
    const first = fakeAs(ADA);
    await first.createWorkspace("One", "k1");
    const project = (await first.listProjects((await first.listWorkspaces())[0]!.id))[0]!;
    await first.createApiKey(project.id, { name: null, idempotencyKey: "a1" });
    await first.createWorkspace("Two", "k2");
    // A new client reads the stored workspaces, as the page does after a reload.
    const reloaded = fakeAs(ADA);
    const third = await reloaded.createWorkspace("Three", "k3");
    const ids = (await reloaded.listWorkspaces()).map((w) => w.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids).toContain(third.id);
  });

  it("creates the project of a workspace that has none, and a retry with the same key returns it", async () => {
    const id = storeOlderWorkspace();
    const client = fakeAs(ADA);
    expect(await client.listProjects(id)).toEqual([]);
    // As the API: replaying the key that created it answers conflict while it has no project.
    expect(await refusal(client.createWorkspace("Older", "o"))).toBe("conflict");
    const project = await client.createProject(id, "p-1");
    expect(await client.createProject(id, "p-1")).toEqual(project);
    expect(await refusal(client.createProject(id, "p-2"))).toBe("conflict");
    expect(await client.listProjects(id)).toEqual([project]);
  });

  it("shows a key's secret once, keeps only its prefix and last four, and never stores it", async () => {
    const client = fakeAs(ADA);
    const project = await newProject(client);
    const created = await client.createApiKey(project.id, {
      name: " Web server ",
      idempotencyKey: "c-1",
    });
    expect(created.secret).toMatch(/^cl_sk_\w{20,}$/);
    expect(created.key).toMatchObject({
      name: "Web server",
      prefix: "cl_sk_",
      last4: created.secret.slice(-4),
      lastUsedAt: null,
    });
    expect(await client.listApiKeys(project.id)).toEqual([created.key]);
    expect(
      JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }),
    ).not.toContain(created.secret);
  });

  it("refuses a key name the API refuses, creating nothing", async () => {
    const client = fakeAs(ADA);
    const project = await newProject(client);
    for (const name of [" ", "x".repeat(101), "Web\tserver", "Web​server", "prod cl_sk_abc"]) {
      expect(await refusal(client.createApiKey(project.id, { name, idempotencyKey: name }))).toBe(
        "validation_error",
      );
    }
    expect(await client.listApiKeys(project.id)).toEqual([]);
  });

  it("answers a replayed create with conflict naming the first key", async () => {
    const client = fakeAs(ADA);
    const project = await newProject(client);
    const { key } = await client.createApiKey(project.id, { name: null, idempotencyKey: "c-1" });
    const replay = await client
      .createApiKey(project.id, { name: null, idempotencyKey: "c-1" })
      .catch((error: unknown) => error);
    expect(workspacesErrorCode(replay)).toBe("conflict");
    expect((replay as Error).message).toContain(key.id);
  });

  it("revokes a key, again unchanged, and refuses a key of no project", async () => {
    const client = fakeAs(ADA);
    const project = await newProject(client);
    const { key } = await client.createApiKey(project.id, { name: null, idempotencyKey: "c-1" });
    const revoked = await client.revokeApiKey(project.id, key.id);
    expect(revoked.revokedAt).toBe(1);
    expect(await client.revokeApiKey(project.id, key.id)).toEqual(revoked);
    expect(await refusal(client.revokeApiKey(project.id, "key_none"))).toBe("not_found");
  });

  it("lets only admins of the project's workspace manage its keys", async () => {
    const ada = fakeAs(ADA);
    const { id } = await ada.createWorkspace("Acme", "k");
    await ada.addMember(id, BOB.email, "member");
    const project = (await ada.listProjects(id))[0]!;
    const bob = fakeAs(BOB);
    expect(await bob.listProjects(id)).toEqual([project]);
    expect(await refusal(bob.createProject(id, "p-bob"))).toBe("forbidden");
    expect(await refusal(bob.listApiKeys(project.id))).toBe("forbidden");
    expect(await refusal(bob.createApiKey(project.id, { name: null, idempotencyKey: "c" }))).toBe(
      "forbidden",
    );
    const carol = fakeAs({ id: "user-carol", email: "carol@example.test" });
    expect(await refusal(carol.listApiKeys(project.id))).toBe("not_found");
  });
});

describe("the fake's invitations answer as the API does (ADR 0070)", () => {
  const DAY = 24 * 60 * 60 * 1000;

  /** Ada's workspace, and her invitation of Bob as a member, delivered as a link. */
  async function invited(clock = { now: 1 }) {
    const ada = fakeAs(ADA, undefined, { now: () => clock.now, delivery: "link" });
    const { id } = await ada.createWorkspace("Acme", "k");
    const issued = await ada.inviteMember(id, " Bob@Example.test ", "member");
    const token = new URL(linkOf(issued)).hash.slice("#token=".length);
    return { ada, id, issued, token, clock };
  }

  it("issues an invitation by mail, with no link, and lists it to admins only", async () => {
    const ada = fakeAs(ADA);
    const { id } = await ada.createWorkspace("Acme", "k");
    const issued = await ada.inviteMember(id, BOB.email, "admin");
    expect(issued).toEqual({
      invitation: {
        id: expect.stringMatching(/^inv_/),
        email: BOB.email,
        role: "admin",
        invitedBy: ADA.id,
        issuedAt: 1,
        expiresAt: 1 + 7 * DAY,
      },
      delivery: "email",
    });
    expect(await ada.listInvitations(id)).toEqual([issued.invitation]);
    await ada.addMember(id, "carol@example.test", "member");
    const carol = fakeAs({ id: "fake-carol@example.test", email: "carol@example.test" });
    expect(await refusal(carol.listInvitations(id))).toBe("forbidden");
    expect(await refusal(carol.inviteMember(id, "dan@example.test", "member"))).toBe("forbidden");
  });

  it("answers the link where no mail is sent, which the invited address alone accepts", async () => {
    const { id, issued, token } = await invited();
    expect(issued.delivery).toBe("link");
    expect(new URL(linkOf(issued)).pathname).toBe("/invitations/accept");
    expect(token).toMatch(/^cl_inv_/);

    const carol = fakeAs({ id: "fake-carol@example.test", email: "carol@example.test" });
    expect(await refusal(carol.acceptInvitation(token))).toBe("forbidden");
    const bob = fakeAs(BOB);
    expect(await bob.acceptInvitation(token)).toMatchObject({ id, role: "member" });
    // A retry while a member answers the workspace again.
    expect(await bob.acceptInvitation(token)).toMatchObject({ id, role: "member" });
    expect(await fakeAs(ADA).listInvitations(id)).toEqual([]);
  });

  it("refuses a member's address, and issues a pending one again with a new link", async () => {
    const { ada, id, issued, token, clock } = await invited();
    expect(await refusal(ada.inviteMember(id, ADA.email, "member"))).toBe("conflict");
    clock.now = 5;
    const again = await ada.inviteMember(id, BOB.email, "admin");
    expect(again.invitation).toMatchObject({
      id: issued.invitation.id,
      role: "admin",
      issuedAt: 5,
    });
    expect(await refusal(fakeAs(BOB).acceptInvitation(token))).toBe("not_found");
    const newToken = new URL(linkOf(again)).hash.slice("#token=".length);
    expect(await fakeAs(BOB).acceptInvitation(newToken)).toMatchObject({ role: "admin" });
  });

  it("refuses a revoked or expired invitation, and an unknown link", async () => {
    const { ada, id, issued, token, clock } = await invited();
    await ada.revokeInvitation(id, issued.invitation.id);
    expect(await refusal(ada.revokeInvitation(id, issued.invitation.id))).toBe("not_found");
    expect(await refusal(fakeAs(BOB).acceptInvitation(token))).toBe("conflict");
    expect(await refusal(fakeAs(BOB).acceptInvitation("cl_inv_unknown"))).toBe("not_found");

    const later = await ada.inviteMember(id, "carol@example.test", "member");
    clock.now = 1 + 8 * DAY;
    const carol = fakeAs(
      { id: "fake-carol@example.test", email: "carol@example.test" },
      undefined,
      {
        now: () => clock.now,
      },
    );
    const carolToken = new URL(linkOf(later)).hash.slice("#token=".length);
    expect(await refusal(carol.acceptInvitation(carolToken))).toBe("conflict");
    // Expired ones stay listed, to be issued again.
    expect((await ada.listInvitations(id)).map((i) => i.email)).toEqual(["carol@example.test"]);
  });

  it("refuses an invitation whose inviter is no longer an admin, as the API does", async () => {
    const { ada, id, token } = await invited();
    const carol = { id: "fake-carol@example.test", email: "carol@example.test" };
    await ada.addMember(id, carol.email, "admin");
    await fakeAs(carol).setMemberRole(id, ADA.id, "member");
    const refused = fakeAs(BOB).acceptInvitation(token);
    expect(await refusal(refused)).toBe("conflict");
    await expect(fakeAs(BOB).acceptInvitation(token)).rejects.toThrow(/no longer an admin/);
  });

  it("refuses the 21st invitation of a workspace in 24 hours", async () => {
    const { ada, id } = await invited();
    for (let n = 1; n < FAKE_INVITATIONS_PER_DAY; n++) {
      await ada.inviteMember(id, `person${n}@example.test`, "member");
    }
    expect(await refusal(ada.inviteMember(id, "one-more@example.test", "member"))).toBe(
      "rate_limited",
    );
  });

  it("revokes a removed member's pending invitation", async () => {
    const { ada, id } = await invited();
    await ada.addMember(id, BOB.email, "member");
    await ada.removeMember(id, BOB.id);
    expect(await ada.listInvitations(id)).toEqual([]);
  });
});

describe("the fake's organizations", () => {
  it("adds a workspace to an organization its creator administers, and refuses another's", async () => {
    const ada = fakeAs(ADA, () => true);
    const first = await ada.createWorkspace("Acme", "key-acme");
    const [organization] = await ada.listOrganizations();
    const second = await ada.createWorkspace("Side", "key-side", organization!.id);
    expect(await ada.listOrganizations()).toEqual([
      {
        id: organization!.id,
        name: "Acme",
        createdAt: 1,
        workspaces: [
          { id: first.id, name: "Acme", closed: false },
          { id: second.id, name: "Side", closed: false },
        ],
      },
    ]);
    // Without one, a workspace starts an organization of its own.
    await ada.createWorkspace("Other", "key-other");
    expect(await ada.listOrganizations()).toHaveLength(2);
    const bob = fakeAs(BOB, () => true);
    expect(await refusal(bob.createWorkspace("Bob's", "key-bob", organization!.id))).toBe(
      "not_found",
    );
  });

  it("names an organization after its first workspace until its admin renames it, and keeps the name", async () => {
    const ada = fakeAs(ADA, () => true);
    await ada.createWorkspace("Acme", "key-acme");
    const [organization] = await ada.listOrganizations();
    expect(organization!.name).toBe("Acme");
    await ada.createWorkspace("Side", "key-side", organization!.id);
    expect((await ada.listOrganizations())[0]!.name).toBe("Acme");

    expect(await ada.renameOrganization(organization!.id, "  Acme Inc  ")).toEqual({
      id: organization!.id,
      name: "Acme Inc",
    });
    // The same name again changes nothing and answers it.
    expect(await ada.renameOrganization(organization!.id, "Acme Inc")).toEqual({
      id: organization!.id,
      name: "Acme Inc",
    });
    // No workspace is renamed, and the name survives a reload.
    expect((await ada.listWorkspaces()).map((w) => w.name)).toEqual(["Acme", "Side"]);
    expect((await fakeAs(ADA, () => true).listOrganizations())[0]!.name).toBe("Acme Inc");
  });

  it("renames an organization only for its admin, to a name the workspace rules allow", async () => {
    const ada = fakeAs(ADA, () => true);
    const acme = await ada.createWorkspace("Acme", "key-acme");
    const [organization] = await ada.listOrganizations();
    expect(await refusal(ada.renameOrganization(organization!.id, "   "))).toBe("validation_error");
    expect(await refusal(ada.renameOrganization(organization!.id, "x".repeat(101)))).toBe(
      "validation_error",
    );
    expect(await refusal(ada.renameOrganization("org_unknown", "Acme Inc"))).toBe("not_found");
    // An admin of its workspace is not an admin of the organization.
    await ada.addMember(acme.id, BOB.email, "admin");
    expect(
      await refusal(fakeAs(BOB, () => true).renameOrganization(organization!.id, "Bob's")),
    ).toBe("not_found");
    expect((await ada.listOrganizations())[0]!.name).toBe("Acme");
  });
});
