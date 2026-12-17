// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeWorkspacesClient,
  FAKE_WORKSPACES_STORAGE_KEY,
  WorkspacesError,
} from "../src/workspaces/fake-workspaces-client";
import { MCP_OAUTH_META_NAME } from "../src/mcp-oauth-meta";
import { formatDateTime } from "../src/ui/format";
import type { ApiKey, WorkspacesClient } from "../src/workspaces/workspaces-client";
import {
  addPageMeta,
  removePageMeta,
  renderAt,
  stubClient,
  stubWorkspaces,
  TEST_SESSION,
  TEST_WORKSPACE,
} from "./render";

const ORIGINAL_CLIPBOARD = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");

afterEach(() => {
  vi.restoreAllMocks();
  removePageMeta();
  localStorage.clear();
  sessionStorage.clear();
  if (ORIGINAL_CLIPBOARD === undefined) Reflect.deleteProperty(window.navigator, "clipboard");
  else Object.defineProperty(window.navigator, "clipboard", ORIGINAL_CLIPBOARD);
});

const PAGE = "/settings/api-keys";
const SIDE = {
  id: "ws_2",
  name: "Side project",
  createdAt: 0,
  role: "admin" as const,
  sendApprovalRequired: false,
};
const PROJECT = { id: "prj_1", createdAt: 0 };
const KEY: ApiKey = {
  id: "key_1",
  prefix: "cl_sk_",
  last4: "abcd",
  createdAt: Date.UTC(2026, 10, 1),
  createdBy: TEST_SESSION.user.id,
  revokedAt: null,
  name: null,
  lastUsedAt: null,
};

/**
 * The fake actions as the test user, with one workspace: one created in the
 * dashboard, which has its project, or with `withProject: false` one from
 * before workspaces were created with their project.
 */
async function fake({ withProject }: { withProject: boolean }): Promise<WorkspacesClient> {
  if (!withProject) {
    const { id, email } = TEST_SESSION.user;
    const older = {
      id: "ws_older",
      name: "Acme",
      createdAt: 0,
      createdBy: id,
      idempotencyKey: "o",
    };
    const members = [{ userId: id, email, role: "admin", createdAt: 0 }];
    sessionStorage.setItem(FAKE_WORKSPACES_STORAGE_KEY, JSON.stringify([{ ...older, members }]));
  }
  const client = createFakeWorkspacesClient({
    currentUser: async () => TEST_SESSION.user,
    now: () => Date.UTC(2026, 10, 20),
  });
  if (withProject) await client.createWorkspace("Acme", "key-Acme");
  return client;
}

/** Stubbed actions where TEST_WORKSPACE has PROJECT, whose keys are `keys`. */
function stubProject(keys: ApiKey[], overrides: Partial<WorkspacesClient> = {}) {
  return stubWorkspaces({
    listProjects: () => Promise.resolve([PROJECT]),
    listApiKeys: () => Promise.resolve(keys),
    ...overrides,
  });
}

/** The page's status line whose whole text, the key's name and redacted form included, matches. */
function findNotice(text: RegExp) {
  return screen.findByText(
    (_, element) =>
      element?.getAttribute("role") === "status" && text.test(element.textContent ?? ""),
  );
}

/** Opens the New API key form, types `name` if given, and creates the key. */
async function createKey(user: ReturnType<typeof userEvent.setup>, name?: string) {
  await user.click(await screen.findByRole("button", { name: "Create API key" }));
  const form = await screen.findByRole("form", { name: "New API key" });
  if (name !== undefined) await user.type(within(form).getByLabelText("Name (optional)"), name);
  await user.click(within(form).getByRole("button", { name: "Create key" }));
}

function setClipboard(clipboard: Pick<Clipboard, "writeText"> | undefined) {
  Object.defineProperty(window.navigator, "clipboard", { value: clipboard, configurable: true });
}

