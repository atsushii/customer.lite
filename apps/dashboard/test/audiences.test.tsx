// SPDX-License-Identifier: AGPL-3.0-only
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { renderAt } from "./render";
import { SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";
import { PROJECT, withProject } from "./workflow-fixtures";

it("saves typed attributes and shows matched customers with their exclusion reasons", async () => {
  const client = createFakeProjectClient({
    customers: {
      [PROJECT.id]: [
        {
          id: "member",
          email: "member@example.test",
          attributes: { order_count: 3 },
          unsubscribed: true,
          unsubscribedAt: 1,
          createdAt: 0,
          updatedAt: 1,
        },
      ],
    },
    suppressedAddresses: { [PROJECT.id]: ["MEMBER@example.test"] },
  });
  const save = vi.spyOn(client, "createAudience");
  renderAt("/audiences", { workspaces: withProject(), project: client });
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Audience name"), "Repeat customers");
  await user.type(screen.getByLabelText("Attribute"), "order_count");
  await user.selectOptions(screen.getByLabelText("Value type"), "number");
  await user.selectOptions(screen.getByLabelText("Comparison"), "gte");
  await user.type(screen.getByLabelText("Value"), "3");
  await user.click(screen.getByRole("button", { name: "Save audience" }));
  expect(save).toHaveBeenCalledWith(
    PROJECT.id,
    expect.objectContaining({ condition: { attribute: "order_count", operator: "gte", value: 3 } }),
  );
  expect(await screen.findByText("Unsubscribed, Blocked")).toBeVisible();
});

it("retains a typed literal when changing comparison and shows the saved criteria", async () => {
  const user = userEvent.setup();
  const project = createFakeProjectClient();
  renderAt("/audiences", { workspaces: withProject(), project });
  await user.type(await screen.findByLabelText("Audience name"), "Outside Japan");
  await user.type(screen.getByLabelText("Attribute"), "location");
  await user.type(screen.getByLabelText("Value"), "japan");
  await user.selectOptions(screen.getByLabelText("Comparison"), "not_equals");
  expect(screen.getByLabelText("Value")).toHaveValue("japan");
  await user.click(screen.getByRole("button", { name: "Save audience" }));
  const heading = await screen.findByRole("heading", { name: "Outside Japan" });
  expect(heading).toHaveFocus();
  expect(screen.getByText("location")).toBeVisible();
  expect(screen.getByText('"japan"')).toBeVisible();
});

it("moves keyboard focus to the added condition and back on removal", async () => {
  const user = userEvent.setup();
  renderAt("/audiences", { workspaces: withProject(), project: createFakeProjectClient() });
  const add = await screen.findByRole("button", { name: "Add condition" });
  add.focus();
  await user.keyboard("{Enter}");
  expect(screen.getAllByLabelText("Attribute")[1]).toHaveFocus();
  const remove = screen.getAllByRole("button", { name: "Remove condition" })[1]!;
  remove.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByLabelText("Attribute")).toHaveFocus();
});

it("includes the exact boundary for an attribute at least seven days ago", async () => {
  const now = Date.parse("2026-12-05T00:00:00Z");
  const customer = {
    id: "on-boundary",
    createdAt: now - 8 * 86400000,
    updatedAt: now,
    email: "customer@example.test",
    unsubscribed: false,
    unsubscribedAt: null,
    attributes: { joined_at: "2026-11-28T09:00:00+09:00" },
  };
  const project = createFakeProjectClient({
    now: () => now,
    customers: { [PROJECT.id]: [customer] },
  });
  renderAt("/audiences", { workspaces: withProject(), project });
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Audience name"), "One week");
  await user.type(screen.getByLabelText("Attribute"), "joined_at");
  await user.selectOptions(screen.getByLabelText("Value type"), "datetime");
  await user.selectOptions(screen.getByLabelText("Comparison"), "at_least_days_ago");
  await user.type(screen.getByLabelText("Days"), "7");
  await user.click(screen.getByRole("button", { name: "Save audience" }));
  expect(await screen.findByRole("link", { name: "on-boundary" })).toBeVisible();
});

it("keeps keyboard focus on the final count after checking the last page", async () => {
  const client = createFakeProjectClient();
  const a = await client.createAudience(PROJECT.id, {
    name: "Japan",
    condition: { attribute: "location", operator: "equals", value: "japan" },
    idempotencyKey: "one",
  });
  const empty = { matches: [], matching: 0, eligible: 0, unknown: 0, fullyKnownFrom: null };
  vi.spyOn(client, "previewAudience")
    .mockResolvedValueOnce({ ...empty, nextCursor: "next" })
    .mockResolvedValueOnce({ ...empty, nextCursor: null });
  renderAt("/audiences", { workspaces: withProject(), project: client });
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: a.name }));
  const more = await screen.findByRole("button", { name: "Check more customers" });
  more.focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("0 matched · 0 eligible · 0 excluded")).toHaveFocus();
});

it("says nothing was saved when the server is busy", async () => {
  const client = createFakeProjectClient();
  vi.spyOn(client, "createAudience").mockRejectedValueOnce(serverBusy());
  renderAt("/audiences", { workspaces: withProject(), project: client });
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Audience name"), "Repeat customers");
  await user.type(screen.getByLabelText("Attribute"), "order_count");
  await user.type(screen.getByLabelText("Value"), "3");
  await user.click(screen.getByRole("button", { name: "Save audience" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT);
});
