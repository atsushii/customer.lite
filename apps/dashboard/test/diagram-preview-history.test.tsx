// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { renderAt } from "./render";
import { PROJECT, T0, withProject } from "./workflow-fixtures";

it("opens a saved diagram node as a reconstruction and exposes source corrections only on the draft", async () => {
  const user = userEvent.setup();
  const version = (subject: string) => ({
    createdAt: T0,
    definition: {
      trigger: { type: "event" as const, event: "signed_up" },
      steps: [
        {
          type: "send_email" as const,
          id: "mail",
          from: "hi@example.test",
          subject,
          body: "{{ unknown }} {{ customer.plan }}",
          html: "<p>{{ customer.plan }}</p>",
        },
      ],
    },
  });
  const client = createFakeProjectClient({
    workflows: {
      [PROJECT.id]: [
        {
          id: "welcome",
          name: "Welcome",
          status: "draft",
          liveVersion: null,
          versions: [version("Historical subject"), version("Current draft")],
        },
      ],
    },
  });
  const preview = vi.spyOn(client, "previewEmail");
  renderAt("/workflows/welcome?version=1", { project: client, workspaces: withProject() });
  await user.click(await screen.findByRole("button", { name: "Preview email in step 1" }));
  expect(await screen.findByRole("heading", { name: "Reconstructed preview of v1" })).toBeVisible();
  await waitFor(() =>
    expect(preview.mock.calls.at(-1)?.[1].content.subject).toBe("Historical subject"),
  );
  expect(await screen.findByText("These tags appear as written in this preview.")).toBeVisible();
  expect(screen.getByRole("list", { name: "Variables" })).toHaveTextContent("Body, HTML");
  expect(screen.queryByRole("button", { name: /^Edit Body/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Edit latest draft" }));
  await user.click(await screen.findByRole("button", { name: "Preview email in step 1" }));
  expect(await screen.findByRole("heading", { name: "Draft email preview" })).toBeVisible();
  await waitFor(() => expect(preview.mock.calls.at(-1)?.[1].content.subject).toBe("Current draft"));
  await user.click(await screen.findByRole("button", { name: /Edit Body.*unknown/ }));
  const field = screen.getByRole("textbox", { name: "Body" });
  expect(field).toHaveFocus();
});
