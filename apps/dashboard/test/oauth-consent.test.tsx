// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redirectHostOf, requestedScopes } from "../src/pages/OAuthConsent";
import {
  deferred,
  leaveThenAnswer,
  precedes,
  renderAt,
  stubWorkspaces,
  TEST_SESSION,
  TEST_WORKSPACE,
} from "./render";
import { SERVER_BUSY_TEXT, SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";

// The minimal consent page of ADR 0051 (S1).

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

/** Claude Code's request: every scope, as it asks for them. */
const REQUEST =
  "response_type=code&client_id=https%3A%2F%2Fclient.example%2Fc.json&redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fcallback&state=st&code_challenge=ch&scope=read+write+send+admin+offline_access&resource=https%3A%2F%2Fapp.test%2Fmcp";
/** As the authorization server signs it: for 60 seconds from `issued`. */
const signed = (issued = Date.now()) =>
  `${REQUEST}&exp=${Math.floor(issued / 1000) + 60}&ba_iat=${issued}&ba_param=exp&sig=abc`;
const QUERY = signed();

function workspacesAs(role: "admin" | "member") {
  return stubWorkspaces({
    listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
    listProjects: () => Promise.resolve([{ id: "prj_1", createdAt: 0 }]),
  });
}

/** An admin of one workspace and a member of another, each with one project. */
function workspacesAsBoth() {
  return stubWorkspaces({
    listWorkspaces: () =>
      Promise.resolve([
        { ...TEST_WORKSPACE, id: "ws_admin", name: "Ours", role: "admin" as const },
        { ...TEST_WORKSPACE, id: "ws_member", name: "Theirs", role: "member" as const },
      ]),
    listProjects: (workspaceId: string) =>
      Promise.resolve([
        { id: workspaceId === "ws_admin" ? "prj_admin" : "prj_member", createdAt: 0 },
      ]),
  });
}

function stubConsent(url = "http://127.0.0.1:3000/callback?code=cl_oac_x") {
  const posted: unknown[] = [];
  let refusal: Record<string, string> | null = null;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    posted.push(JSON.parse(String(init?.body)));
    return refusal === null ? Response.json({ url }) : Response.json(refusal, { status: 400 });
  });
  const assign = vi.fn();
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign, replace });
  const refuseWith = (error: string | null, restart?: string) => {
    refusal = error === null ? null : { error, ...(restart === undefined ? {} : { restart }) };
  };
  return { posted, assign, replace, refuseWith };
}

const RESTART = `https://app.test/api/auth/oauth2/authorize?${REQUEST}`;

/** A permission's check box, by its name and description. */
const permission = (name: RegExp) => screen.getByRole("checkbox", { name });

