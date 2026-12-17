// SPDX-License-Identifier: AGPL-3.0-only
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../src/auth/session";
import { useInvitationList } from "../src/pages/members/use-invitation-list";
import { WorkspacesClientContext, WorkspacesProvider } from "../src/workspaces/current-workspace";
import type { Invitation, WorkspacesClient } from "../src/workspaces/workspaces-client";
import { stubClient, stubWorkspaces, TEST_SESSION, TEST_WORKSPACE } from "./render";

function invitation(id: string, email: string): Invitation {
  return { id, email, role: "member", invitedBy: TEST_SESSION.user.id, issuedAt: 0, expiresAt: 1 };
}
const BOB = invitation("inv_bob", "bob@example.test");
const CAROL = invitation("inv_carol", "carol@example.test");

/** Invitation list reads answered in the order the test settles them. */
function heldReads() {
  const answers: ((list: Invitation[]) => void)[] = [];
  const listInvitations = vi.fn<WorkspacesClient["listInvitations"]>(
    () => new Promise<Invitation[]>((resolve) => answers.push(resolve)),
  );
  const workspaces = stubWorkspaces({ listInvitations });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider client={stubClient(TEST_SESSION)}>
      <WorkspacesClientContext value={workspaces}>
        <WorkspacesProvider>{children}</WorkspacesProvider>
      </WorkspacesClientContext>
    </SessionProvider>
  );
  return { answers, listInvitations, wrapper };
}

describe("the pending invitation list", () => {
  it("ignores the answer of a read that a later reload replaced", async () => {
    const { answers, wrapper } = heldReads();
    const { result } = renderHook(() => useInvitationList(TEST_WORKSPACE.id, true), { wrapper });
    await waitFor(() => expect(answers).toHaveLength(1));
    let second: Promise<Invitation[] | null> = Promise.resolve(null);
    act(() => void (second = result.current.reload()));

    await act(async () => answers[1]!([BOB]));
    expect(await second).toEqual([BOB]);
    await act(async () => answers[0]!([BOB, CAROL]));
    expect(result.current.list).toEqual({ status: "ready", items: [BOB] });
  });

  it("applies an invitation issued while a read is in flight to its answer", async () => {
    const { answers, wrapper } = heldReads();
    const { result } = renderHook(() => useInvitationList(TEST_WORKSPACE.id, true), { wrapper });
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => result.current.update((list) => [...list, CAROL]));
    await act(async () => answers[0]!([BOB]));
    expect(result.current.list).toEqual({ status: "ready", items: [BOB, CAROL] });
  });

  it("reads nothing for someone who is not an admin", async () => {
    const { listInvitations, wrapper } = heldReads();
    const { result } = renderHook(() => useInvitationList(TEST_WORKSPACE.id, false), { wrapper });
    await act(async () => undefined);
    expect(listInvitations).not.toHaveBeenCalled();
    expect(result.current.list).toEqual({ status: "loading" });
  });
});
