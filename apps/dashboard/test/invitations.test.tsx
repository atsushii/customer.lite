// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeWorkspacesClient,
  WorkspacesError,
  type FakeWorkspacesClient,
} from "../src/workspaces/fake-workspaces-client";
import type { Invitation, Workspace, WorkspacesClient } from "../src/workspaces/workspaces-client";
import { forgetToken } from "../src/pages/invitations/invitation-token";
import { formatDate } from "../src/ui/format";
import { SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";
import {
  deferred,
  leaveThenAnswer,
  renderAt,
  stubClient,
  stubWorkspaces,
  TEST_SESSION,
  TEST_WORKSPACE,
} from "./render";

// Invitations (ADR 0070, DESIGN.md "Members" and "Accept an invitation"): an admin invites an
// address from the members page, and the invitee joins from the link's page.

const ORIGINAL_CLIPBOARD = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  // The token's in-memory copy, which outlives a test as it outlives sessionStorage's.
  forgetToken();
  if (ORIGINAL_CLIPBOARD === undefined) Reflect.deleteProperty(window.navigator, "clipboard");
  else Object.defineProperty(window.navigator, "clipboard", ORIGINAL_CLIPBOARD);
});

const BOB = "bob@example.test";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 20);
const TOKEN = "cl_inv_secretTokenValue";
const ACCEPT_PATH = "/invitations/accept";
const TOKEN_KEY = "customer-lite.invitation-token";

/** The fake workspace actions as the test user, the admin of Acme (ws_fake1). */
async function fakeAcme(
  options: { delivery?: "email" | "link"; now?: () => number } = {},
): Promise<FakeWorkspacesClient> {
  const client = createFakeWorkspacesClient({
    currentUser: async () => TEST_SESSION.user,
    now: () => NOW,
    ...options,
  });
  await client.createWorkspace("Acme", "key-Acme");
  return client;
}

function invitation(overrides: Partial<Invitation> = {}): Invitation {
  return {
    id: "inv_1",
    email: BOB,
    role: "member",
    invitedBy: TEST_SESSION.user.id,
    issuedAt: NOW,
    expiresAt: NOW + 7 * DAY,
    ...overrides,
  };
}

async function invite(email: string, role: "member" | "admin" = "member") {
  const user = userEvent.setup();
  const form = await screen.findByRole("form", { name: "Invite a member" });
  const field = within(form).getByLabelText("Email");
  await user.clear(field);
  await user.type(field, email);
  await user.selectOptions(within(form).getByLabelText("Role"), role);
  await user.click(within(form).getByRole("button", { name: "Send invitation" }));
  return { user, form };
}

/** The Pending invitations table, once read. */
function pendingTable() {
  return screen.findByRole("table", { name: "Pending invitations to Acme" });
}

