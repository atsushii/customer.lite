// SPDX-License-Identifier: AGPL-3.0-only
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../src/auth/session";
import { useMemberList, withMember } from "../src/pages/members/use-member-list";
import { WorkspacesClientContext, WorkspacesProvider } from "../src/workspaces/current-workspace";
import { WorkspacesError } from "../src/workspaces/fake-workspaces-client";
import type { Member } from "../src/workspaces/workspaces-client";
import { stubClient, stubWorkspaces, TEST_SESSION, TEST_WORKSPACE } from "./render";

const ADA: Member = { userId: "user-ada", email: "ada@example.test", role: "admin", createdAt: 0 };
const BOB: Member = { userId: "user-bob", email: "bob@example.test", role: "member", createdAt: 0 };

/** Member list reads answered, or refused, in the order the test settles them. */
function heldReads() {
  const answers: ((list: Member[]) => void)[] = [];
  const refusals: ((error: unknown) => void)[] = [];
  const workspaces = stubWorkspaces({
    listMembers: () =>
      new Promise<Member[]>((resolve, reject) => {
        answers.push(resolve);
        refusals.push(reject);
      }),
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider client={stubClient(TEST_SESSION)}>
      <WorkspacesClientContext value={workspaces}>
        <WorkspacesProvider>{children}</WorkspacesProvider>
      </WorkspacesClientContext>
    </SessionProvider>
  );
  return { answers, refusals, wrapper };
}

describe("the member list", () => {
  it("ignores the answer of a read that a later reload replaced", async () => {
    const { answers, wrapper } = heldReads();
    const { result } = renderHook(() => useMemberList(TEST_WORKSPACE.id), { wrapper });
    await waitFor(() => expect(answers).toHaveLength(1));
    let second: Promise<Member[] | null> = Promise.resolve(null);
    act(() => void (second = result.current.reload()));
    expect(answers).toHaveLength(2);

    await act(async () => answers[1]!([ADA]));
    expect(await second).toEqual([ADA]);
    await act(async () => answers[0]!([ADA, BOB]));
    expect(result.current.members).toEqual({ status: "ready", members: [ADA] });
  });

  it("resolves a replaced read that failed with the answer of the read that replaced it", async () => {
    const { answers, refusals, wrapper } = heldReads();
    const { result } = renderHook(() => useMemberList(TEST_WORKSPACE.id), { wrapper });
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0]!([ADA, BOB]));
    let first: Promise<Member[] | null> = Promise.resolve(null);
    act(() => void (first = result.current.reload()));
    act(() => void result.current.reload());

    await act(async () => refusals[1]!(new WorkspacesError("not_found")));
    await act(async () => answers[2]!([ADA]));
    expect(await first).toEqual([ADA]);
    expect(result.current.members).toEqual({ status: "ready", members: [ADA] });
  });

  it("applies a change made while a read is in flight to its answer", async () => {
    const { answers, wrapper } = heldReads();
    const { result } = renderHook(() => useMemberList(TEST_WORKSPACE.id), { wrapper });
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => result.current.update(withMember({ ...BOB, role: "admin" })));
    await act(async () => answers[0]!([ADA, BOB]));
    expect(result.current.members).toEqual({
      status: "ready",
      members: [ADA, { ...BOB, role: "admin" }],
    });
  });
});
