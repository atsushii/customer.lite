// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { leaveThenAnswer, renderAt } from "./render";

it("answers once the page is off the screen and before the leave's effects, and returns once they ran", async () => {
  const view = renderAt("/events");
  const left = await screen.findByRole("heading", { level: 1 });
  let atAnswer: { connected: boolean; rendered: string } | undefined;
  await leaveThenAnswer(
    view,
    left,
    () => view.navigate("/customers"),
    () => {
      atAnswer = { connected: left.isConnected, rendered: view.renderedLocation() };
    },
  );
  expect(atAnswer).toEqual({ connected: false, rendered: "/events" });
  expect(view.renderedLocation()).toBe("/customers");
});

it("fails without answering when the leave's effects ran before the answer could land", async () => {
  const view = renderAt("/events");
  const left = await screen.findByRole("heading", { level: 1 });
  const answer = vi.fn();
  // act() runs the commit's effects with it, as React would if it stopped deferring them.
  const leave = () =>
    act(async () => {
      await view.navigate("/customers");
    });
  await expect(leaveThenAnswer(view, left, leave, answer)).rejects.toThrow(
    "leaveThenAnswer: the effects of the commit that left the page ran before the answer",
  );
  expect(answer).not.toHaveBeenCalled();
});

it("fails without answering when a leave said to run its effects in the commit leaves a gap", async () => {
  const view = renderAt("/events");
  const left = await screen.findByRole("heading", { level: 1 });
  const answer = vi.fn();
  await expect(
    leaveThenAnswer(view, left, () => view.navigate("/customers"), answer, {
      passiveEffects: "in-commit",
    }),
  ).rejects.toThrow("leaveThenAnswer: the effects of the commit that left the page had not run");
  expect(answer).not.toHaveBeenCalled();
});

it("answers, on a leave that runs its effects in the commit, after they ran, and returns once a follow-up many awaits deep has run", async () => {
  const view = renderAt("/events");
  const left = await screen.findByRole("heading", { level: 1 });
  let followedUp = false;
  let renderedAtAnswer = "";
  const leave = () =>
    act(async () => {
      await view.navigate("/customers");
    });
  await leaveThenAnswer(
    view,
    left,
    leave,
    () => {
      renderedAtAnswer = view.renderedLocation();
      void (async () => {
        for (let step = 0; step < 20; step++) await Promise.resolve();
        followedUp = true;
      })();
    },
    { passiveEffects: "in-commit" },
  );
  expect(renderedAtAnswer).toBe("/customers");
  expect(followedUp).toBe(true);
});