describe("API keys", () => {
  it("offers a workspace created in the dashboard its first key, with no project to create", async () => {
    renderAt(PAGE, { workspaces: await fake({ withProject: true }) });
    expect(
      await screen.findByRole("button", { name: "Create API key" }, { timeout: 5000 }),
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Create project" })).not.toBeInTheDocument();
  });

  it("creates the project of a workspace from before workspaces had one", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: await fake({ withProject: false }) });
    // The file's first render also pays for jsdom and React warming up, which a loaded
    // machine can stretch past the default second.
    const create = await screen.findByRole("button", { name: "Create project" }, { timeout: 5000 });
    // The tracking the new project gets is said where it is created (ADR 0046).
    expect(create).toHaveAccessibleDescription(
      /^Open and click tracking is on by default It covers opens and clicks in the new project's HTML email\. An admin can turn either off in Settings, under Tracking, right after it is created\. Opens and clicks are recorded where this installation has a tracking host\.$/,
    );
    await user.click(create);
    expect(await screen.findByText("No API keys yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create API key" })).toBeEnabled();
  });

  it("shows a new key once, with a copy button and a warning, until Done", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn<Clipboard["writeText"]>().mockResolvedValue(undefined);
    const logged = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    renderAt(PAGE, { workspaces: await fake({ withProject: true }) });
    await createKey(user);

    const panel = await screen.findByRole("region", { name: "Copy your new key" });
    const secret = within(panel).getByText(/^cl_sk_\w{20,}$/).textContent!;
    expect(within(panel).getByRole("button", { name: "Copy key" })).toHaveFocus();
    expect(panel).toHaveTextContent(/only time/);
    expect(panel).toHaveTextContent(/revoke it and create another/);
    setClipboard({ writeText });
    await user.click(within(panel).getByRole("button", { name: "Copy key" }));
    expect(writeText).toHaveBeenCalledWith(secret);
    expect(await within(panel).findByText("Copied.")).toHaveAttribute("role", "status");

    const table = screen.getByRole("table", { name: "API keys of Acme" });
    const newRow = within(table)
      .getByText(`cl_sk_…${secret.slice(-4)}`)
      .closest("tr")!;
    // A plain word beside the key in mono, not a tag; and no description under the heading.
    expect(within(newRow).getByText("New")).toHaveClass("muted");
    expect(table.querySelector(".tag, .chip, code")).toBeNull();
    expect(screen.getByRole("main").querySelector(".page-header p")).toBeNull();
    expect(within(table).getByText("Active")).toBeInTheDocument();
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(secret);
    expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls))).not.toContain(secret);
    // A second key would replace this secret before it is stored, so Create waits for Done.
    expect(screen.getByRole("button", { name: "Create API key" })).toBeDisabled();

    await user.click(within(panel).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: "Copy your new key" })).toBeNull();
    expect(screen.queryByText(secret)).toBeNull();
    expect(within(table).queryByText("New")).toBeNull();
    expect(screen.getByRole("button", { name: "Create API key" })).toHaveFocus();
  });

  it("names a new key, shows its name in the list and the notice, and leaves the name optional", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: await fake({ withProject: true }) });
    await user.click(await screen.findByRole("button", { name: "Create API key" }));
    const form = await screen.findByRole("form", { name: "New API key" });
    const name = within(form).getByLabelText("Name (optional)");
    // Focus moves to the name; the page's create button waits while the form is open.
    expect(name).toHaveFocus();
    expect(name).toHaveAttribute("maxlength", "100");
    expect(name).toHaveAccessibleDescription(/tell keys apart later\. It cannot be changed/);
    expect(screen.getByRole("button", { name: "Create API key" })).toBeDisabled();
    // Enter submits; leading and trailing spaces are dropped, as the API does.
    await user.type(name, "  Production server {Enter}");

    const panel = await screen.findByRole("region", { name: "Copy your new key" });
    const secret = within(panel).getByText(/^cl_sk_\w{20,}$/).textContent!;
    expect(screen.queryByRole("form", { name: "New API key" })).toBeNull();
    const created = await findNotice(/^Created Production server \(cl_sk_…\w{4}\)\.$/);
    expect(created).toHaveTextContent(`(cl_sk_…${secret.slice(-4)})`);
    expect(within(created).getByText("Production server")).toHaveClass("author-text");
    const table = screen.getByRole("table", { name: "API keys of Acme" });
    const row = within(table).getByText("Production server").closest("tr")!;
    expect(within(row).getByText("Never")).toHaveClass("muted");
    expect(
      within(row).getByRole("button", {
        name: `Revoke Production server (cl_sk_…${secret.slice(-4)})`,
      }),
    ).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: "Done" }));
    await createKey(user);
    await screen.findByRole("region", { name: "Copy your new key" });
    expect(within(table).getByText("No name")).toHaveClass("muted");
  });

  it("closes the New API key form on Cancel, creating nothing, and returns focus", async () => {
    const user = userEvent.setup();
    const createApiKey = vi.fn<WorkspacesClient["createApiKey"]>();
    renderAt(PAGE, { workspaces: stubProject([], { createApiKey }) });
    await user.click(await screen.findByRole("button", { name: "Create API key" }));
    await user.type(await screen.findByLabelText("Name (optional)"), "Draft");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "New API key" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create API key" })).toHaveFocus();
    expect(createApiKey).not.toHaveBeenCalled();
    // The form opens empty again.
    await user.click(screen.getByRole("button", { name: "Create API key" }));
    expect(await screen.findByLabelText("Name (optional)")).toHaveValue("");
  });

  it("shows each key's name and when it was last used, and a name as text, never markup", async () => {
    const used = Date.UTC(2026, 10, 19, 9, 30);
    const named = {
      ...KEY,
      id: "key_2",
      last4: "wxyz",
      name: "<b>Web</b> server",
      lastUsedAt: used,
    };
    renderAt(PAGE, { workspaces: stubProject([KEY, named]) });
    const table = await screen.findByRole("table", { name: "API keys of Acme" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Name", "Key", "Created", "Last used", "Status", "Actions"]);
    const row = within(table).getByText("<b>Web</b> server").closest("tr")!;
    expect(row.querySelector("b")).toBeNull();
    expect(row).toHaveTextContent(formatDateTime(used));
    // The page says how far behind Last used may be.
    expect(screen.getByText(/^Last used is recorded at most every five minutes/)).toHaveClass(
      "muted",
    );
    const unnamed = within(table).getByText("cl_sk_…abcd").closest("tr")!;
    expect(within(unnamed).getByText("No name")).toBeInTheDocument();
    expect(within(unnamed).getByText("Never")).toBeInTheDocument();
  });

  it("revokes a key only after a confirmation", async () => {
    const user = userEvent.setup();
    const revokeApiKey = vi
      .fn<WorkspacesClient["revokeApiKey"]>()
      .mockResolvedValue({ ...KEY, revokedAt: Date.UTC(2026, 10, 20) });
    renderAt(PAGE, { workspaces: stubProject([KEY], { revokeApiKey }) });

    await user.click(await screen.findByRole("button", { name: "Revoke cl_sk_…abcd" }));
    expect(screen.getByRole("button", { name: "Confirm revoke" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Revoke cl_sk_…abcd" })).toHaveFocus();
    expect(revokeApiKey).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Revoke cl_sk_…abcd" }));
    // The confirmation names the key and says what stops working.
    expect(screen.getByText(/Anything that uses it stops working\./)).toHaveTextContent(
      "Revoke cl_sk_…abcd? Anything that uses it stops working. This cannot be undone.",
    );
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(revokeApiKey).toHaveBeenCalledWith(PROJECT.id, KEY.id);
    expect(await findNotice(/^Revoked cl_sk_…abcd\./)).toHaveTextContent(
      /a backend or an assistant, is refused from now on/,
    );
    const table = screen.getByRole("table", { name: "API keys of Acme" });
    expect(within(table).getByText(/^Revoked /)).toBeInTheDocument();
    expect(within(table).queryByRole("button")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "API keys" })).toHaveFocus();
  });

  it("stacks its table on a narrow screen, each cell after its column's name", async () => {
    renderAt(PAGE, { workspaces: stubProject([KEY]) });
    const table = await screen.findByRole("table", { name: "API keys of Acme" });
    expect(table.closest(".table-wrap")).toHaveClass("table-stack");
    const row = within(table).getAllByRole("row")[1]!;
    expect(within(row).getByText("Active").closest("td")).toHaveAttribute("data-label", "Status");
  });

  it("names a named key in its revoke confirmation, the name tinted as author text", async () => {
    // Where the table scrolls to Actions, the row's Name can be out of view.
    const user = userEvent.setup();
    const named = { ...KEY, name: "Revoke? Done" };
    const revokeApiKey = vi.fn<WorkspacesClient["revokeApiKey"]>(() =>
      Promise.resolve({ ...named, revokedAt: named.createdAt + 1 }),
    );
    renderAt(PAGE, { workspaces: stubProject([named], { revokeApiKey }) });
    await user.click(
      await screen.findByRole("button", { name: "Revoke Revoke? Done (cl_sk_…abcd)" }),
    );
    const question = screen.getByText(/Anything that uses it stops working\./);
    expect(question).toHaveTextContent(
      "Revoke Revoke? Done (cl_sk_…abcd)? Anything that uses it stops working. This cannot be undone.",
    );
    // A name that imitates the page's words cannot pass for them.
    expect(within(question).getByText("Revoke? Done")).toHaveClass("author-text");

    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    const status = await findNotice(/^Revoked/);
    expect(status).toHaveTextContent(/^Revoked Revoke\? Done \(cl_sk_…abcd\)\. Anything/);
    expect(within(status).getByText("Revoke? Done")).toHaveClass("author-text");
  });

  it("forgets a new key's secret when another workspace is chosen", async () => {
    const user = userEvent.setup();
    const created = { key: KEY, secret: "cl_sk_0123456789abcdefghijabcd" };
    renderAt(PAGE, {
      workspaces: stubProject([], {
        listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, SIDE]),
        createApiKey: () => Promise.resolve(created),
      }),
    });
    await createKey(user);
    expect(await screen.findByText(created.secret)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side project" }));
    expect(await screen.findByRole("button", { name: /Side project/ })).toBeInTheDocument();
    expect(screen.queryByText(created.secret)).toBeNull();
  });

  it("shows a member why they cannot see the keys, without asking the API", async () => {
    const listProjects = vi.fn<WorkspacesClient["listProjects"]>();
    renderAt(PAGE, {
      workspaces: stubProject([], {
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
        listProjects,
      }),
    });
    expect(await screen.findByText(/Only admins of Acme/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create API key" })).toBeNull();
    expect(listProjects).not.toHaveBeenCalled();
  });

  it("offers a retry when the keys cannot be read", async () => {
    const user = userEvent.setup();
    const listApiKeys = vi
      .fn<WorkspacesClient["listApiKeys"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValue([KEY]);
    renderAt(PAGE, { workspaces: stubProject([], { listApiKeys }) });
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("cl_sk_…abcd")).toBeInTheDocument();
  });
});

// What a key is for follows how an assistant connects (Your assistant on the Overview): with a
// key, or, where MCP OAuth is on (ADR 0051), by signing in, which leaves the key to the backend.
describe("what the API keys page says a key is for", () => {
  const emptyState = async () => (await screen.findByText("No API keys yet")).closest(".state")!;
  async function newKeyPanel() {
    await createKey(userEvent.setup());
    return screen.findByRole("region", { name: "Copy your new key" });
  }

  it("is the backend and Claude Code, where an assistant connects with a key", async () => {
    renderAt(PAGE, { workspaces: await fake({ withProject: true }) });
    expect(await emptyState()).toHaveTextContent(
      "Create one for your backend, or for Claude Code to connect to Customer.lite.",
    );
    const panel = await newKeyPanel();
    expect(panel).toHaveTextContent(
      "Use it as the Bearer token in the Claude Code command on the Overview, or in your backend's secrets.",
    );
    expect(
      within(panel).getByRole("link", { name: "Claude Code command on the Overview" }),
    ).toHaveAttribute("href", "/");
  });

  it("is the backend alone, where the page says MCP OAuth is on", async () => {
    addPageMeta(MCP_OAUTH_META_NAME, "true");
    renderAt(PAGE, { workspaces: await fake({ withProject: true }) });
    const empty = await emptyState();
    expect(empty).toHaveTextContent("Create one for your backend to send customers and events.");
    expect(empty).not.toHaveTextContent(/Claude Code/);
    const panel = await newKeyPanel();
    expect(panel).toHaveTextContent("Use it in your backend's secrets.");
    expect(panel).not.toHaveTextContent(/Claude Code|Bearer/);
    expect(within(panel).queryByRole("link")).toBeNull();
  });

  it.each([
    [
      false,
      "Only admins of Acme can see and manage its API keys. Ask an admin to create a key for you.",
    ],
    [
      true,
      "Only admins of Acme can see and manage its API keys. Your assistant signs in and needs none; ask an admin for one if your backend needs it.",
    ],
  ])("tells a member what to ask an admin for (MCP OAuth on: %s)", async (oauth, text) => {
    if (oauth) addPageMeta(MCP_OAUTH_META_NAME, "true");
    renderAt(PAGE, {
      workspaces: stubProject([], {
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
      }),
    });
    expect(await screen.findByText(text)).toBeInTheDocument();
  });
});

describe("API keys while the list is read again", () => {
  it("keeps a revoke that lands while a read is in flight", async () => {
    const user = userEvent.setup();
    const KEY2 = { ...KEY, id: "key_2", last4: "wxyz" };
    let answerRead: (keys: ApiKey[]) => void = () => undefined;
    const listApiKeys = vi
      .fn<WorkspacesClient["listApiKeys"]>()
      .mockResolvedValueOnce([KEY, KEY2])
      .mockImplementation(() => new Promise((resolve) => (answerRead = resolve)));
    const revokeApiKey = vi.fn<WorkspacesClient["revokeApiKey"]>((_, keyId) =>
      keyId === KEY.id
        ? Promise.resolve({ ...KEY, revokedAt: Date.UTC(2026, 10, 20) })
        : Promise.reject(new WorkspacesError("not_found")),
    );
    renderAt(PAGE, { workspaces: stubProject([], { listApiKeys, revokeApiKey }) });

    await user.click(await screen.findByRole("button", { name: "Revoke cl_sk_…wxyz" }));
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await waitFor(() => expect(listApiKeys).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "Revoke cl_sk_…abcd" }));
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await findNotice(/^Revoked cl_sk_…abcd\./);

    answerRead([KEY, KEY2]);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Revoke cl_sk_…abcd" })).toBeNull(),
    );
    const table = screen.getByRole("table", { name: "API keys of Acme" });
    expect(within(table).getByText(/^Revoked /)).toBeInTheDocument();
  });
});

