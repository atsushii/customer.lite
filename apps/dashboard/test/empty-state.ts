// SPDX-License-Identifier: AGPL-3.0-only
import { within } from "@testing-library/react";
import { expect } from "vitest";

// Checks of DESIGN.md's States rule: an empty state ends in one action, or has none.

/**
 * The empty state titled `title`, which ends in exactly one action: a link, or a button, with
 * this name (DESIGN.md, States). Returns the action.
 */
export function emptyStateAction(
  title: string,
  action: { link: string } | { button: string },
): HTMLElement {
  const state = within(document.body).getByText(title).closest<HTMLElement>(".state");
  if (state === null) throw new Error(`No empty state titled ${title}.`);
  const actions = [
    ...within(state).queryAllByRole("link"),
    ...within(state).queryAllByRole("button"),
  ];
  expect(actions).toHaveLength(1);
  return "link" in action
    ? within(state).getByRole("link", { name: action.link })
    : within(state).getByRole("button", { name: action.button });
}

/** The empty state titled `title`, which has no action. */
export function expectNoAction(title: string) {
  const state = within(document.body).getByText(title).closest<HTMLElement>(".state");
  if (state === null) throw new Error(`No empty state titled ${title}.`);
  expect(within(state).queryAllByRole("button")).toHaveLength(0);
  expect(within(state).queryAllByRole("link")).toHaveLength(0);
}
