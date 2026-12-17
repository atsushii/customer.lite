// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { renderAt } from "./render";
import { PROJECT, T0, withProject } from "./workflow-fixtures";

afterEach(() => localStorage.clear());

it("opens the selected email preview directly and keeps the diagram's zoom and keyboard focus", async () => {
  const subject = 'Welcome {{ customer.name | default: "friend" }}';
  const email = { type: "send_email" as const, from: "hi@example.test", subject, body: "Welcome" };
  const client = createFakeProjectClient({
    workflows: {
      [PROJECT.id]: [
        {
          id: "welcome",
          name: "Welcome",
          status: "draft",
          liveVersion: null,
          versions: [
            {
              createdAt: T0,
              definition: {
                trigger: { type: "event", event: "signed_up" },
                steps: [
                  { ...email, id: "welcome" },
                  { ...email, id: "reminder", subject: "", body: "Reminder" },
                ],
              },
            },
          ],
        },
      ],
    },
  });
  const preview = vi.spyOn(client, "previewEmail");
  const user = userEvent.setup();
  renderAt("/workflows/welcome?tab=steps", { project: client, workspaces: withProject() });
  const toolbar = await screen.findByRole("toolbar", { name: "Diagram" });
  const first = screen.getByRole("button", { name: `Step 1. Send email. ${subject}` });
  const second = screen.getByRole("button", { name: "Step 2. Send email. No subject" });
  expect(preview).not.toHaveBeenCalled();
  await user.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
  await user.click(screen.getByRole("button", { name: "Preview email in step 1" }));
  await waitFor(() => expect(preview.mock.calls.at(-1)?.[1].content.subject).toBe(subject));
  expect(await screen.findByText("Welcome friend")).toBeVisible();
  expect(first).toHaveAttribute("aria-expanded", "true");

  const secondPreview = screen.getByRole("button", { name: "Preview email in step 2" });
  secondPreview.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(preview.mock.calls.at(-1)?.[1].content.body).toBe("Reminder"));
  expect(second).toHaveAttribute("aria-expanded", "true");
  expect(first).toHaveAttribute("aria-expanded", "false");
  await user.keyboard("{Escape}");
  expect(second).toHaveFocus();
  expect(within(toolbar).getByRole("status")).toHaveTextContent("110%");
  await user.keyboard("{Enter}");
  expect(await screen.findByLabelText("Subject")).toHaveValue("");
});
