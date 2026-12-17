// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_OAUTH_META_NAME } from "../src/mcp-oauth-meta";
import { MCP_URL_META_NAME } from "../src/mcp-url-meta";
import { createFakeProjectClient, type FakeWorkflow } from "../src/project/fake-project-client";
import type { ProjectClient, WorkflowSummary } from "../src/project/project-client";
import type { ApiKey, Workspace, WorkspacesClient } from "../src/workspaces/workspaces-client";
import {
  addPageMeta,
  deferred,
  precedes,
  removePageMeta,
  renderAt,
  stubWorkspaces,
  TEST_WORKSPACE,
} from "./render";
import { PROJECT, TRIAL } from "./workflow-fixtures";

// Your assistant on the Overview (DESIGN.md, "Overview"): the user's AI assistant authors the
// workflows over MCP, so the home keeps one compact way to connect it, as Customer.io keeps its
// Agent within reach. It is no checklist: the dashboard cannot read whether Claude Code is
// connected, so it claims nothing about it, and the command is open only while nothing exists.

const ORIGINAL = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");

/** Replaces the clipboard after user-event has installed its own. */
function setClipboard(clipboard: Pick<Clipboard, "writeText"> | undefined) {
  Object.defineProperty(window.navigator, "clipboard", { value: clipboard, configurable: true });
}

afterEach(() => {
  vi.restoreAllMocks();
  removePageMeta();
  localStorage.clear();
  if (ORIGINAL === undefined) Reflect.deleteProperty(window.navigator, "clipboard");
  else Object.defineProperty(window.navigator, "clipboard", ORIGINAL);
});

const KEY: ApiKey = {
  id: "key_1",
  prefix: "cl_sk_",
  last4: "abcd",
  createdAt: 0,
  createdBy: "user-1",
  revokedAt: null,
  name: null,
  lastUsedAt: null,
};

/** TEST_WORKSPACE with PROJECT, whose keys are `keys`. */
const withKeys = (keys: ApiKey[], overrides: Partial<WorkspacesClient> = {}) =>
  stubWorkspaces({
    listProjects: () => Promise.resolve([PROJECT]),
    listApiKeys: () => Promise.resolve(keys),
    ...overrides,
  });
const asMember = (overrides: Partial<WorkspacesClient> = {}) =>
  withKeys([KEY], {
    listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
    ...overrides,
  });
const withWorkflows = (workflows: FakeWorkflow[]) =>
  createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });

const region = () => screen.findByRole("region", { name: "Your assistant" });
/** Waits until the project's workflows were read: Needs attention then says what it found. */
const read = () =>
  screen.findAllByText(/No version is waiting for approval|awaiting approval|^No project yet$/);
/** The disclosure once the read answered: it is drawn afresh then, open or closed by what it found. */
const disclosure = async () => {
  await read();
  return (await within(await region()).findByText("Connect Claude Code", { selector: "summary" }))
    .parentElement!;
};

