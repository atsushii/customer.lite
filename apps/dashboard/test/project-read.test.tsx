// SPDX-License-Identifier: AGPL-3.0-only
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../src/auth/session";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { ProjectClientContext, useProjectRead } from "../src/project/project-read";
import {
  useWorkspaces,
  WorkspacesClientContext,
  WorkspacesProvider,
} from "../src/workspaces/current-workspace";
import type { WorkspacesClient } from "../src/workspaces/workspaces-client";
import { stubClient, TEST_SESSION } from "./render";
import { PROJECT, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function providers(workspaces: WorkspacesClient) {
  return ({ children }: { children: ReactNode }) => (
    <SessionProvider client={stubClient(TEST_SESSION)}>
      <WorkspacesClientContext value={workspaces}>
        <WorkspacesProvider>
          <ProjectClientContext value={createFakeProjectClient()}>
            <InWorkspace>{children}</InWorkspace>
          </ProjectClientContext>
        </WorkspacesProvider>
      </WorkspacesClientContext>
    </SessionProvider>
  );
}

/** As the shell: the page is there only once a workspace is chosen. */
function InWorkspace({ children }: { children: ReactNode }) {
  const { state } = useWorkspaces();
  return state.status === "ready" && state.current !== null ? children : null;
}

/** A read that answers "first", fails, then answers "third". */
function readThatFailsOnce() {
  return vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce("first")
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce("third");
}

async function ready(read: () => Promise<string>, workspaces = withProject()) {
  const hook = renderHook(() => useProjectRead("thing", read), {
    wrapper: providers(workspaces),
  });
  await waitFor(() => expect(hook.result.current?.state.status).toBe("ready"));
  return hook.result;
}

describe("a project read", () => {
  it("says when its read started and when its answer arrived", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const result = await ready(() => {
      now.mockReturnValue(1_500);
      return Promise.resolve("first");
    });
    expect(result.current.state).toEqual({
      status: "ready",
      projectId: PROJECT.id,
      data: "first",
      readAt: 1_500,
      startedAt: 1_000,
      refresh: { status: "idle", code: null },
    });
  });

  it("shows that there is no project when a refresh finds none", async () => {
    const workspaces = withProject();
    const result = await ready(() => Promise.resolve("first"), workspaces);
    workspaces.listProjects = () => Promise.resolve([]);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.state).toEqual({ status: "no-project" }));
  });

  it("replaces the data with the error when a reload fails", async () => {
    const result = await ready(readThatFailsOnce());
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state).toEqual({ status: "error", code: null }));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state).toMatchObject({ data: "third" }));
  });

  it("keeps the data and its time when a refresh fails, and says so", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const result = await ready(readThatFailsOnce());
    now.mockReturnValue(2_000);
    act(() => result.current.refresh());
    expect(result.current.state).toMatchObject({
      data: "first",
      readAt: 1_000,
      refresh: { status: "loading", code: null },
    });
    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        data: "first",
        readAt: 1_000,
        refresh: { status: "error", code: null },
      }),
    );
    act(() => result.current.refresh());
    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        data: "third",
        readAt: 2_000,
        refresh: { status: "idle", code: null },
      }),
    );
  });
});