describe("the consent page", () => {
  it("names the account and the redirect host", async () => {
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    expect(await screen.findByText(new RegExp(TEST_SESSION.user.email))).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Connect an app" })).toBeInTheDocument();
    expect(
      screen.getByText(
        /Continue only if you just started connecting from an app on this computer yourself/,
      ),
    ).toBeInTheDocument();
  });

  it("offers a member no admin scope, and sends read and write", async () => {
    const { posted, assign } = stubConsent();
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("member") });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.queryByText(/Go live and manage sending/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([
      { oauth_query: QUERY, accept: true, project_id: "prj_1", scopes: ["read", "write"] },
    ]);
  });

  it("offers no admin scope before a project is chosen, whatever the role", async () => {
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await screen.findByLabelText("Project");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.queryByText(/Go live and manage sending/)).toBeNull();
  });

  it("offers only the scopes the client asked for, each still within the role", async () => {
    const narrow = QUERY.replace(
      "scope=read+write+send+admin+offline_access",
      "scope=read+offline_access",
    );
    expect(requestedScopes(narrow)).toEqual(["read"]);
    renderAt(`/oauth/consent?${narrow}`, { workspaces: workspacesAs("admin") });
    await userEvent.setup().selectOptions(await screen.findByLabelText("Project"), "prj_1");
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(permission(/^Read\b/)).toBeInTheDocument();
  });

  it("allows denial but cannot approve a request for the unused send permission alone", async () => {
    const query = QUERY.replace("read+write+send+admin+offline_access", "send+offline_access");
    renderAt(`/oauth/consent?${query}`, { workspaces: workspacesAs("admin") });
    await userEvent.setup().selectOptions(await screen.findByLabelText("Project"), "prj_1");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.getByText("No supported permissions are available for this request."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
  });

  it("sends a user with no workspace to create one", async () => {
    renderAt(`/oauth/consent?${QUERY}`, {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([]),
        listProjects: () => Promise.resolve([]),
      }),
    });
    expect(await screen.findByText("You have no workspace yet")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Connect an app" })).toBeInTheDocument();
    expect(screen.getByText(/paid subscription, which the app needs/)).toBeInTheDocument();
    // In a new tab, so the request survives the organization's payment (ADR 0076).
    const create = screen.getByRole("link", { name: "Create a workspace" });
    expect(create).toHaveAttribute("href", "/");
    expect(create).toHaveAttribute("target", "_blank");
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  });

  it("reads the workspaces again on Check again, and offers the one created meanwhile", async () => {
    let created = false;
    renderAt(`/oauth/consent?${QUERY}`, {
      workspaces: stubWorkspaces({
        listWorkspaces: () =>
          Promise.resolve(created ? [{ ...TEST_WORKSPACE, role: "admin" as const }] : []),
        listProjects: () => Promise.resolve([{ id: "prj_1", createdAt: 0 }]),
      }),
    });
    const user = userEvent.setup();
    await screen.findByText("You have no workspace yet");
    created = true;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByLabelText("Project")).toBeInTheDocument();
  });

  it("says the server is busy when the projects cannot be read for it, and Try again reads again", async () => {
    let busy = true;
    renderAt(`/oauth/consent?${QUERY}`, {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "admin" as const }]),
        listProjects: () =>
          busy ? Promise.reject(serverBusy()) : Promise.resolve([{ id: "prj_1", createdAt: 0 }]),
      }),
    });
    const user = userEvent.setup();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load your projects");
    expect(alert).toHaveTextContent(SERVER_BUSY_TEXT);
    busy = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Project")).toBeInTheDocument();
  });

  it("sends a user whose workspaces have no project to create it", async () => {
    renderAt(`/oauth/consent?${QUERY}`, {
      workspaces: stubWorkspaces({ listProjects: () => Promise.resolve([]) }),
    });
    expect(await screen.findByText("You have no projects to connect")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Connect an app" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create a project" })).toHaveAttribute(
      "href",
      "/settings/api-keys",
    );
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  });

  it("posts the signed query, the project, and the scopes, then follows the answer", async () => {
    const { posted, assign } = stubConsent();
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("http://127.0.0.1:3000/callback?code=cl_oac_x"),
    );
    expect(posted).toEqual([
      {
        oauth_query: QUERY,
        accept: true,
        project_id: "prj_1",
        scopes: ["read", "write", "admin"],
      },
    ]);
  });

  // ADR 0051, amendment of 2026-11-29: `admin` is preselected where the role allows it, and the
  // person can turn it off.

  it("turns Go live and manage sending on for an admin, and omits the unused send scope", async () => {
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
    expect(permission(/^Read/)).toBeChecked();
    expect(permission(/^Write/)).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /^Send mail directly/ })).toBeNull();
    expect(permission(/^Go live and manage sending/)).toBeChecked();
  });

  it("does not send Go live and manage sending once the person turns it off", async () => {
    const { posted, assign } = stubConsent();
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
    await user.click(permission(/^Go live and manage sending/));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([
      { oauth_query: QUERY, accept: true, project_id: "prj_1", scopes: ["read", "write"] },
    ]);
  });

  it("ticks Go live and manage sending on moving from a member's project to an admin's, and sends it", async () => {
    const { posted, assign } = stubConsent();
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAsBoth() });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_member");
    expect(screen.queryByText(/Go live and manage sending/)).toBeNull();
    await user.selectOptions(screen.getByLabelText("Project"), "prj_admin");
    expect(permission(/^Go live and manage sending/)).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([
      {
        oauth_query: QUERY,
        accept: true,
        project_id: "prj_admin",
        scopes: ["read", "write", "admin"],
      },
    ]);
  });

  it("never sends Go live and manage sending for a member's project chosen after an admin's", async () => {
    const { posted, assign } = stubConsent();
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAsBoth() });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_admin");
    expect(permission(/^Go live and manage sending/)).toBeChecked();
    await user.selectOptions(screen.getByLabelText("Project"), "prj_member");
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([
      { oauth_query: QUERY, accept: true, project_id: "prj_member", scopes: ["read", "write"] },
    ]);
  });

  it("keeps Go live and manage sending off once turned off, across a change of project", async () => {
    const { posted, assign } = stubConsent();
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAsBoth() });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_admin");
    await user.click(permission(/^Go live and manage sending/));
    await user.selectOptions(screen.getByLabelText("Project"), "prj_member");
    await user.selectOptions(screen.getByLabelText("Project"), "prj_admin");
    expect(permission(/^Go live and manage sending/)).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([
      { oauth_query: QUERY, accept: true, project_id: "prj_admin", scopes: ["read", "write"] },
    ]);
  });

  it.each([
    ["the URL to go to", true, { url: "http://127.0.0.1:3000/callback?code=cl_oac_x" }],
    ["a restart", false, { error: "request_expired", restart: RESTART }],
  ])("does not follow %s when it answers after the page was left", async (_, ok, body) => {
    const { assign, replace } = stubConsent();
    const answer = deferred<Response>();
    vi.mocked(fetch).mockReturnValueOnce(answer.promise);
    const user = userEvent.setup();
    const view = renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    const project = await screen.findByLabelText("Project");
    await user.selectOptions(project, "prj_1");
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(fetch).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      project,
      () => view.navigate("/events"),
      () => answer.resolve({ ok, json: () => Promise.resolve(body) } as Response),
    );
    expect(assign).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("posts a denial", async () => {
    const { posted } = stubConsent("http://127.0.0.1:3000/callback?error=access_denied");
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Deny" }));
    await waitFor(() => expect(posted).toEqual([{ oauth_query: QUERY, accept: false }]));
  });

  it("follows the server's restart once when it says the request ended, keeping the choice", async () => {
    const { replace, posted, refuseWith } = stubConsent();
    const user = userEvent.setup();
    refuseWith("request_expired", RESTART);
    const first = renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
    await user.click(permission(/^Write/));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(RESTART));
    first.unmount();

    // Newly signed, the choice is back; the request ending again is shown, never another restart.
    const fresh = signed();
    renderAt(`/oauth/consent?${fresh}`, { workspaces: workspacesAs("admin") });
    expect(await screen.findByLabelText("Project")).toHaveValue("prj_1");
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This request has ended. Start connecting again from the app.",
    );
    expect(replace).toHaveBeenCalledTimes(1);
    expect(posted.at(-1)).toEqual({
      oauth_query: fresh,
      accept: true,
      project_id: "prj_1",
      scopes: ["read", "admin"],
    });
  });

  it("sends a denial made on an ended request once it is signed again", async () => {
    const { replace, posted, refuseWith } = stubConsent();
    refuseWith("request_expired", RESTART);
    const first = renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Deny" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(RESTART));
    first.unmount();
    refuseWith(null);
    const fresh = signed();
    renderAt(`/oauth/consent?${fresh}`, { workspaces: workspacesAs("admin") });
    await waitFor(() => expect(posted.at(-1)).toEqual({ oauth_query: fresh, accept: false }));
    expect(posted.filter((p) => (p as { accept: boolean }).accept === false)).toHaveLength(2);
  });

  it("says nothing was changed when the server is busy, and keeps Allow", async () => {
    stubConsent();
    // The auth mount answers a busy store with REST's envelope (ADR 0079).
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json(
        { error: { code: "temporarily_unavailable", message: "the service is busy" } },
        { status: 503, headers: { "retry-after": "1" } },
      ),
    );
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT);
    expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
  });

  it("shows any other refusal in plain words, and does not sign the request again", async () => {
    const { replace, refuseWith } = stubConsent();
    const user = userEvent.setup();
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
    for (const [code, text] of [
      ["scope_not_allowed", "Your role in that workspace does not allow one of these permissions."],
      ["invalid_request", "The connection could not be made. Start connecting again from the app."],
      ["rate_limited", "Too many connections in a short time. Wait a while, then try again."],
    ] as const) {
      refuseWith(code, RESTART);
      await user.click(screen.getByRole("button", { name: "Allow" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      expect(screen.getByRole("alert").textContent).not.toContain(code);
    }
    expect(replace).not.toHaveBeenCalled();
  });

  // ADR 0076: a project whose organization is in no paid period.
  describe("a refusal for want of a paid subscription", () => {
    function refusedFor(organizationId?: string) {
      const posted: unknown[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
        posted.push(JSON.parse(String(init?.body)));
        return Response.json(
          {
            error: "subscription_required",
            ...(organizationId === undefined ? {} : { organization_id: organizationId }),
          },
          { status: 402 },
        );
      });
      const assign = vi.fn();
      const replace = vi.fn();
      vi.stubGlobal("location", { ...window.location, assign, replace });
      return { posted, assign, replace };
    }

    it("gives an admin of the organization its billing page in a new tab, keeping this request", async () => {
      const { assign, replace } = refusedFor("org_1");
      const user = userEvent.setup();
      renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
      await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
      await user.click(screen.getByRole("button", { name: "Allow" }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        "A paid subscription for the selected organization is required. Subscribe in a new tab, then come back to this tab and choose Allow again. A payment can take a minute to show here.",
      );
      const link = within(alert).getByRole("link", { name: "Subscribe in a new tab" });
      expect(link).toHaveAttribute("href", "/billing?organization=org_1");
      expect(link).toHaveAttribute("target", "_blank");
      await user.click(link);
      // The new tab shows the project's workspace, so its paywall is that organization's.
      expect(localStorage.getItem("customer-lite.workspace")).toBe(TEST_WORKSPACE.id);
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
    });

    it("tells anyone else to ask an admin, with no billing link", async () => {
      refusedFor();
      const user = userEvent.setup();
      renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("member") });
      await user.selectOptions(await screen.findByLabelText("Project"), "prj_1");
      await user.click(screen.getByRole("button", { name: "Allow" }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        "A paid subscription for the selected organization is required. Ask an admin of the organization to subscribe, then choose Allow again.",
      );
      expect(within(alert).queryByRole("link")).toBeNull();
    });
  });

  it("does not leave the page on its own, whatever the browser's clock says", async () => {
    const { replace } = stubConsent();
    renderAt(`/oauth/consent?${signed(Date.now() - 3_600_000)}`, {
      workspaces: workspacesAs("admin"),
    });
    await userEvent.setup().selectOptions(await screen.findByLabelText("Project"), "prj_1");
    expect(replace).not.toHaveBeenCalled();
  });

  it("says everything admin allows", async () => {
    renderAt(`/oauth/consent?${QUERY}`, { workspaces: workspacesAs("admin") });
    await userEvent.setup().selectOptions(await screen.findByLabelText("Project"), "prj_1");
    expect(
      permission(
        /^Go live and manage sending\b.*\bsends mail.*webhook endpoints, which receive your customers' data$/,
      ),
    ).toBeInTheDocument();
  });

  it("names a host on the web, and refuses a page with no redirect", () => {
    expect(redirectHostOf("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(redirectHostOf("http://localhost:5555/callback")).toBe("an app on this computer");
    expect(redirectHostOf(null)).toBeNull();
  });
});

// DESIGN.md, "Sign-in and OAuth consent": the form on the content surface, a quiet side part.
describe("the consent page's layout", () => {
  async function consentWith(query = QUERY) {
    renderAt(`/oauth/consent?${query}`, { workspaces: workspacesAs("admin") });
    await userEvent.setup().selectOptions(await screen.findByLabelText("Project"), "prj_1");
    const form = screen.getByRole("main", { name: "Connect an app" });
    const side = screen.getByRole("complementary", { name: "An app asked to connect" });
    return { form, side };
  }

  it("is the form, then the side part, under one page heading", async () => {
    const { form, side } = await consentWith();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(within(form).getByRole("heading", { level: 1 })).toHaveTextContent("Connect an app");
    expect(precedes(form, side)).toBe(true);
    expect(within(side).queryByRole("checkbox")).toBeNull();
    expect(within(side).queryByRole("button")).toBeNull();
  });

  it("keeps the account and the warning in the form, above the project, the permissions and Allow", async () => {
    const { form } = await consentWith();
    const account = within(form).getByText(TEST_SESSION.user.email);
    expect(account.parentElement).toHaveTextContent(`Signed in as ${TEST_SESSION.user.email}.`);
    const warning = within(form).getByText(/Continue only if you just started connecting from/);
    for (const guard of [account, warning]) {
      expect(precedes(guard, screen.getByLabelText("Project"))).toBe(true);
      for (const box of screen.getAllByRole("checkbox")) expect(precedes(guard, box)).toBe(true);
      expect(precedes(guard, screen.getByRole("button", { name: "Allow" }))).toBe(true);
    }
  });

  it("gives each permission its own row, a check box with a name and a description", async () => {
    const { form } = await consentWith();
    const group = within(form).getByRole("group", { name: "What the app may do" });
    const rows = within(group)
      .getAllByRole("checkbox")
      .map((box) => box.closest("label")!);
    expect(new Set(rows).size).toBe(3);
    expect(rows.map((row) => row.textContent)).toEqual([
      "Read Customers, events, workflows, messages, metrics, and approvals",
      "Write Edit customers and workflow drafts, and record events, which start the workflows they trigger",
      "Go live and manage sending Make workflows live and resume them, which sends mail; resume the project's sending; add, verify, and remove the workspace's sending domains; change open and click tracking; and manage webhook endpoints, which receive your customers' data",
    ]);
  });

  it("names the host the browser returns to in the form and in the side part, set apart from the page's words", async () => {
    const web = QUERY.replace(
      "redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fcallback",
      "redirect_uri=https%3A%2F%2Fclaude.ai%3A8443%2Fapi%2Fmcp%2Fauth_callback",
    );
    const { form, side } = await consentWith(web);
    expect(form).toHaveTextContent(
      "Continue only if you just started connecting from claude.ai yourself.",
    );
    expect(side).toHaveTextContent("your browser returns to claude.ai.");
    for (const part of [form, side]) {
      const host = within(part).getByText("claude.ai");
      expect(host.tagName).toBe("BDI");
      expect(host).toHaveClass("mono");
    }
    expect(document.body).not.toHaveTextContent("8443");
  });

  it("says an app on this computer in the page's own words", async () => {
    const { side } = await consentWith();
    expect(side).toHaveTextContent("your browser returns to an app on this computer.");
    expect(side.querySelector("bdi")).toBeNull();
  });

  it("names a loopback address in words no hostname can equal", async () => {
    const { side } = await consentWith();
    const words = redirectHostOf("http://127.0.0.1:3000/callback")!;
    expect(side).toHaveTextContent(`your browser returns to ${words}.`);
    // A hostname has no spaces, so no request can make the page say these words of a host.
    expect(words).toMatch(/\s/);
    expect(redirectHostOf(`https://${words}/callback`)).toBeNull();
    expect(redirectHostOf(`https://${encodeURIComponent(words)}/callback`)).toBeNull();
  });

  it("has no side part when the link names nowhere to return to", async () => {
    renderAt("/oauth/consent?scope=read", { workspaces: workspacesAs("admin") });
    expect(await screen.findByRole("alert")).toHaveTextContent("This link cannot connect an app");
    expect(screen.getByRole("main", { name: "Connect an app" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).toBeNull();
  });
});