describe("API key refusals", () => {
  it.each([
    ["forbidden", /only admins can create API keys/],
    ["not_found", /no longer in your workspaces/],
    // ADR 0076: no key for an organization in no paid period.
    ["subscription_required", /only while this workspace's organization has a paid subscription/],
  ] as const)("explains a create answered %s", async (code, message) => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: stubProject([], {
        createApiKey: () => Promise.reject(new WorkspacesError(code)),
      }),
    });
    await createKey(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it("asks to try again when the keys answer unauthorized but the session is still valid", async () => {
    renderAt(PAGE, {
      workspaces: stubProject([], {
        listApiKeys: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/refused\. Try again/);
  });

  it("closes the new key's secret when that key is revoked", async () => {
    const user = userEvent.setup();
    const created = { key: KEY, secret: "cl_sk_0123456789abcdefghijabcd" };
    renderAt(PAGE, {
      workspaces: stubProject([], {
        createApiKey: () => Promise.resolve(created),
        revokeApiKey: () => Promise.resolve({ ...KEY, revokedAt: Date.UTC(2026, 10, 20) }),
      }),
    });
    await createKey(user);
    await user.click(await screen.findByRole("button", { name: "Revoke cl_sk_…abcd" }));
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await findNotice(/^Revoked cl_sk_…abcd\./);
    expect(screen.queryByRole("region", { name: "Copy your new key" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create API key" })).toBeEnabled();
  });

  it("says the user may no longer be an admin when the keys answer forbidden", async () => {
    renderAt(PAGE, {
      workspaces: stubProject([], {
        listApiKeys: () => Promise.reject(new WorkspacesError("forbidden")),
      }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/no longer be an admin/);
  });

  it("sends the same idempotency key when a failed create is retried, and a fresh one after", async () => {
    const user = userEvent.setup();
    const created = { key: KEY, secret: "cl_sk_0123456789abcdefghijabcd" };
    const createApiKey = vi
      .fn<WorkspacesClient["createApiKey"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValue(created);
    renderAt(PAGE, { workspaces: stubProject([], { createApiKey }) });
    await createKey(user, "Web server");
    expect(await screen.findByRole("alert")).toHaveTextContent(/does not create a second key/);
    // The form stays open with the name, and Create key retries.
    await user.click(screen.getByRole("button", { name: "Create key" }));
    await screen.findByRole("region", { name: "Copy your new key" });
    await user.click(screen.getByRole("button", { name: "Done" }));
    await createKey(user);

    const keys = createApiKey.mock.calls.map(([, request]) => request.idempotencyKey);
    expect(createApiKey.mock.calls.map(([, request]) => request.name)).toEqual([
      "Web server",
      "Web server",
      null,
    ]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("says under the name when the API refuses it, and creates with the corrected name", async () => {
    // A pasted name with a tab, a line break or an invisible character is refused.
    const user = userEvent.setup();
    const created = { key: KEY, secret: "cl_sk_0123456789abcdefghijabcd" };
    const createApiKey = vi
      .fn<WorkspacesClient["createApiKey"]>()
      .mockRejectedValueOnce(new WorkspacesError("validation_error"))
      .mockResolvedValue(created);
    renderAt(PAGE, { workspaces: stubProject([], { createApiKey }) });
    await createKey(user, "Web​server");

    const name = await screen.findByLabelText("Name (optional)");
    await waitFor(() => expect(name).toHaveAttribute("aria-invalid", "true"));
    expect(name).toHaveFocus();
    // Heard also when Enter submitted it, as the focus does not move then.
    expect(screen.getByRole("alert")).toHaveTextContent(/^No key was created/);
    expect(name).toHaveAccessibleDescription(
      /^No key was created: a name has up to 100 characters, with no tabs, line breaks, invisible characters, or key or secret \(cl_…\)\./,
    );
    // It is not the alert of a create that may have happened.
    expect(screen.queryByText(/may not have been created/)).toBeNull();

    await user.clear(name);
    await user.type(name, "Web server{Enter}");
    await screen.findByRole("region", { name: "Copy your new key" });
    const [first, second] = createApiKey.mock.calls.map(([, request]) => request);
    expect(second!.name).toBe("Web server");
    // A refused name stores nothing, so the corrected name may keep the key: if an earlier
    // try with it went unanswered, the API answers conflict rather than create a second key.
    expect(second!.idempotencyKey).toBe(first!.idempotencyKey);
  });

  it("names the earlier key, not a second one, when a refused name follows a lost answer", async () => {
    const user = userEvent.setup();
    const named = { ...KEY, name: "Web server" };
    const listApiKeys = vi
      .fn<WorkspacesClient["listApiKeys"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([named]);
    const createApiKey = vi
      .fn<WorkspacesClient["createApiKey"]>()
      .mockRejectedValueOnce(new Error("network"))
      .mockRejectedValueOnce(new WorkspacesError("validation_error"))
      .mockRejectedValue(
        new WorkspacesError(
          "conflict",
          `this idempotency key already created the API key ${KEY.id}, whose plaintext was shown only then`,
        ),
      );
    renderAt(PAGE, { workspaces: stubProject([], { listApiKeys, createApiKey }) });
    await createKey(user, "Web server");
    expect(await screen.findByRole("alert")).toHaveTextContent(/may not have been created/);
    const name = screen.getByLabelText("Name (optional)");
    await user.type(name, "\u200b");
    await user.click(screen.getByRole("button", { name: "Create key" }));
    await waitFor(() => expect(name).toHaveAttribute("aria-invalid", "true"));
    await user.clear(name);
    await user.type(name, "Web server{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /earlier try already created Web server \(cl_sk_…abcd\),.*revoke it/,
    );
    expect(within(screen.getByRole("alert")).getByText("Web server")).toHaveClass("author-text");
    const keys = createApiKey.mock.calls.map(([, request]) => request.idempotencyKey);
    expect(new Set(keys).size).toBe(1);
  });

  it("names the key an earlier try created when a retry answers conflict", async () => {
    const user = userEvent.setup();
    const listApiKeys = vi
      .fn<WorkspacesClient["listApiKeys"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([KEY]);
    const createApiKey = vi.fn<WorkspacesClient["createApiKey"]>(() =>
      Promise.reject(
        new WorkspacesError(
          "conflict",
          `this idempotency key already created the API key ${KEY.id}, whose plaintext was shown only then`,
        ),
      ),
    );
    renderAt(PAGE, { workspaces: stubProject([], { listApiKeys, createApiKey }) });
    await createKey(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /earlier try already created cl_sk_…abcd.*revoke it/,
    );
    expect(await screen.findByText("cl_sk_…abcd")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create key" }));
    const keys = createApiKey.mock.calls.map(([, request]) => request.idempotencyKey);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("says a key was created when the conflict names no listed key", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: stubProject([], {
        createApiKey: () => Promise.reject(new WorkspacesError("conflict", "already created")),
      }),
    });
    await createKey(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(/earlier try already created a key/);
  });

  it("shows the keys when another admin created the project first", async () => {
    const user = userEvent.setup();
    const listProjects = vi
      .fn<WorkspacesClient["listProjects"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([PROJECT]);
    renderAt(PAGE, {
      workspaces: stubProject([KEY], {
        listProjects,
        createProject: () => Promise.reject(new WorkspacesError("conflict")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: "Create project" }));
    expect(await screen.findByText("cl_sk_…abcd")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/already has a project/);
  });

  it("shows a user who stopped being an admin why, and the member view", async () => {
    const user = userEvent.setup();
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockResolvedValue([{ ...TEST_WORKSPACE, role: "member" }]);
    renderAt(PAGE, {
      workspaces: stubProject([KEY], {
        listWorkspaces,
        revokeApiKey: () => Promise.reject(new WorkspacesError("forbidden")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: "Revoke cl_sk_…abcd" }));
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByText(/Only admins of Acme/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says the user may have left when the keys answer not_found, and reads the workspaces again", async () => {
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValue([TEST_WORKSPACE]);
    renderAt(PAGE, {
      workspaces: stubProject([], {
        listWorkspaces,
        listApiKeys: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/no longer be in this workspace/);
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
  });

  it("explains a key that is no longer in the project, and reads the keys again", async () => {
    const user = userEvent.setup();
    const listApiKeys = vi
      .fn<WorkspacesClient["listApiKeys"]>()
      .mockResolvedValueOnce([KEY])
      .mockResolvedValue([]);
    renderAt(PAGE, {
      workspaces: stubProject([], {
        listApiKeys,
        revokeApiKey: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: "Revoke cl_sk_…abcd" }));
    await user.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/no longer in this project/);
    expect(await screen.findByText("No API keys yet")).toBeInTheDocument();
  });

  it("signs the user out when the session has ended", async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockResolvedValue(null);
    renderAt(PAGE, {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubProject([], {
        createApiKey: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    await createKey(user);
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
  });
});