describe("Your assistant on the Overview", () => {
  it("stands beside Recent changes, above it, and says what the assistant does without claiming it is connected", async () => {
    renderAt("/", { workspaces: withKeys([KEY]), project: withWorkflows([TRIAL]) });
    const shown = await region();
    expect(shown.closest(".overview-side")).not.toBeNull();
    expect(precedes(shown, await screen.findByRole("region", { name: "Recent changes" }))).toBe(
      true,
    );
    expect(shown).toHaveTextContent(
      "Your AI assistant writes and changes workflows over MCP. Saving never makes a version live: that is a separate, confirmed step.",
    );
    expect(shown).not.toHaveTextContent(/is connected|not connected|\(done\)|Next/);
  });

  it("opens the command, leading the main column, while the project has no workflow", async () => {
    renderAt("/", { workspaces: withKeys([KEY]), project: withWorkflows([]) });
    await waitFor(async () => expect(await disclosure()).toHaveAttribute("open"));
    expect(screen.getByRole("button", { name: "Copy" })).toBeVisible();
    expect((await region()).closest(".overview-main")).not.toBeNull();
  });

  it("keeps the command closed, one press away, once the project has a workflow", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: withKeys([KEY]), project: withWorkflows([TRIAL]) });
    await read();
    const details = await disclosure();
    expect(details).not.toHaveAttribute("open");
    await user.click(within(details).getByText("Connect Claude Code"));
    expect(details).toHaveAttribute("open");
    expect(within(details).getByRole("button", { name: "Copy" })).toBeVisible();
  });

  it("copies the command and says so", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn<Clipboard["writeText"]>().mockResolvedValue(undefined);
    setClipboard({ writeText });
    renderAt("/");
    await waitFor(async () => expect(await disclosure()).toHaveAttribute("open"));
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copied.")).toHaveAttribute("role", "status");
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toMatch(
      /^claude mcp add --transport http customer-lite \S+\/mcp --header "Authorization: Bearer <your API key>"$/,
    );
  });

  it("says to select the text when the browser has no clipboard", async () => {
    const user = userEvent.setup();
    setClipboard(undefined);
    renderAt("/");
    await waitFor(async () => expect(await disclosure()).toHaveAttribute("open"));
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copy failed. Select the text instead.")).toHaveAttribute(
      "role",
      "status",
    );
  });

  describe("the MCP URL in the command", () => {
    const command = async () => (await screen.findByText(/^claude mcp add /)).textContent;

    it("is the one the Worker names in the page, not the page's origin", async () => {
      addPageMeta(MCP_URL_META_NAME, "https://mcp.example.test/mcp");
      renderAt("/");
      expect(await command()).toBe(
        'claude mcp add --transport http customer-lite https://mcp.example.test/mcp --header "Authorization: Bearer <your API key>"',
      );
    });

    it("is the page's origin's /mcp where the page names none, as in development", async () => {
      renderAt("/");
      expect(await command()).toContain(` ${window.location.origin}/mcp `);
    });
  });

  describe("where an assistant connects with a project API key", () => {
    it("tells an admin to connect with a key", async () => {
      renderAt("/", { workspaces: withKeys([KEY]) });
      const details = await disclosure();
      expect(
        within(details).getByText("Add this MCP server to Claude Code, with a project API key:"),
      ).toBeInTheDocument();
    });

    it("tells a member to use the key an admin gave, and reads no keys", async () => {
      const listApiKeys = vi.fn<WorkspacesClient["listApiKeys"]>(() => Promise.resolve([]));
      renderAt("/", { workspaces: asMember({ listApiKeys }) });
      const details = await disclosure();
      expect(
        within(details).getByText(
          "Add this MCP server to Claude Code, with the project API key an admin gave you:",
        ),
      ).toBeInTheDocument();
      await read();
      expect(within(details).queryByRole("link", { name: "API keys" })).toBeNull();
      expect(listApiKeys).not.toHaveBeenCalled();
    });

    it("tells an admin whose project has no active key to create one first, in API keys", async () => {
      renderAt("/", { workspaces: withKeys([{ ...KEY, revokedAt: 5 }]) });
      const details = await disclosure();
      const hint = await within(details).findByText(/^This project has no active API key yet\./);
      expect(hint).toHaveTextContent(
        "This project has no active API key yet. Create one in API keys first; it is shown once.",
      );
      expect(within(hint).getByRole("link", { name: "API keys" })).toHaveAttribute(
        "href",
        "/settings/api-keys",
      );
      expect(precedes(hint, within(details).getByText(/^claude mcp add /))).toBe(true);
    });

    it("says nothing of keys once the project has an active one", async () => {
      renderAt("/", { workspaces: withKeys([{ ...KEY, id: "key_0", revokedAt: 5 }, KEY]) });
      await read();
      expect(screen.queryByText(/no active API key/)).toBeNull();
    });

    it("asks an admin with no project yet for a key, on API keys, where its project is created", async () => {
      const listApiKeys = vi.fn<WorkspacesClient["listApiKeys"]>();
      renderAt("/", { workspaces: stubWorkspaces({ listApiKeys }) });
      await screen.findByText("No project yet");
      const hint = await within(await disclosure()).findByText(/^This workspace has no project/);
      expect(hint).toHaveTextContent(
        "This workspace has no project yet. Create its first API key in API keys, which creates the project; the key is shown once.",
      );
      expect(within(hint).getByRole("link", { name: "API keys" })).toBeVisible();
      expect(screen.queryByText(/no active API key/)).toBeNull();
      expect(listApiKeys).not.toHaveBeenCalled();
    });

    it("reads the keys of the workspace's project, and of no other", async () => {
      const listApiKeys = vi.fn<WorkspacesClient["listApiKeys"]>(() => Promise.resolve([]));
      renderAt("/", { workspaces: withKeys([], { listApiKeys }) });
      await screen.findByText(/no active API key/);
      expect(listApiKeys.mock.calls).toEqual([[PROJECT.id]]);
    });

    it("does not ask an admin with no key for one while the workflows are read", async () => {
      const read = deferred<WorkflowSummary[]>();
      const listWorkflows = vi.fn<ProjectClient["listWorkflows"]>(() => read.promise);
      renderAt("/", {
        workspaces: withKeys([]),
        project: { ...createFakeProjectClient(), listWorkflows },
      });
      await waitFor(() => expect(listWorkflows).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByText(/no active API key/)).toBeNull();
      read.resolve([]);
      expect(await screen.findByText(/no active API key/)).toBeVisible();
    });

    it("asks for nothing when the keys could not be read, and raises no alert for them", async () => {
      renderAt("/", {
        workspaces: withKeys([], { listApiKeys: () => Promise.reject(new TypeError("network")) }),
        project: withWorkflows([TRIAL]),
      });
      await read();
      expect(screen.queryByText(/no active API key/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("reads again as a member when the keys are refused to an admin who is one no longer", async () => {
      let role: Workspace["role"] = "admin";
      const listApiKeys = vi.fn<WorkspacesClient["listApiKeys"]>(() => {
        role = "member";
        return Promise.reject(Object.assign(new Error("forbidden"), { code: "forbidden" }));
      });
      renderAt("/", {
        workspaces: withKeys([], {
          listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
          listApiKeys,
        }),
      });
      expect(
        await within(await disclosure()).findByText(
          "Add this MCP server to Claude Code, with the project API key an admin gave you:",
        ),
      ).toBeVisible();
      expect(listApiKeys).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(/no active API key/)).toBeNull();
    });

    describe("after a switch to another workspace", () => {
      const SIDE: Workspace = {
        id: "ws_2",
        name: "Side",
        createdAt: 0,
        role: "admin",
        sendApprovalRequired: false,
      };
      const two = (overrides: Partial<WorkspacesClient>) =>
        stubWorkspaces({
          listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, SIDE]),
          listProjects: (workspaceId) =>
            Promise.resolve([workspaceId === "ws_1" ? PROJECT : { id: "prj_2", createdAt: 0 }]),
          ...overrides,
        });
      async function switchToSide(user: ReturnType<typeof userEvent.setup>) {
        await user.click(screen.getByRole("button", { name: /Acme/ }));
        await user.click(screen.getByRole("button", { name: "Side" }));
      }

      it("reads the other workspace's project's keys, and never shows the first one's as its own", async () => {
        const user = userEvent.setup();
        const sideRead = deferred<ApiKey[]>();
        const listApiKeys = vi.fn<WorkspacesClient["listApiKeys"]>((projectId) =>
          projectId === PROJECT.id ? Promise.resolve([KEY]) : sideRead.promise,
        );
        renderAt("/", { workspaces: two({ listApiKeys }) });
        await read();
        expect(screen.queryByText(/no active API key/)).toBeNull();
        await switchToSide(user);
        await waitFor(() => expect(listApiKeys).toHaveBeenCalledWith("prj_2"));
        sideRead.resolve([]);
        expect(await screen.findByText(/no active API key/)).toBeVisible();
        expect(listApiKeys.mock.calls.map(([id]) => id)).toEqual(["prj_1", "prj_2"]);
      });

      // The shell starts the page afresh on a switch, so the late answer has no page to land in.
      it("drops the first workspace's keys when they arrive after the switch", async () => {
        const user = userEvent.setup();
        const firstRead = deferred<ApiKey[]>();
        const listApiKeys = vi.fn<WorkspacesClient["listApiKeys"]>((projectId) =>
          projectId === PROJECT.id ? firstRead.promise : Promise.resolve([]),
        );
        renderAt("/", { workspaces: two({ listApiKeys }) });
        await waitFor(() => expect(listApiKeys).toHaveBeenCalledWith("prj_1"));
        await switchToSide(user);
        expect(await screen.findByText(/no active API key/)).toBeVisible();
        firstRead.resolve([KEY]);
        await act(async () => {});
        expect(screen.getByText(/no active API key/)).toBeVisible();
      });
    });

    it("keeps the key in the command where the page says anything else of MCP OAuth", async () => {
      addPageMeta(MCP_OAUTH_META_NAME, "false");
      renderAt("/");
      expect((await screen.findByText(/^claude mcp add /)).textContent).toMatch(
        /Bearer <your API key>"$/,
      );
    });
  });

  // MCP OAuth (ADR 0051): the assistant signs in through the browser, so connecting it needs no key.
  describe("where the page says MCP OAuth is on", () => {
    beforeEach(() => addPageMeta(MCP_OAUTH_META_NAME, "true"));

    it.each([
      ["an admin", () => withKeys([])],
      ["a member, who connects as an admin does", () => asMember()],
    ])(
      "gives %s a command with no key in it, then says to allow it in the browser",
      async (_, workspaces) => {
        addPageMeta(MCP_URL_META_NAME, "https://mcp.example.test/mcp");
        renderAt("/", { workspaces: workspaces() });
        const details = await disclosure();
        const before = within(details).getByText(
          "Add this MCP server to Claude Code; no API key is needed:",
        );
        const command = within(details).getByText(/^claude mcp add /);
        const after = within(details).getByText(/^Then run/);
        expect(after).toHaveTextContent(
          "Then run /mcp in Claude Code and allow it in your browser, signing in if asked.",
        );
        expect(within(after).getByText("/mcp")).toHaveClass("mono");
        expect(command.textContent).toBe(
          "claude mcp add --transport http customer-lite https://mcp.example.test/mcp",
        );
        expect(precedes(before, command)).toBe(true);
        expect(precedes(command, after)).toBe(true);
        await read();
        expect(screen.queryByText(/no active API key/)).toBeNull();
      },
    );

    it("asks an admin with no project yet to create it in API keys: a sign-in needs a project", async () => {
      renderAt("/", { workspaces: stubWorkspaces() });
      await screen.findByText("No project yet");
      expect(
        await within(await disclosure()).findByText(/^This workspace has no project yet\./),
      ).toBeVisible();
    });

    it("links to Connected assistants, where the assistants a person connected are listed", async () => {
      renderAt("/", { workspaces: withKeys([KEY]) });
      expect(
        within(await disclosure()).getByRole("link", { name: "Connected assistants" }),
      ).toHaveAttribute("href", "/settings/connected-assistants");
    });
  });

  it("writes nothing about keys to the console, read or refused", async () => {
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const shown = renderAt("/", { workspaces: withKeys([]) });
    await screen.findByText(/no active API key/);
    shown.unmount();
    renderAt("/", {
      workspaces: withKeys([], { listApiKeys: () => Promise.reject(new TypeError("network")) }),
    });
    await read();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe("Your assistant in a workspace with no project yet", () => {
  it("asks a member for no key: only an admin creates the project", async () => {
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
      }),
    });
    await screen.findByText("No project yet");
    await disclosure();
    expect(screen.queryByText(/no active API key/)).toBeNull();
  });
});