describe("inviting from the members page", () => {
  it("invites an address once with the chosen role, lists it, and clears the form", async () => {
    const fake = await fakeAcme();
    const inviteMember = vi.spyOn(fake, "inviteMember");
    const addMember = vi.spyOn(fake, "addMember");
    renderAt("/settings/members", { workspaces: fake });
    const { form } = await invite(BOB, "admin");

    expect(await screen.findByRole("status")).toHaveTextContent(
      `Sent an invitation to ${BOB} to join as an admin.`,
    );
    expect(inviteMember).toHaveBeenCalledTimes(1);
    expect(inviteMember).toHaveBeenCalledWith("ws_fake1", BOB, "admin");
    // The dashboard never adds a member directly (ADR 0070).
    expect(addMember).not.toHaveBeenCalled();
    expect(within(form).getByLabelText("Email")).toHaveValue("");
    expect(within(form).getByLabelText("Role")).toHaveValue("member");

    const row = within(await pendingTable()).getByRole("row", { name: new RegExp(BOB) });
    expect(row).toHaveTextContent("Admin");
    expect(row).toHaveTextContent(formatDate(NOW));
    expect(row).toHaveTextContent(formatDate(NOW + 7 * DAY));
    // An invitee is not a member until they accept.
    const members = screen.getByRole("table", { name: "Members of Acme" });
    expect(within(members).queryByText(BOB)).toBeNull();
  });

  it("says how an invitation reaches the invitee, beside the form", async () => {
    renderAt("/settings/members", { workspaces: await fakeAcme() });
    const form = await screen.findByRole("form", { name: "Invite a member" });
    expect(within(form).getByLabelText("Email")).toHaveAccessibleDescription(
      /link to join that works once, for 7 days, and only when they sign in with this address/,
    );
  });

  it("shows the link to pass on when no mail was sent, and says so", async () => {
    renderAt("/settings/members", { workspaces: await fakeAcme({ delivery: "link" }) });
    const { user } = await invite(BOB);
    // After userEvent's setup, which puts a clipboard of its own in place.
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const copy = await screen.findByRole("button", { name: "Copy link" });
    expect(copy).toHaveFocus();
    const panel = screen.getByRole("region", { name: "Invite a member" });
    expect(panel).toHaveTextContent(/This installation sends no mail/);
    expect(panel).toHaveTextContent(new RegExp(`send it to ${BOB} yourself`));
    const link = within(panel).getByText(/\/invitations\/accept#token=cl_inv_/);
    // The link is not read out in the status line, which a screen reader announces.
    // It names the expiry, so a second Resend's line differs and is announced too.
    expect(document.querySelector(".notice")).toHaveTextContent(
      new RegExp(
        `^Copy the link of the invitation to ${BOB} and pass it on: it works until .+\\.$`,
      ),
    );
    expect(document.querySelector(".notice")).not.toHaveTextContent(/cl_inv_/);
    await user.click(copy);
    expect(writeText).toHaveBeenCalledWith(link.textContent);

    await user.click(within(panel).getByRole("button", { name: "Done" }));
    expect(within(panel).queryByText(/cl_inv_/)).toBeNull();
    expect(within(panel).getByLabelText("Email")).toHaveFocus();
  });

  it("resends with the same address and role, and says the earlier link stops working", async () => {
    const fake = await fakeAcme();
    await fake.inviteMember("ws_fake1", BOB, "admin");
    const inviteMember = vi.spyOn(fake, "inviteMember");
    renderAt("/settings/members", { workspaces: fake });
    const user = userEvent.setup();
    await user.click(
      within(await pendingTable()).getByRole("button", { name: `Resend the invitation to ${BOB}` }),
    );

    expect(await screen.findByRole("status")).toHaveTextContent(
      new RegExp(
        `Sent ${BOB} a new invitation, which works until .+\\. The earlier link no longer works\\.`,
      ),
    );
    expect(inviteMember).toHaveBeenCalledWith("ws_fake1", BOB, "admin");
    expect(within(await pendingTable()).getAllByRole("row")).toHaveLength(2);
  });

  it("revokes an invitation after a confirmation, with the focus kept on the controls", async () => {
    const fake = await fakeAcme();
    await fake.inviteMember("ws_fake1", BOB, "member");
    const revokeInvitation = vi.spyOn(fake, "revokeInvitation");
    renderAt("/settings/members", { workspaces: fake });
    const user = userEvent.setup();
    const revoke = `Revoke the invitation to ${BOB}`;

    await user.click(within(await pendingTable()).getByRole("button", { name: revoke }));
    expect(screen.getByText("Revoke this invitation? Its link stops working.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirm revoke" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: revoke })).toHaveFocus();
    expect(revokeInvitation).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: revoke }));
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      `Revoked the invitation to ${BOB}.`,
    );
    expect(revokeInvitation).toHaveBeenCalledTimes(1);
    expect(screen.getByText("No pending invitations")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Members" })).toHaveFocus();
  });

  it("counts a revoke answered not_found as done when the list no longer has it", async () => {
    const listInvitations = vi
      .fn<WorkspacesClient["listInvitations"]>()
      .mockResolvedValueOnce([invitation()])
      .mockResolvedValue([]);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listInvitations,
        revokeInvitation: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    const user = userEvent.setup();
    await user.click(
      within(await pendingTable()).getByRole("button", { name: `Revoke the invitation to ${BOB}` }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      `The invitation to ${BOB} is no longer pending: it was accepted or revoked.`,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("marks an invitation expired by the clock, which can still be resent, and not one still valid", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const OLD = "old@example.test";
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listInvitations: () =>
          Promise.resolve([
            invitation({
              id: "inv_old",
              email: OLD,
              issuedAt: NOW - 9 * DAY,
              expiresAt: NOW - 2 * DAY,
            }),
            invitation({ expiresAt: NOW + 1000 }),
          ]),
      }),
    });
    const table = await pendingTable();
    const old = within(table).getByRole("row", { name: new RegExp(OLD) });
    expect(within(old).getByText("Expired")).toBeInTheDocument();
    expect(
      within(old).getByRole("button", { name: `Resend the invitation to ${OLD}` }),
    ).toBeEnabled();
    const valid = within(table).getByRole("row", { name: new RegExp(BOB) });
    expect(within(valid).queryByText("Expired")).toBeNull();
  });

  it("says who sent each invitation, and flags one whose inviter is no longer an admin", async () => {
    const CAROL = "carol@example.test";
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listInvitations: () =>
          Promise.resolve([
            invitation(),
            invitation({ id: "inv_2", email: CAROL, invitedBy: "user-gone" }),
          ]),
      }),
    });
    const table = await pendingTable();
    expect(within(table).getByRole("columnheader", { name: "Invited by" })).toBeInTheDocument();
    const bob = within(table).getByRole("row", { name: new RegExp(BOB) });
    expect(bob).toHaveTextContent(TEST_SESSION.user.email);
    expect(bob).not.toHaveTextContent("No longer an admin");
    const carol = within(table).getByRole("row", { name: new RegExp(CAROL) });
    expect(carol).toHaveTextContent("No longer an admin");
    expect(carol).toHaveTextContent("Resend to renew");
  });

  it("reads the list again when an invitation got no answer, since it may have been issued", async () => {
    const listInvitations = vi
      .fn<WorkspacesClient["listInvitations"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([invitation()]);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listInvitations,
        inviteMember: () => Promise.reject(new TypeError("network")),
      }),
    });
    await invite(BOB);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That did not work, and an invitation may have been sent. Check Pending invitations, then try again.",
    );
    await waitFor(() => expect(listInvitations).toHaveBeenCalledTimes(2));
    expect(within(await pendingTable()).getByRole("row", { name: new RegExp(BOB) })).toBeVisible();
  });

  it("says a resent invitation was accepted meanwhile, and reads both lists again", async () => {
    const listInvitations = vi
      .fn<WorkspacesClient["listInvitations"]>()
      .mockResolvedValueOnce([invitation()])
      .mockResolvedValue([]);
    const listMembers = vi.fn<WorkspacesClient["listMembers"]>(() =>
      Promise.resolve([
        {
          userId: TEST_SESSION.user.id,
          email: TEST_SESSION.user.email,
          role: "admin",
          createdAt: 0,
        },
        { userId: "user-bob", email: BOB, role: "member", createdAt: 1 },
      ]),
    );
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listInvitations,
        listMembers,
        inviteMember: () => Promise.reject(new WorkspacesError("conflict")),
      }),
    });
    await userEvent.setup().click(
      within(await pendingTable()).getByRole("button", {
        name: `Resend the invitation to ${BOB}`,
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No invitation was sent: that address is already a member of this workspace.",
    );
    // Both lists are read again: the invitation is gone, and the invitee is a member.
    await waitFor(() => expect(listInvitations).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("No pending invitations")).toBeInTheDocument();
  });

  it("reads the members, and so the workspaces, again when a resend finds the user out of the workspace", async () => {
    const listMembers = vi.fn<WorkspacesClient["listMembers"]>(() =>
      Promise.resolve([
        {
          userId: TEST_SESSION.user.id,
          email: TEST_SESSION.user.email,
          role: "admin",
          createdAt: 0,
        },
      ]),
    );
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers,
        listInvitations: () => Promise.resolve([invitation()]),
        inviteMember: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await userEvent.setup().click(
      within(await pendingTable()).getByRole("button", {
        name: `Resend the invitation to ${BOB}`,
      }),
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
  });

  it("says a revoke did not work when not_found comes back and the list still has it", async () => {
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listInvitations: () => Promise.resolve([invitation()]),
        revokeInvitation: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    const user = userEvent.setup();
    await user.click(
      within(await pendingTable()).getByRole("button", { name: `Revoke the invitation to ${BOB}` }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(within(await pendingTable()).getByRole("row", { name: new RegExp(BOB) })).toBeVisible();
  });

  it("says an invitation whose mail failed is listed, and offers Resend", async () => {
    const listInvitations = vi
      .fn<WorkspacesClient["listInvitations"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([invitation()]);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listInvitations,
        inviteMember: () => Promise.reject(new WorkspacesError("invitation_delivery_failed")),
      }),
    });
    await invite(BOB);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      `Invitation to ${BOB}: it is listed under Pending invitations, but its email may not have been sent. If it does not arrive, use Resend, which replaces its link.`,
    );
    const table = await pendingTable();
    expect(
      within(table).getByRole("button", { name: `Resend the invitation to ${BOB}` }),
    ).toBeInTheDocument();
  });

  it("says in the API's words when the mail's outcome is unknown, so Resend is not pressed at once", async () => {
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        inviteMember: () =>
          Promise.reject(
            new WorkspacesError(
              "invitation_delivery_failed",
              "the invitation mail may not have been sent; the invitation is listed, so invite the address again if it does not arrive",
            ),
          ),
      }),
    });
    await invite(BOB);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Invitation to ${BOB}: The invitation mail may not have been sent; the invitation is listed, so invite the address again if it does not arrive.`,
    );
  });

  it("keeps one row per address when an invitation is issued again from the form", async () => {
    const fake = await fakeAcme({ delivery: "link" });
    await fake.inviteMember("ws_fake1", BOB, "member");
    renderAt("/settings/members", { workspaces: fake });
    await pendingTable();
    // Another admin revokes it meanwhile; the form then issues a new one, with a new ID.
    const [listed] = await fake.listInvitations("ws_fake1");
    await fake.revokeInvitation("ws_fake1", listed!.id);
    await invite(BOB);
    await screen.findByRole("button", { name: "Copy link" });
    expect(
      within(await pendingTable()).getAllByRole("row", { name: new RegExp(BOB) }),
    ).toHaveLength(1);
  });

  it("takes away the link to pass on when its invitation is revoked", async () => {
    renderAt("/settings/members", { workspaces: await fakeAcme({ delivery: "link" }) });
    const { user } = await invite(BOB);
    await screen.findByRole("button", { name: "Copy link" });
    await user.click(
      within(await pendingTable()).getByRole("button", { name: `Revoke the invitation to ${BOB}` }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      `Revoked the invitation to ${BOB}.`,
    );
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(document.body).not.toHaveTextContent(/cl_inv_/);
  });

  it("shows the API's reason when too many invitations were sent", async () => {
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        inviteMember: () =>
          Promise.reject(
            new WorkspacesError(
              "rate_limited",
              "a workspace may issue at most 20 invitations in 24 hours",
            ),
          ),
      }),
    });
    await invite(BOB);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No invitation was sent. A workspace may issue at most 20 invitations in 24 hours.",
    );
  });

  it("says when the address is already a member, and keeps what was typed", async () => {
    const fake = await fakeAcme();
    await fake.addMember("ws_fake1", BOB, "member");
    renderAt("/settings/members", { workspaces: fake });
    const { form } = await invite(BOB);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No invitation was sent: that address is already a member of this workspace.",
    );
    expect(within(form).getByLabelText("Email")).toHaveValue(BOB);
  });

  it("reads the pending invitations again when a removal may have revoked one", async () => {
    const fake = await fakeAcme();
    await fake.addMember("ws_fake1", BOB, "member");
    const listInvitations = vi.spyOn(fake, "listInvitations");
    renderAt("/settings/members", { workspaces: fake });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await waitFor(() => expect(listInvitations).toHaveBeenCalledTimes(2));
  });

  it("offers a retry when the pending invitations cannot be read, and keeps the members", async () => {
    const listInvitations = vi
      .fn<WorkspacesClient["listInvitations"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValue([invitation()]);
    renderAt("/settings/members", { workspaces: stubWorkspaces({ listInvitations }) });
    const section = await screen.findByRole("region", { name: "Pending invitations" });
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "Could not load the pending invitations",
    );
    expect(screen.getByRole("table", { name: "Members of Acme" })).toBeInTheDocument();
    await userEvent.setup().click(within(section).getByRole("button", { name: "Try again" }));
    expect(await pendingTable()).toBeInTheDocument();
  });

  it("lets an admin invite while the members cannot be read", async () => {
    const inviteMember = vi.fn<WorkspacesClient["inviteMember"]>(() =>
      Promise.resolve({ invitation: invitation(), delivery: "email" as const }),
    );
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers: () => Promise.reject(new TypeError("network")),
        inviteMember,
      }),
    });
    await screen.findByText(/Could not load/);
    await invite(BOB);
    expect(inviteMember).toHaveBeenCalledWith("ws_1", BOB, "member");
  });

  it("says the inviter is not known while the members cannot be read", async () => {
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers: () => Promise.reject(new TypeError("network")),
        listInvitations: () => Promise.resolve([invitation()]),
      }),
    });
    const row = within(await pendingTable()).getByRole("row", { name: new RegExp(BOB) });
    expect(row).toHaveTextContent("Not known");
  });

  it("returns the focus to the row's Resend after an invitation is sent again by mail", async () => {
    const fake = await fakeAcme();
    await fake.inviteMember("ws_fake1", BOB, "member");
    await fake.inviteMember("ws_fake1", "carol@example.test", "member");
    renderAt("/settings/members", { workspaces: fake });
    await userEvent.setup().click(
      within(await pendingTable()).getByRole("button", {
        name: `Resend the invitation to ${BOB}`,
      }),
    );
    await screen.findByText(new RegExp(`Sent ${BOB} a new invitation`));
    // Issued again, the row moves to the end, as the list orders them.
    expect(
      within(await pendingTable())
        .getAllByRole("row")
        .at(-1),
    ).toHaveTextContent(BOB);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: `Resend the invitation to ${BOB}` })).toHaveFocus(),
    );
  });

  it("clears the form's refusal when the address is edited", async () => {
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        inviteMember: () => Promise.reject(new WorkspacesError("conflict")),
      }),
    });
    const { user, form } = await invite(BOB);
    await screen.findByRole("alert");
    await user.type(within(form).getByLabelText("Email"), "x");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a member neither the form nor the invitations, and reads none", async () => {
    const listInvitations = vi.fn<WorkspacesClient["listInvitations"]>(() => Promise.resolve([]));
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
        listInvitations,
      }),
    });
    await screen.findByRole("table", { name: "Members of Acme" });
    expect(screen.queryByRole("form", { name: "Invite a member" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Pending invitations" })).toBeNull();
    expect(screen.getByText(/Only admins can invite members/)).toBeInTheDocument();
    expect(listInvitations).not.toHaveBeenCalled();
  });
});

const JOINED: Workspace = {
  id: "ws_2",
  name: "Side project",
  createdAt: 0,
  role: "member",
  sendApprovalRequired: false,
};

/** The accept page at `path`, as `session` (signed out when null). */
function renderAccept(
  path: string,
  {
    session = TEST_SESSION,
    workspaces = {},
    signOut,
  }: {
    session?: typeof TEST_SESSION | null;
    workspaces?: Partial<WorkspacesClient>;
    signOut?: () => Promise<void>;
  } = {},
) {
  const acceptInvitation = vi.fn<WorkspacesClient["acceptInvitation"]>(
    workspaces.acceptInvitation ?? (() => Promise.resolve(JOINED)),
  );
  const view = renderAt(path, {
    client: stubClient(session, signOut === undefined ? {} : { signOut }),
    workspaces: stubWorkspaces({
      listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, JOINED]),
      ...workspaces,
      acceptInvitation,
    }),
  });
  return { ...view, acceptInvitation };
}

describe("accepting an invitation", () => {
  it("keeps the token from the link out of the address, and asks a signed-out person to sign in", async () => {
    const { location, acceptInvitation } = renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      session: null,
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Join a workspace" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe(ACCEPT_PATH));
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
    expect(screen.getByText(/You have been invited to a workspace/)).toBeInTheDocument();
    const signIn = screen.getByRole("link", { name: "Sign in to join" });
    // Back to this page after sign-in, with no token in the address.
    expect(signIn).toHaveAttribute("href", `/sign-in?next=${encodeURIComponent(ACCEPT_PATH)}`);
    expect(document.body).not.toHaveTextContent(TOKEN);
    expect(acceptInvitation).not.toHaveBeenCalled();
  });

  it("joins only when the person chooses to, then opens the workspace they joined", async () => {
    const { location, acceptInvitation } = renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`);
    const join = await screen.findByRole("button", { name: "Join the workspace" });
    expect(screen.getByText(TEST_SESSION.user.email)).toBeInTheDocument();
    expect(acceptInvitation).not.toHaveBeenCalled();

    await userEvent.setup().click(join);
    expect(acceptInvitation).toHaveBeenCalledTimes(1);
    expect(acceptInvitation).toHaveBeenCalledWith(TOKEN);
    await waitFor(() => expect(location()).toBe("/"));
    expect(await screen.findByRole("button", { name: /Side project/ })).toBeInTheDocument();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(localStorage.getItem("customer-lite.workspace")).toBe(JOINED.id);
  });

  it("uses the token kept through sign-in, when the address has no fragment any more", async () => {
    sessionStorage.setItem(TOKEN_KEY, TOKEN);
    const { acceptInvitation } = renderAccept(ACCEPT_PATH);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(acceptInvitation).toHaveBeenCalledWith(TOKEN);
  });

  it("holds Join while it is on its way", async () => {
    const answer = deferred<Workspace>();
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation: () => answer.promise },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(screen.getByRole("button", { name: "Joining…" })).toBeDisabled();
    await act(async () => answer.resolve(JOINED));
  });

  it("does not open the workspace joined after the page was left", async () => {
    const answer = deferred<Workspace>();
    const view = renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation: () => answer.promise },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(view.acceptInvitation).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      screen.getByRole("heading", { level: 1, name: "Join a workspace" }),
      () => view.navigate("/events"),
      () => answer.resolve(JOINED),
    );
    expect(view.location()).toBe("/events");
  });

  it("asks a person signed in with another address to sign out, and keeps the invitation", async () => {
    const signOut = vi.fn(() => Promise.resolve());
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      signOut,
      workspaces: {
        acceptInvitation: () =>
          Promise.reject(
            new WorkspacesError(
              "forbidden",
              "this invitation was sent to another address; sign in with the address it was sent to",
            ),
          ),
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `This invitation was sent to another address than ${TEST_SESSION.user.email}. Sign out, then sign in with the address the invitation was sent to.`,
    );
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledTimes(1);
    const signIn = await screen.findByRole("link", { name: "Sign in to join" });
    await waitFor(() => expect(signIn).toHaveFocus());
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it.each([
    [
      "this invitation expired; ask an admin of the workspace to invite you again",
      "This invitation expired; ask an admin of the workspace to invite you again.",
    ],
    [
      "this invitation was revoked; ask an admin of the workspace to invite you again",
      "This invitation was revoked; ask an admin of the workspace to invite you again.",
    ],
    [
      "the admin who sent this invitation can no longer invite to the workspace; ask an admin of the workspace to invite you again",
      "The admin who sent this invitation can no longer invite to the workspace; ask an admin of the workspace to invite you again.",
    ],
    [
      "this invitation has already been used",
      "This invitation has already been used. To join, ask an admin of the workspace for a new invitation.",
    ],
    [
      "",
      "This invitation can no longer be used: it was already used, revoked, or it expired, or the admin who sent it is no longer an admin. To join, ask an admin of the workspace for a new invitation.",
    ],
  ])("says why an invitation can no longer be used (%s)", async (message, shown) => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: {
        acceptInvitation: () => Promise.reject(new WorkspacesError("conflict", message)),
      },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect((await screen.findByRole("alert")).textContent).toBe(shown);
    expect(screen.queryByRole("button", { name: "Join the workspace" })).toBeNull();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it("points a signed-in person whose link cannot be used to their workspaces, in case an admin added them directly", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: {
        acceptInvitation: () =>
          Promise.reject(
            new WorkspacesError(
              "conflict",
              "this invitation was revoked; ask an admin of the workspace to invite you again",
            ),
          ),
      },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    await screen.findByRole("alert");
    expect(
      screen.getByText(/If an admin added you to the workspace, it is already in your workspaces/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to the dashboard" })).toHaveAttribute("href", "/");
  });

  it("says a link it does not know may have been replaced", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation: () => Promise.reject(new WorkspacesError("not_found")) },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This invitation link does not work. A newer invitation may have replaced it, you may have been removed from the workspace since you joined, or the workspace may be closed: use the link in the latest invitation, or ask an admin of the workspace to invite you again.",
    );
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it("keeps the invitation and offers Join again when the server could not be reached", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation: () => Promise.reject(new TypeError("network")) },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not join: the dashboard could not reach the server. Try again.",
    );
    expect(screen.getByRole("button", { name: "Join the workspace" })).toBeEnabled();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it("explains that the page needs the invitation's link when it has none", async () => {
    const { acceptInvitation } = renderAccept(ACCEPT_PATH);
    expect(
      await screen.findByText(/This page needs the link from your invitation\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Join the workspace" })).toBeNull();
    expect(acceptInvitation).not.toHaveBeenCalled();
  });

  it("opens for a signed-in person with no workspace yet, rather than asking them to create one", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { listWorkspaces: () => Promise.resolve([]) },
    });
    expect(await screen.findByRole("button", { name: "Join the workspace" })).toBeInTheDocument();
    expect(screen.queryByText("Create your workspace")).toBeNull();
  });
  it("says the join was refused while still signed in, after unauthorized with a live session", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: {
        acceptInvitation: () => Promise.reject(new WorkspacesError("unauthorized")),
      },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    // The session read again still finds the user signed in.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That was refused, but you are still signed in. Try again.",
    );
    expect(screen.getByRole("button", { name: "Join the workspace" })).toBeEnabled();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it("treats a malformed link as one that does not work", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: {
        acceptInvitation: () => Promise.reject(new WorkspacesError("validation_error")),
      },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^This invitation link does not work\./,
    );
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it("says nothing was changed when the server is busy, and keeps Join", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation: () => Promise.reject(serverBusy()) },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT);
    expect(screen.getByRole("button", { name: "Join the workspace" })).toBeEnabled();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it("tells a server failure from one where the server could not be reached", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: {
        acceptInvitation: () =>
          Promise.reject(Object.assign(new Error("boom"), { code: "internal_error" })),
      },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not join: the server could not answer. Try again.",
    );
    expect(document.body).not.toHaveTextContent("boom");
  });

  it("starts afresh when a new link is opened after one that could not be used", async () => {
    const acceptInvitation = vi
      .fn<WorkspacesClient["acceptInvitation"]>()
      .mockRejectedValueOnce(
        new WorkspacesError("conflict", "this invitation has already been used"),
      )
      .mockResolvedValue(JOINED);
    const { navigate } = renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await act(() => navigate(`${ACCEPT_PATH}#token=cl_inv_newerToken`));
    await user.click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(acceptInvitation).toHaveBeenLastCalledWith("cl_inv_newerToken");
  });

  it("keeps a newer link's token when an earlier Join's answer arrives after it", async () => {
    const first = deferred<Workspace>();
    const acceptInvitation = vi
      .fn<WorkspacesClient["acceptInvitation"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(JOINED);
    const { navigate, location } = renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Join the workspace" }));
    await act(() => navigate(`${ACCEPT_PATH}#token=cl_inv_newerToken`));
    await act(async () =>
      first.reject(new WorkspacesError("conflict", "this invitation has already been used")),
    );

    expect(sessionStorage.getItem(TOKEN_KEY)).toBe("cl_inv_newerToken");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(location()).toBe(ACCEPT_PATH);
    await user.click(await screen.findByRole("button", { name: "Join the workspace" }));
    expect(acceptInvitation).toHaveBeenLastCalledWith("cl_inv_newerToken");
  });

  it.each([
    [
      "can no longer be used",
      new WorkspacesError("conflict", "this invitation has already been used"),
    ],
    ["link does not work", new WorkspacesError("not_found")],
    ["was sent to another address", new WorkspacesError("forbidden")],
    ["could not reach the server", new TypeError("network")],
  ])("moves the focus to the refusal when Join turns into one (%s)", async (_case, error) => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation: () => Promise.reject(error) },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it("moves the focus to Sign in to join when Join finds the session ended", async () => {
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockResolvedValue(null);
    renderAt(`${ACCEPT_PATH}#token=${TOKEN}`, {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        acceptInvitation: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Join the workspace" }));
    const signIn = await screen.findByRole("link", { name: "Sign in to join" });
    await waitFor(() => expect(signIn).toHaveFocus());
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it("after a refusal for another address, makes Sign out the primary action", async () => {
    renderAccept(`${ACCEPT_PATH}#token=${TOKEN}`, {
      workspaces: { acceptInvitation: () => Promise.reject(new WorkspacesError("forbidden")) },
    });
    const join = await screen.findByRole("button", { name: "Join the workspace" });
    expect(join).toHaveClass("button-primary");
    await userEvent.setup().click(join);
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Sign out" })).toHaveClass("button-primary");
    expect(screen.getByRole("button", { name: "Join the workspace" })).not.toHaveClass(
      "button-primary",
    );
  });
});
