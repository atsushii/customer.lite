// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Change, ChangesPage, ProjectClient } from "../src/project/project-client";
import { formatDateTime } from "../src/ui/format";
import type { ApiKey, Member, WorkspacesClient } from "../src/workspaces/workspaces-client";
import {
  deferred,
  precedes,
  renderAt,
  stubWorkspaces,
  TEST_SESSION,
  TEST_WORKSPACE,
} from "./render";
import { shownText } from "./text";
import { PROJECT, T0, TRIAL, WELCOME } from "./workflow-fixtures";

// Recent changes on the Overview (ADR 0057, DESIGN.md "Overview"): the project's newest changes
// from `changes.list`, each saying who made it, what it changed, linking to it, and when.

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const ME = TEST_SESSION.user.id;
const ANA: Member = { userId: "user-2", email: "ana@example.test", role: "member", createdAt: 0 };
/** A user who made changes and is no longer a member. */
const GONE = "user-9";
const KEY: ApiKey = {
  id: "key_1",
  prefix: "cl_sk_",
  last4: "abcd",
  createdAt: 0,
  createdBy: ME,
  revokedAt: null,
  name: null,
  lastUsedAt: null,
};

let made = 0;
/** A change of `detail` by `by`, a minute after the one before. */
function change(detail: Record<string, unknown>, by: Change["by"] = { kind: "user", id: ME }) {
  made += 1;
  return { id: `chg_${made}`, createdAt: T0 + made * 60_000, by, ...detail } as Change;
}
const saved = (by?: Change["by"]) =>
  change({ kind: "version_saved", workflowId: WELCOME.id, version: 3 }, by);

/** The Overview of TEST_WORKSPACE, whose project has `changes`, as `role`. */
function renderChanges(
  changes: Change[],
  {
    role = "admin",
    workspaceChanges = role === "admin" ? "included" : "admin_only",
    nextCursor = null,
    workspaces = {},
  }: {
    role?: "admin" | "member";
    workspaceChanges?: ChangesPage["workspaceChanges"];
    nextCursor?: string | null;
    workspaces?: Partial<WorkspacesClient>;
  } = {},
) {
  const listChanges = vi.fn((_limit: number) =>
    Promise.resolve<ChangesPage>({ changes, nextCursor, workspaceChanges }),
  );
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME, TRIAL] },
    changes: { [PROJECT.id]: listChanges },
  });
  const listApiKeys = vi.fn(() => Promise.resolve([KEY]));
  const listMembers = vi.fn(() =>
    Promise.resolve<Member[]>([
      { userId: ME, email: TEST_SESSION.user.email, role, createdAt: 0 },
      ANA,
    ]),
  );
  renderAt("/", {
    project,
    workspaces: stubWorkspaces({
      listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
      listProjects: () => Promise.resolve([PROJECT]),
      listApiKeys,
      listMembers,
      ...workspaces,
    }),
  });
  return { listChanges, listApiKeys, listMembers };
}

/** The listed changes, once read. */
async function items(): Promise<HTMLElement[]> {
  return within(await screen.findByRole("list", { name: "Recent changes" })).getAllByRole(
    "listitem",
  );
}

/** What each listed change says, without its time. */
async function sentences(): Promise<string[]> {
  return (await items()).map((item) => shownText(item.querySelector(".change-what")!).trim());
}

