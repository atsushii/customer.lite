// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Workflow } from "../src/project/project-client";
import { renderAt } from "./render";
import { SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";
import { PROJECT, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => localStorage.clear());

function fixture(status: NonNullable<Workflow["schedule"]>["status"]) {
  const workflow = {
    ...WELCOME,
    liveVersion: 3,
    versions: WELCOME.versions.map((version) => ({
      ...version,
      definition: {
        ...version.definition,
        trigger: {
          type: "once" as const,
          at: "2026-12-10T09:30",
          timezone: "Asia/Tokyo",
          recipients: { inAudience: "aud_japan" },
        },
      },
    })),
    schedule: { status, version: 2, fireAt: Date.UTC(2026, 11, 10, 0, 30), selected: 4 },
  };
  const client = createFakeProjectClient({ workflows: { [PROJECT.id]: [workflow] } });
  return {
    client,
    open: () =>
      renderAt(`/workflows/${workflow.id}`, { project: client, workspaces: withProject() }),
  };
}

it.each(["scheduled", "completed"] as const)(
  "confirms cancellation of the displayed %s occurrence and restores keyboard focus",
  async (status) => {
    const user = userEvent.setup();
    const { client, open } = fixture(status);
    const cancel = vi.spyOn(client, "cancelSchedule");
    open();
    const trigger = () => screen.getByRole("button", { name: "Cancel remaining sends" });
    await user.click(
      await screen.findByRole("button", { name: "Cancel remaining sends" }, { timeout: 4000 }),
    );
    expect(screen.getByRole("button", { name: "Keep schedule" })).toHaveFocus();
    expect(screen.getByText(/already handed to the email provider/i)).toBeVisible();
    await user.keyboard("{Escape}");
    expect(trigger()).toHaveFocus();
    expect(cancel).not.toHaveBeenCalled();
    await user.keyboard("{Enter}{Tab}{Enter}");
    await waitFor(() =>
      expect(cancel).toHaveBeenCalledWith(PROJECT.id, { id: WELCOME.id, version: 2 }),
    );
    await waitFor(() => expect(screen.getByText(/Scheduled send .*Cancelled\./)).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Cancel remaining sends" })).toBeNull();
    await expect(client.getWorkflow(PROJECT.id, WELCOME.id)).resolves.toMatchObject({
      status: "stopped",
      liveVersion: 3,
    });
    await expect(
      client.cancelSchedule(PROJECT.id, { id: WELCOME.id, version: 3 }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      client.cancelSchedule(PROJECT.id, { id: WELCOME.id, version: 2 }),
    ).resolves.toEqual({ status: "cancelled" });
  },
);

it("explains a changed occurrence when cancellation is refused", async () => {
  const user = userEvent.setup();
  const { client, open } = fixture("scheduled");
  vi.spyOn(client, "cancelSchedule").mockRejectedValue(new ProjectError("conflict"));
  open();
  await user.click(await screen.findByRole("button", { name: "Cancel remaining sends" }));
  await user.click(screen.getByRole("button", { name: "Confirm cancellation" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/schedule changed/i));
  expect(screen.getByRole("alert")).toHaveFocus();
  expect(screen.queryByText(/Scheduled send .*Cancelled\./)).toBeNull();
});

it("says nothing was changed when the server is busy", async () => {
  const user = userEvent.setup();
  const { client, open } = fixture("scheduled");
  vi.spyOn(client, "cancelSchedule").mockRejectedValue(serverBusy());
  open();
  await user.click(await screen.findByRole("button", { name: "Cancel remaining sends" }));
  await user.click(screen.getByRole("button", { name: "Confirm cancellation" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT),
  );
});

it("does not offer cancellation for a missed occurrence", async () => {
  const { client, open } = fixture("missed_window");
  open();
  await screen.findByText(/scheduled time was missed/i);
  expect(screen.queryByRole("button", { name: "Cancel remaining sends" })).toBeNull();
  await expect(
    client.cancelSchedule(PROJECT.id, { id: WELCOME.id, version: 2 }),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("shows the new scheduled occurrence in the offline demo after confirmation, then cancels it", async () => {
  const client = createFakeProjectClient();
  const id = "wf_demo";
  const at = "2026-12-10T09:30";
  const trigger = {
    type: "once" as const,
    at,
    timezone: "Asia/Tokyo",
    recipients: { customers: ["cus_demo"] },
  };
  const definition = { ...WELCOME.versions[0]!.definition, trigger };
  await client.saveWorkflow(PROJECT.id, {
    id,
    name: "Demo schedule",
    expectedLatestVersion: 0,
    definition,
  });
  const preview = await client.activateWorkflow(PROJECT.id, id);
  if (!preview.preview || !preview.confirmation) throw new Error("Expected a confirmation preview");
  const fireAt = Date.UTC(2026, 11, 10, 0, 30);
  expect(preview.preview.recipients).toMatchObject({ scheduledAt: fireAt });
  expect((await client.getWorkflow(PROJECT.id, id)).schedule).toBeUndefined();
  await client.activateWorkflow(PROJECT.id, id, preview.confirmation.token);
  renderAt(`/workflows/${id}`, { project: client, workspaces: withProject() });
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Cancel remaining sends" }));
  expect((await client.getWorkflow(PROJECT.id, id)).schedule).toEqual({
    status: "scheduled",
    version: 1,
    fireAt,
    selected: 0,
  });
  await user.click(screen.getByRole("button", { name: "Confirm cancellation" }));
  await screen.findByText(/Scheduled send .*Cancelled\./);
  await expect(client.getWorkflow(PROJECT.id, id)).resolves.toMatchObject({
    status: "stopped",
    schedule: { status: "cancelled", version: 1 },
  });

  const retry = await client.activateWorkflow(PROJECT.id, id);
  if (!retry.confirmation) throw new Error("Expected activation preview");
  await client.activateWorkflow(PROJECT.id, id, retry.confirmation.token);
  await expect(client.getWorkflow(PROJECT.id, id)).resolves.toMatchObject({
    status: "active",
    activationEpoch: 2,
    schedule: { status: "cancelled", version: 1 },
  });
});

it("returns explicit demo recipients as a count and keeps their selection across edits", async () => {
  const client = createFakeProjectClient();
  const id = "wf_private";
  const trigger = {
    type: "once" as const,
    at: "2026-12-10T09:30",
    timezone: "UTC",
    recipients: { customers: ["cus_private"] },
  };
  const definition = { ...WELCOME.versions[0]!.definition, trigger };
  const input = { id, name: "Private", expectedLatestVersion: 0, definition };
  const saved = await client.saveWorkflow(PROJECT.id, input);
  const detail = await client.getWorkflow(PROJECT.id, id);
  const version = await client.getWorkflowVersion(PROJECT.id, id, 1);
  const list = await client.listWorkflows(PROJECT.id);
  for (const result of [saved, detail, version, list])
    expect(JSON.stringify(result)).not.toContain("cus_private");
  expect(version.definition.trigger).toMatchObject({ recipients: { customerCount: 1 } });
  const edit = { ...version.definition, steps: version.definition.steps.slice(1) };
  expect(
    await client.saveWorkflow(PROJECT.id, { ...input, definition: edit, expectedLatestVersion: 1 }),
  ).toMatchObject({ latestVersion: 2 });
  expect(
    await client.saveWorkflow(PROJECT.id, { ...input, definition: edit, expectedLatestVersion: 1 }),
  ).toMatchObject({ latestVersion: 2 });
  const changed = { ...edit, trigger: { ...trigger, recipients: { customers: ["cus_other"] } } };
  expect(
    await client.saveWorkflow(PROJECT.id, {
      ...input,
      definition: changed,
      expectedLatestVersion: 2,
    }),
  ).toMatchObject({ latestVersion: 3 });
  await expect(
    client.saveWorkflow(PROJECT.id, { ...input, definition: edit, expectedLatestVersion: 1 }),
  ).rejects.toMatchObject({ code: "conflict" });
});
