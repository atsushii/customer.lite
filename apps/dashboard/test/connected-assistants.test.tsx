// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_OAUTH_META_NAME } from "../src/mcp-oauth-meta";
import { MCP_URL_META_NAME } from "../src/mcp-url-meta";
import {
  createFakeWorkspacesClient,
  FAKE_WORKSPACES_STORAGE_KEY,
  WorkspacesError,
} from "../src/workspaces/fake-workspaces-client";
import { formatDateTime } from "../src/ui/format";
import type { Grant } from "../src/workspaces/workspaces-client";
import {
  addPageMeta,
  deferred,
  removePageMeta,
  renderAt,
  stubWorkspaces,
  TEST_SESSION,
  TEST_WORKSPACE,
} from "./render";
import { SERVER_BUSY_TEXT, SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";

afterEach(() => {
  vi.restoreAllMocks();
  removePageMeta();
  localStorage.clear();
  sessionStorage.clear();
});

const PAGE = "/settings/connected-assistants";

const CLAUDE: Grant = {
  id: "grt_1",
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
  clientName: "Claude Code",
  workspaceId: "ws_1",
  workspaceName: "Acme",
  projectId: "prj_1",
  scopes: ["read", "write", "admin"],
  createdAt: Date.UTC(2026, 10, 20, 9, 0),
  expiresAt: Date.UTC(2027, 1, 18, 9, 0),
  lastUsedAt: Date.UTC(2026, 10, 24, 14, 5),
};

const NAMELESS: Grant = {
  ...CLAUDE,
  id: "grt_2",
  clientId: "https://tools.example.test/client.json",
  clientName: null,
  workspaceId: "ws_2",
  workspaceName: "Side project",
  scopes: ["read"],
  lastUsedAt: null,
};

const THIRD: Grant = {
  ...NAMELESS,
  id: "grt_3",
  clientId: "https://third.example.test/client.json",
  workspaceName: "Third",
};

const FOURTH: Grant = { ...THIRD, id: "grt_4", clientId: "https://fourth.example.test/c.json" };

/** A row's Revoke button: its name tells look-alike rows apart by host, workspace and when. */
function revokeOf(grant: Grant, words: string) {
  return screen.getByRole("button", {
    name: `Revoke ${words}, connected ${formatDateTime(grant.createdAt)}`,
  });
}

const revokeClaude = () => revokeOf(CLAUDE, "Claude Code (claude.ai) in Acme");
const revokeNameless = () => revokeOf(NAMELESS, "tools.example.test in Side project");

/** The list's rows, each an assistant. */
async function rows() {
  const list = await screen.findByRole("list", { name: "Your connected assistants" });
  return within(list).getAllByRole("listitem", { name: /./ });
}

function row(name: RegExp) {
  return screen.getByRole("listitem", { name });
}

describe("Connected assistants", () => {
  it("lists each assistant with its host, workspace, permissions in words, and times", async () => {
    renderAt(PAGE, {
      workspaces: stubWorkspaces({ listGrants: () => Promise.resolve([CLAUDE, NAMELESS]) }),
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Connected assistants" }),
    ).toBeInTheDocument();
    expect(await rows()).toHaveLength(2);

    const claude = row(/^Claude Code/);
    // The name is the client's own claim, so the host its metadata URL proves stands beside it.
    expect(within(claude).getByRole("heading", { level: 2 })).toHaveTextContent(
      "Claude Code claude.ai",
    );
    expect(within(claude).getByText("claude.ai")).toHaveClass("mono");
    expect(within(claude).getByText("Acme")).toBeInTheDocument();
    expect(claude).toHaveTextContent(
      /Go live and manage sending\s*Make workflows live and resume them/,
    );
    expect(claude).toHaveTextContent(/Read\s*Customers, events, workflows/);
    expect(claude).not.toHaveTextContent(/Send mail directly/);
    expect(claude).toHaveTextContent(/Last used/);
    expect(claude).toHaveTextContent(/Expires/);
    // Connected to the minute, as Last used, so two connections of one client differ.
    expect(claude).toHaveTextContent(`Connected ${formatDateTime(CLAUDE.createdAt)}`);
    // The permissions are introduced as what it can do.
    expect(within(claude).getByRole("list", { name: "It can:" })).toHaveTextContent(
      /Write\s*Edit customers/,
    );

    // With no name, the host alone names it; never used says so.
    const nameless = row(/^tools\.example\.test/);
    expect(within(nameless).getByRole("heading", { level: 2 })).toHaveTextContent(
      /^tools\.example\.test$/,
    );
    expect(nameless).toHaveTextContent("Never used");
    expect(nameless).toHaveTextContent("Side project");
  });

  it("shows a client ID that is not an https URL as it is", async () => {
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () =>
          Promise.resolve([
            { ...NAMELESS, clientId: "client_123" },
            { ...THIRD, clientId: "http://plain.example.test/c.json" },
          ]),
      }),
    });
    const [first, second] = await rows();
    expect(within(first!).getByRole("heading", { level: 2 })).toHaveTextContent("client_123");
    // A client ID is https only (CIMD): any other URL is not shortened to a host it does not prove.
    expect(within(second!).getByRole("heading", { level: 2 })).toHaveTextContent(
      "http://plain.example.test/c.json",
    );
  });

  it("sets a client's name apart from the dashboard's words", async () => {
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () => Promise.resolve([{ ...CLAUDE, clientName: "Customer.lite" }]),
      }),
    });
    const [only] = await rows();
    // A client chooses its own name, so it could pose as the dashboard: it is tinted as author text.
    expect(within(only!).getByText("Customer.lite")).toHaveAttribute("data-author-text", "tinted");
  });

  it("asks before revoking, says what stops and what keeps working, and Cancel or Escape changes nothing", async () => {
    const user = userEvent.setup();
    const revokeGrant = vi.fn(() => Promise.resolve());
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () => Promise.resolve([CLAUDE, NAMELESS]),
        revokeGrant,
      }),
    });
    await rows();
    await user.click(revokeClaude());
    // Focus starts on Cancel, so a held Enter cannot run past the question into the revoke.
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    // Both answers carry the question's warning, so a screen reader hears it on Cancel.
    for (const answer of ["Cancel", "Revoke access"]) {
      expect(screen.getByRole("button", { name: answer })).toHaveAccessibleDescription(
        /^Claude Code \(claude\.ai\) loses access to Acme at once\./,
      );
    }
    expect(row(/^Claude Code/)).toHaveTextContent(
      "Claude Code (claude.ai) loses access to Acme at once. What it added or changed stays. Workflows it activated or resumed keep running, webhook endpoints it set up or changed keep receiving your customers' data, and sending domains stay as it left them. Review them under Workflows, Sending, and Integrations. To use it again, connect it again.",
    );
    // The client in the question is the client's own words, set apart.
    expect(
      within(row(/^Claude Code/))
        .getAllByText("Claude Code")
        .at(-1),
    ).toHaveAttribute("data-author-text", "tinted");

    await user.keyboard("{Enter}");
    expect(revokeGrant).not.toHaveBeenCalled();
    expect(revokeClaude()).toHaveFocus();

    await user.click(revokeClaude());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Revoke access" })).toBeNull();
    expect(revokeClaude()).toHaveFocus();

    // An assistant that may not activate workflows has nothing of that kind to keep.
    await user.click(revokeNameless());
    expect(row(/^tools\.example\.test/)).toHaveTextContent(
      "tools.example.test loses access to Side project at once. To use it again, connect it again.",
    );
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it("revokes, removes the row, says so, and moves focus to the title", async () => {
    const user = userEvent.setup();
    const answer = deferred<void>();
    const revokeGrant = vi.fn(() => answer.promise);
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () => Promise.resolve([CLAUDE, NAMELESS]),
        revokeGrant,
      }),
    });
    await rows();
    await user.click(revokeClaude());
    const confirm = screen.getByRole("button", { name: "Revoke access" });
    await user.click(confirm);
    expect(revokeGrant).toHaveBeenCalledWith("grt_1");
    // Held, but still focusable, so focus stays in the question while the answer is on its way.
    const busy = screen.getByRole("button", { name: "Revoking…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).toHaveFocus();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    await user.click(cancel);
    await user.click(busy);
    await user.keyboard("{Escape}");
    expect(revokeGrant).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Revoking…" })).toBeInTheDocument();

    answer.resolve();
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: /^Claude Code/ })).toBeNull(),
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(
      "Revoked the access of Claude Code (claude.ai) to Acme. Its next request is refused.",
    );
    // The client's name in the notice is its own words, set apart as in the row.
    expect(within(status).getByText("Claude Code")).toHaveAttribute("data-author-text", "tinted");
    // The focus moves in an effect, which can run after the render that removes the row.
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
    expect(await rows()).toHaveLength(1);
  });

  it("holds the other rows' Revoke while a revoke is on its way, so its answer is not hidden", async () => {
    const user = userEvent.setup();
    const answer = deferred<void>();
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () => Promise.resolve([CLAUDE, NAMELESS]),
        revokeGrant: () => answer.promise,
      }),
    });
    await rows();
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    const other = revokeNameless();
    expect(other).toBeDisabled();

    answer.reject(new Error("network"));
    expect(await within(row(/^Claude Code/)).findByRole("alert")).toBeInTheDocument();
    expect(other).toBeEnabled();
  });

  it("shows the empty state once the last assistant is revoked", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () => Promise.resolve([CLAUDE]),
        revokeGrant: () => Promise.resolve(),
      }),
    });
    await rows();
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    expect(await screen.findByText("No assistants connected")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^Revoked the access of Claude Code/);
  });

  it("takes the row off at once, and reads the list again, when the grant is not one of the user's", async () => {
    const user = userEvent.setup();
    const reread = deferred<Grant[]>();
    const listGrants = vi
      .fn<() => Promise<Grant[]>>()
      .mockResolvedValueOnce([CLAUDE, NAMELESS])
      .mockReturnValueOnce(reread.promise);
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants,
        // not_found: no such grant of the user's. An ended or revoked one revokes without error.
        revokeGrant: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await rows();
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: /^Claude Code/ })).toBeNull(),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Claude Code (claude.ai) is no longer one of your connected assistants.",
    );
    expect(listGrants).toHaveBeenCalledTimes(2);

    reread.resolve([NAMELESS]);
    expect(await rows()).toHaveLength(1);
  });

  it("does not bring back a revoked row with a read that started before the revoke", async () => {
    const user = userEvent.setup();
    const reread = deferred<Grant[]>();
    const listGrants = vi
      .fn<() => Promise<Grant[]>>()
      .mockResolvedValueOnce([CLAUDE, NAMELESS, THIRD])
      .mockReturnValueOnce(reread.promise);
    const revokeGrant = vi
      .fn<(id: string) => Promise<void>>()
      .mockRejectedValueOnce(new WorkspacesError("not_found"))
      .mockResolvedValue();
    renderAt(PAGE, { workspaces: stubWorkspaces({ listGrants, revokeGrant }) });
    await rows();
    // Claude Code's not_found starts a read; the read is held while Side project's revoke lands.
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    await waitFor(() => expect(listGrants).toHaveBeenCalledTimes(2));
    await user.click(revokeNameless());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: /^tools\.example\.test/ })).toBeNull(),
    );

    // The held read was taken before that revoke, so it still has the grant.
    reread.resolve([NAMELESS, THIRD]);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(row(/^third\.example\.test/)).toBeInTheDocument();
  });

  it("keeps the latest read's answer when an earlier one answers after it", async () => {
    const user = userEvent.setup();
    const first = deferred<Grant[]>();
    const second = deferred<Grant[]>();
    const listGrants = vi
      .fn<() => Promise<Grant[]>>()
      .mockResolvedValueOnce([CLAUDE, NAMELESS, THIRD])
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants,
        revokeGrant: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await rows();
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    await user.click(revokeNameless());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    await waitFor(() => expect(listGrants).toHaveBeenCalledTimes(3));

    second.resolve([THIRD]);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    first.resolve([THIRD, FOURTH]);
    await first.promise;
    expect(await rows()).toHaveLength(1);
    expect(screen.queryByRole("listitem", { name: /^fourth\.example\.test/ })).toBeNull();
  });

  it("keeps the row and its confirmation when a revoke fails, and says it may not have happened", async () => {
    const user = userEvent.setup();
    const revokeGrant = vi
      .fn<(id: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue();
    renderAt(PAGE, {
      workspaces: stubWorkspaces({ listGrants: () => Promise.resolve([CLAUDE]), revokeGrant }),
    });
    await rows();
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    const alert = await within(row(/^Claude Code/)).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The access may not have been revoked. Try again: revoking twice is safe.",
    );
    // Focus never left the question, so Revoke access is where it was.
    expect(screen.getByRole("button", { name: "Revoke access" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: /^Claude Code/ })).toBeNull(),
    );
  });

  it("says nothing was changed when the server is busy, and keeps the row", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () => Promise.resolve([CLAUDE]),
        revokeGrant: () => Promise.reject(serverBusy()),
      }),
    });
    await rows();
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    expect(await within(row(/^Claude Code/)).findByRole("alert")).toHaveTextContent(
      SERVER_BUSY_UNCHANGED_TEXT,
    );
  });

  it("says the session ended when a revoke is unauthorized", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () => Promise.resolve([CLAUDE]),
        revokeGrant: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    await rows();
    await user.click(revokeClaude());
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    expect(await within(row(/^Claude Code/)).findByRole("alert")).toHaveTextContent(
      /Your session has ended|still signed in/,
    );
  });

  it("gives the MCP command to connect one when none is connected and MCP OAuth is on", async () => {
    addPageMeta(MCP_OAUTH_META_NAME, "true");
    addPageMeta(MCP_URL_META_NAME, "https://mcp.example.test/mcp");
    renderAt(PAGE);
    expect(await screen.findByText("No assistants connected")).toBeInTheDocument();
    expect(
      screen.getByText(
        "claude mcp add --transport http customer-lite https://mcp.example.test/mcp",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy command" })).toBeInTheDocument();
    expect(screen.getByText(/run/)).toHaveTextContent(/\/mcp/);
  });

  it("points to API keys when assistants connect with a key here", async () => {
    renderAt(PAGE);
    expect(await screen.findByText("No assistants connected")).toBeInTheDocument();
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "API keys" }),
    ).toHaveAttribute("href", "/settings/api-keys");
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
  });

  it("says why the list could not be read, and Try again reads it again", async () => {
    const user = userEvent.setup();
    const listGrants = vi
      .fn<() => Promise<Grant[]>>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue([CLAUDE]);
    renderAt(PAGE, { workspaces: stubWorkspaces({ listGrants }) });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load your connected assistants");
    expect(alert).toHaveTextContent("The dashboard could not reach the server.");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await rows()).toHaveLength(1);
  });

  it("says the server is busy when the API answers temporarily_unavailable", async () => {
    const listGrants = vi.fn<() => Promise<Grant[]>>().mockRejectedValue(serverBusy());
    renderAt(PAGE, { workspaces: stubWorkspaces({ listGrants }) });
    expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_TEXT);
  });

  it("does not say the server was out of reach when it answered with an error", async () => {
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listGrants: () =>
          Promise.reject(Object.assign(new Error("internal"), { code: "internal" })),
      }),
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The server could not list them. Try again.");
    expect(alert).not.toHaveTextContent(/could not reach/);
  });

  it("is open to a member, since the assistants are the user's own", async () => {
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
        listGrants: () => Promise.resolve([CLAUDE]),
      }),
    });
    expect(await rows()).toHaveLength(1);
    expect(revokeClaude()).toBeEnabled();
  });

  it("is in the Settings navigation", async () => {
    renderAt(PAGE);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Connected assistants" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});

describe("the fake client's grants", () => {
  const OTHER = { id: "user-2", email: "other@example.test" };

  /** A fake whose stored state has one workspace with the test user and OTHER, and grants of both. */
  function fakeWithGrants(now = Date.UTC(2026, 10, 24), project: unknown = undefined) {
    const stored = [
      {
        id: "ws_1",
        name: "Acme",
        createdAt: 0,
        createdBy: TEST_SESSION.user.id,
        idempotencyKey: "a",
        members: [
          {
            userId: TEST_SESSION.user.id,
            email: TEST_SESSION.user.email,
            role: "admin",
            createdAt: 0,
          },
          { userId: OTHER.id, email: OTHER.email, role: "member", createdAt: 0 },
        ],
        project:
          project === undefined ? { id: "prj_1", createdAt: 0, idempotencyKey: null } : project,
        grants: [
          { ...CLAUDE, id: "grt_old", createdAt: 1, userId: TEST_SESSION.user.id, revokedAt: null },
          { ...CLAUDE, id: "grt_new", createdAt: 2, userId: TEST_SESSION.user.id, revokedAt: null },
          { ...CLAUDE, id: "grt_theirs", userId: OTHER.id, revokedAt: null },
          {
            ...CLAUDE,
            id: "grt_ended",
            expiresAt: now - 1,
            userId: TEST_SESSION.user.id,
            revokedAt: null,
          },
        ],
      },
    ];
    sessionStorage.setItem(FAKE_WORKSPACES_STORAGE_KEY, JSON.stringify(stored));
    return createFakeWorkspacesClient({
      currentUser: async () => TEST_SESSION.user,
      now: () => now,
    });
  }

  it("lists only the user's own usable grants, newest first, as the API shapes them", async () => {
    const grants = await fakeWithGrants().listGrants();
    expect(grants.map((grant) => grant.id)).toEqual(["grt_new", "grt_old"]);
    expect(grants[0]).toEqual({ ...CLAUDE, id: "grt_new", createdAt: 2 });
  });

  it("revokes the user's own grant, again without error, and not another user's", async () => {
    const client = fakeWithGrants();
    await client.revokeGrant("grt_new");
    await client.revokeGrant("grt_new");
    expect((await client.listGrants()).map((grant) => grant.id)).toEqual(["grt_old"]);
    await expect(client.revokeGrant("grt_theirs")).rejects.toMatchObject({ code: "not_found" });
    await expect(client.revokeGrant("grt_unknown")).rejects.toMatchObject({ code: "not_found" });
  });

  it("fails loudly on a grant in a workspace with no project, which the API cannot hold", async () => {
    await expect(fakeWithGrants(Date.UTC(2026, 10, 24), null).listGrants()).rejects.toThrow(
      /no project/,
    );
  });
});