describe("Recent changes on the Overview", () => {
  it("comes after Your assistant, and reads the newest changes", async () => {
    const { listChanges } = renderChanges([saved()]);
    const heading = await screen.findByRole("heading", { name: "Recent changes" });
    expect(precedes(screen.getByRole("heading", { name: "Your assistant" }), heading)).toBe(true);
    expect(precedes(heading, screen.getByRole("heading", { name: "Sending" }))).toBe(true);
    await items();
    expect(listChanges).toHaveBeenCalledTimes(1);
    expect(listChanges).toHaveBeenCalledWith(10);
  });

  /** Each kind, what it reads as, and its link's words and target. */
  const KINDS: [Record<string, unknown>, string, string, string][] = [
    [
      { kind: "version_saved", workflowId: WELCOME.id, version: 3 },
      "You saved v3 of Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      { kind: "approval_requested", workflowId: WELCOME.id, version: 3, sendApprovalId: "sa_1" },
      "You requested approval for v3 of Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      {
        kind: "activated",
        workflowId: TRIAL.id,
        liveVersionBefore: null,
        liveVersionAfter: 1,
        activationEpoch: 1,
        sendApprovalId: null,
      },
      "You activated v1 of Trial ending",
      "Trial ending",
      "/workflows/wf_trial",
    ],
    [
      {
        kind: "published",
        workflowId: WELCOME.id,
        liveVersionBefore: 2,
        liveVersionAfter: 3,
        activationEpoch: 1,
        sendApprovalId: null,
      },
      "You made v3 of Welcome series live in place of v2",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      {
        kind: "activated",
        workflowId: WELCOME.id,
        liveVersionBefore: 2,
        liveVersionAfter: 3,
        activationEpoch: 2,
        sendApprovalId: null,
      },
      "You activated v3 of Welcome series in place of v2",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      {
        kind: "published",
        workflowId: TRIAL.id,
        liveVersionBefore: null,
        liveVersionAfter: 1,
        activationEpoch: 1,
        sendApprovalId: "sa_2",
      },
      "You made v1 of Trial ending live",
      "Trial ending",
      "/workflows/wf_trial",
    ],
    [
      { kind: "approval_declined", workflowId: WELCOME.id, version: 3, sendApprovalId: "sa_1" },
      "You declined v3 of Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      { kind: "paused", workflowId: WELCOME.id, activationEpoch: 1 },
      "You paused sending of Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      { kind: "resumed", workflowId: WELCOME.id, activationEpoch: 1 },
      "You resumed sending of Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      { kind: "tracking_changed", workflowId: null, tracking: { opens: false, clicks: true } },
      "You set tracking to opens off, clicks on",
      "tracking",
      "/settings/tracking",
    ],
    [
      {
        kind: "tracking_changed",
        workflowId: WELCOME.id,
        tracking: { opens: true, clicks: false },
      },
      // A workflow's true follows the project, which may be off, so it never reads as on.
      "You set opens to follow the project and clicks off for Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      {
        kind: "tracking_changed",
        workflowId: WELCOME.id,
        tracking: { opens: false, clicks: true },
      },
      "You set opens off and clicks to follow the project for Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      { kind: "tracking_changed", workflowId: WELCOME.id, tracking: { opens: true, clicks: true } },
      "You set opens and clicks to follow the project for Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      {
        kind: "tracking_changed",
        workflowId: WELCOME.id,
        tracking: { opens: false, clicks: false },
      },
      "You set opens and clicks off for Welcome series",
      "Welcome series",
      "/workflows/wf_welcome",
    ],
    [
      { kind: "api_key_created", apiKeyId: "key_1", prefix: "cl_sk_", last4: "abcd" },
      "You created API key cl_sk_…abcd",
      "cl_sk_…abcd",
      "/settings/api-keys",
    ],
    [
      { kind: "api_key_revoked", apiKeyId: "key_2", prefix: "cl_sk_", last4: "wxyz" },
      "You revoked API key cl_sk_…wxyz",
      "cl_sk_…wxyz",
      "/settings/api-keys",
    ],
    [
      { kind: "member_added", userId: ANA.userId, role: "admin" },
      "You added ana@example.test as an admin",
      "ana@example.test",
      "/settings/members",
    ],
    [
      { kind: "member_role_changed", userId: ANA.userId, role: "member" },
      "You made ana@example.test a member",
      "ana@example.test",
      "/settings/members",
    ],
    [
      { kind: "member_role_changed", userId: ME, role: "member" },
      "You made yourself a member",
      "yourself",
      "/settings/members",
    ],
    [
      { kind: "member_removed", userId: GONE },
      "You removed a former member",
      "a former member",
      "/settings/members",
    ],
    [
      { kind: "send_approval_setting_changed", required: true },
      "You turned on send approval",
      "send approval",
      "/settings/sending",
    ],
    [
      { kind: "send_approval_setting_changed", required: false },
      "You turned off send approval",
      "send approval",
      "/settings/sending",
    ],
    // Invitations (ADR 0070) keep no address, so the sentence names none.
    [
      { kind: "invitation_issued", invitationId: "inv_1", role: "admin" },
      "You sent an invitation to join as an admin",
      "an invitation",
      "/settings/members",
    ],
    [
      { kind: "invitation_revoked", invitationId: "inv_1" },
      "You revoked an invitation",
      "an invitation",
      "/settings/members",
    ],
    [
      { kind: "invitation_accepted", invitationId: "inv_2", userId: ME, role: "member" },
      "You accepted an invitation and joined as a member",
      "an invitation",
      "/settings/members",
    ],
  ];

  // The Overview lists ten changes at most, so the kinds are read in groups of ten or fewer.
  it.each([
    ["the workflows'", KINDS.slice(0, 9)],
    ["the tracking's", KINDS.slice(9, 14)],
    ["the keys' and members'", KINDS.slice(14, 22)],
    ["the invitations'", KINDS.slice(22)],
  ])("says what each of %s kinds changed, and links to it", async (_, kinds) => {
    renderChanges(kinds.map(([detail]) => change(detail)));
    expect(await sentences()).toEqual(kinds.map(([, sentence]) => sentence));
    const links = (await items()).map((item) => {
      const link = within(item).getByRole("link");
      return [shownText(link), link.getAttribute("href")];
    });
    expect(links).toEqual(kinds.map(([, , words, href]) => [words, href]));
  });

  it("says when someone paused or resumed all of the project's sending, with no link: nothing on the dashboard resumes it", async () => {
    renderChanges([
      change({ kind: "paused", workflowId: null, activationEpoch: null }),
      change({ kind: "resumed", workflowId: null, activationEpoch: null }),
    ]);
    expect(await sentences()).toEqual(["You paused all sending", "You resumed all sending"]);
    for (const item of await items()) expect(within(item).queryByRole("link")).toBeNull();
  });

  it("says what a webhook endpoint's change did, by its ID and the settings it changed, with no link yet (ADR 0059)", async () => {
    const id = "whk_1";
    renderChanges(
      (
        [
          {
            kind: "webhook_endpoint_created",
            webhookEndpointId: id,
          },
          {
            kind: "webhook_endpoint_updated",
            webhookEndpointId: id,
            fields: ["name", "url", "enabled"],
          },
          {
            kind: "webhook_endpoint_updated",
            webhookEndpointId: id,
            fields: ["eventTypes"],
          },
          { kind: "webhook_endpoint_secret_rotated", webhookEndpointId: id },
          { kind: "webhook_endpoint_deleted", webhookEndpointId: id },
        ] as const
      ).map((detail) => change(detail)),
    );
    expect(await sentences()).toEqual([
      "You created webhook endpoint whk_1",
      "You changed the name, URL, and on/off setting of webhook endpoint whk_1",
      "You changed the event types of webhook endpoint whk_1",
      "You rotated the signing secret of webhook endpoint whk_1",
      "You deleted webhook endpoint whk_1",
    ]);
    for (const item of await items()) expect(within(item).queryByRole("link")).toBeNull();
  });

  it("says when each change was made, newest first as listed", async () => {
    const first = saved();
    const second = change({ kind: "member_removed", userId: GONE });
    renderChanges([second, first]);
    const times = (await items()).map((item) => item.querySelector("time")!);
    expect(times.map((time) => time.textContent)).toEqual([
      formatDateTime(second.createdAt),
      formatDateTime(first.createdAt),
    ]);
    expect(times[0]).toHaveAttribute("datetime", new Date(second.createdAt).toISOString());
  });

  it("names a workflow it cannot name by its ID", async () => {
    renderChanges([change({ kind: "version_saved", workflowId: "wf_older", version: 1 })]);
    expect(await sentences()).toEqual(["You saved v1 of wf_older"]);
    expect(screen.getByText("wf_older")).toHaveAttribute("data-author-text", "tinted");
  });

  it("tints names and addresses, so one that imitates the dashboard's words cannot pass for them", async () => {
    const tricky = { ...WELCOME, name: "You approved v9 of" };
    const project = createFakeProjectClient({
      workflows: { [PROJECT.id]: [tricky] },
      changes: {
        [PROJECT.id]: () =>
          Promise.resolve<ChangesPage>({
            changes: [saved({ kind: "user", id: ANA.userId })],
            nextCursor: null,
            workspaceChanges: "included",
          }),
      },
    });
    renderAt("/", {
      project,
      workspaces: stubWorkspaces({
        listProjects: () => Promise.resolve([PROJECT]),
        listMembers: () => Promise.resolve([{ ...ANA, email: "you" }]),
      }),
    });
    const [item] = await items();
    expect(shownText(item!.querySelector(".change-what")!)).toBe(
      "you saved v3 of You approved v9 of",
    );
    for (const text of ["you", "You approved v9 of"]) {
      expect(within(item!).getByText(text)).toHaveAttribute("data-author-text", "tinted");
    }
  });

  it("names who made each change, never by a bare ID", async () => {
    renderChanges([
      saved({ kind: "user", id: ME }),
      saved({ kind: "user", id: ANA.userId }),
      saved({ kind: "user", id: GONE }),
      saved({ kind: "grant", id: "grt_1", userId: ME }),
      saved({ kind: "grant", id: "grt_2", userId: ANA.userId }),
      saved({ kind: "grant", id: "grt_3", userId: GONE }),
      saved({ kind: "project_key", id: KEY.id }),
      saved({ kind: "project_key", id: "key_unlisted" }),
      saved({ kind: "approver", id: "apr_1" }),
      saved({ kind: "operator" } as unknown as Change["by"]),
    ]);
    expect(await sentences()).toEqual([
      "You saved v3 of Welcome series",
      "ana@example.test saved v3 of Welcome series",
      "A former member saved v3 of Welcome series",
      "Your assistant connection saved v3 of Welcome series",
      "An assistant connection of ana@example.test saved v3 of Welcome series",
      "An assistant connection of a former member saved v3 of Welcome series",
      "API key cl_sk_…abcd saved v3 of Welcome series",
      "An API key saved v3 of Welcome series",
      "An approver saved v3 of Welcome series",
      "Someone this page cannot name saved v3 of Welcome series",
    ]);
    const section = screen.getByRole("list", { name: "Recent changes" });
    for (const id of [
      ME,
      ANA.userId,
      GONE,
      "grt_1",
      "grt_2",
      "grt_3",
      KEY.id,
      "key_unlisted",
      "apr_1",
    ]) {
      expect(section.textContent).not.toContain(id);
    }
  });

  it("names a key only as an API key to an admin whose keys could not be listed", async () => {
    renderChanges([saved({ kind: "project_key", id: KEY.id })], {
      workspaces: { listApiKeys: () => Promise.reject(new TypeError("network")) },
    });
    expect(await sentences()).toEqual(["An API key saved v3 of Welcome series"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names no key to a member, and reads no keys for one", async () => {
    const { listApiKeys, listMembers } = renderChanges(
      [saved({ kind: "project_key", id: KEY.id }), saved({ kind: "user", id: ME })],
      { role: "member" },
    );
    expect(await sentences()).toEqual([
      "An API key saved v3 of Welcome series",
      "You saved v3 of Welcome series",
    ]);
    expect(listApiKeys).not.toHaveBeenCalled();
    expect(listMembers).toHaveBeenCalledTimes(1);
  });

  it("names keys from the Overview's one read of them, and reads the members with the changes even when only you are named", async () => {
    const { listApiKeys, listMembers } = renderChanges([
      saved({ kind: "project_key", id: KEY.id }),
      change(
        { kind: "member_role_changed", userId: ME, role: "member" },
        {
          kind: "grant",
          id: "grt_1",
          userId: ME,
        },
      ),
    ]);
    expect(await sentences()).toEqual([
      "API key cl_sk_…abcd saved v3 of Welcome series",
      "Your assistant connection made you a member",
    ]);
    expect(listApiKeys).toHaveBeenCalledTimes(1);
    expect(listMembers).toHaveBeenCalledTimes(1);
  });

  it("waits for the workflows' names, so a row is never named by its ID and then renamed", async () => {
    const workflows = deferred<Awaited<ReturnType<ProjectClient["listWorkflows"]>>>();
    const fake = createFakeProjectClient({
      workflows: { [PROJECT.id]: [WELCOME] },
      changes: {
        [PROJECT.id]: () =>
          Promise.resolve<ChangesPage>({
            changes: [saved()],
            nextCursor: null,
            workspaceChanges: "included",
          }),
      },
    });
    renderAt("/", {
      project: { ...fake, listWorkflows: () => workflows.promise },
      workspaces: stubWorkspaces({ listProjects: () => Promise.resolve([PROJECT]) }),
    });
    expect(await screen.findByText("Loading the recent changes…")).toBeInTheDocument();
    expect(screen.queryByText(WELCOME.id)).toBeNull();
    workflows.resolve(await fake.listWorkflows(PROJECT.id));
    expect(await sentences()).toEqual(["You saved v3 of Welcome series"]);
  });

  it("waits for the keys after the role changes, so a key is never called an API key and then named", async () => {
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([{ ...TEST_WORKSPACE, role: "member" }])
      .mockResolvedValue([TEST_WORKSPACE]);
    const page: ChangesPage = {
      changes: [saved({ kind: "project_key", id: KEY.id })],
      nextCursor: null,
      workspaceChanges: "included",
    };
    // A member's read is refused, the workspaces are read again, and the user is now an admin.
    const listChanges = vi
      .fn<(limit: number) => Promise<ChangesPage>>()
      .mockRejectedValueOnce(new ProjectError("forbidden"))
      .mockResolvedValue(page);
    const keys = deferred<ApiKey[]>();
    const listMembers = vi.fn(() => Promise.resolve<Member[]>([]));
    renderAt("/", {
      project: createFakeProjectClient({
        workflows: { [PROJECT.id]: [WELCOME] },
        changes: { [PROJECT.id]: listChanges },
      }),
      workspaces: stubWorkspaces({
        listWorkspaces,
        listProjects: () => Promise.resolve([PROJECT]),
        listApiKeys: () => keys.promise,
        listMembers,
      }),
    });
    await waitFor(() => expect(listChanges).toHaveBeenCalledTimes(2));
    // The section's own read is answered; the keys are not.
    await act(async () => {
      await Promise.all([
        listChanges.mock.results[1]!.value,
        ...listMembers.mock.results.map((result) => result.value),
      ]);
    });
    expect(screen.getByText("Loading the recent changes…")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Recent changes" })).toBeNull();
    keys.resolve([KEY]);
    expect(await sentences()).toEqual(["API key cl_sk_…abcd saved v3 of Welcome series"]);
  });

  it("reads a change of a kind it does not know as a change, with who made it and when", async () => {
    const unknown = change(
      { kind: "workflow_paused", workflowId: WELCOME.id },
      {
        kind: "grant",
        id: "grt_1",
        userId: ME,
      },
    );
    renderChanges([unknown]);
    expect(await sentences()).toEqual([
      "Your assistant connection made a change this page cannot show",
    ]);
    expect((await items())[0]!.querySelector("time")).toHaveTextContent(
      formatDateTime(unknown.createdAt),
    );
  });

  it("tells a member that an admin sees the key and member changes", async () => {
    renderChanges([saved()], { role: "member" });
    await items();
    expect(
      screen.getByText(
        "An admin also sees the project's API key changes and the workspace's member and invitation changes here.",
      ),
    ).toBeInTheDocument();
  });

  it("says nothing of key and member changes to an admin, who sees them", async () => {
    renderChanges([saved()]);
    await items();
    expect(screen.queryByText(/An admin also sees/)).toBeNull();
  });

  it("tells a member with no changes listed that an admin may still see some", async () => {
    renderChanges([], { role: "member" });
    expect(await screen.findByText(/^No changes yet\./)).toHaveTextContent(
      "No changes yet. Each version saved, approval requested or declined, version made live and change of tracking is listed here with who made it, whether a person, their assistant, an API key or an approver. Changes made before they were first recorded are not listed.",
    );
    expect(screen.getByText(/An admin also sees/)).toBeInTheDocument();
  });

  it("says when the record is empty, and what will appear", async () => {
    renderChanges([]);
    const empty = await screen.findByText(/^No changes yet\./);
    expect(empty).toHaveTextContent(
      "No changes yet. Each version saved, approval requested or declined, version made live and change of tracking is listed here with who made it, whether a person, their assistant, an API key or an approver, and so is each API key created or revoked and each member added, given another role or removed, and each invitation sent, revoked or accepted. Changes made before they were first recorded are not listed.",
    );
    expect(screen.queryByRole("list", { name: "Recent changes" })).toBeNull();
  });

  it("says that older changes are not shown when there are more", async () => {
    const { listChanges } = renderChanges([saved()], { nextCursor: "next" });
    await items();
    expect(screen.getByText("Only the newest changes are shown.")).toBeInTheDocument();
    expect(listChanges).toHaveBeenCalledTimes(1);
  });

  it("lists the 10 newest of more", async () => {
    renderChanges(Array.from({ length: 11 }, () => saved()));
    expect(await items()).toHaveLength(10);
    expect(screen.getByText("Only the newest changes are shown.")).toBeInTheDocument();
  });

  it("does not claim the record is empty when the newest page held none it could list", async () => {
    renderChanges([], { nextCursor: "next" });
    expect(await screen.findByText("The newest changes cannot be shown here.")).toBeInTheDocument();
    expect(screen.queryByText(/No changes yet/)).toBeNull();
  });

  it("names no one when the members cannot be read, and says so with Try again", async () => {
    renderChanges([saved({ kind: "user", id: ANA.userId })], {
      workspaces: { listMembers: () => Promise.reject(new Error("offline")) },
    });
    const refusal = await screen.findByText(/^Could not read the recent changes\./);
    expect(refusal).toHaveAttribute("role", "status");
    expect(screen.queryByText(/former member/)).toBeNull();
    expect(
      within(refusal.closest("section")!).getByRole("button", { name: "Try again" }),
    ).toBeVisible();
  });

  it("shows a refusal as the Sending section does, a status with Try again, and reads again", async () => {
    const user = userEvent.setup();
    const answers = [
      Promise.reject<ChangesPage>(new ProjectError("forbidden")),
      Promise.resolve<ChangesPage>({
        changes: [saved()],
        nextCursor: null,
        workspaceChanges: "included",
      }),
    ];
    answers[0]!.catch(() => undefined);
    const listChanges = vi.fn(() => answers.shift()!);
    renderAt("/", {
      project: createFakeProjectClient({
        workflows: { [PROJECT.id]: [WELCOME] },
        changes: { [PROJECT.id]: listChanges },
      }),
      workspaces: stubWorkspaces({ listProjects: () => Promise.resolve([PROJECT]) }),
    });
    const refusal = await screen.findByText(/^Could not read the recent changes\./);
    expect(refusal).toHaveTextContent(
      "Could not read the recent changes. Your role in this workspace may have changed. The dashboard is reading your workspaces again.",
    );
    expect(refusal).toHaveAttribute("role", "status");
    const section = refusal.closest("section")!;
    expect(within(section).queryByRole("alert")).toBeNull();
    await user.click(within(section).getByRole("button", { name: "Try again" }));
    expect(await sentences()).toEqual(["You saved v3 of Welcome series"]);
    expect(listChanges).toHaveBeenCalledTimes(2);
  });

  it("says it is loading while the changes are read", async () => {
    const pending = deferred<ChangesPage>();
    renderAt("/", {
      project: createFakeProjectClient({ changes: { [PROJECT.id]: () => pending.promise } }),
      workspaces: stubWorkspaces({ listProjects: () => Promise.resolve([PROJECT]) }),
    });
    expect(await screen.findByText("Loading the recent changes…")).toHaveAttribute(
      "role",
      "status",
    );
    pending.resolve({ changes: [], nextCursor: null, workspaceChanges: "included" });
    await waitFor(() => expect(screen.queryByText("Loading the recent changes…")).toBeNull());
  });

  it("says there is nothing to list in a workspace with no project", async () => {
    renderAt("/", { workspaces: stubWorkspaces() });
    expect(
      await screen.findByText("No project yet, so there are no changes to show."),
    ).toBeInTheDocument();
  });
});
