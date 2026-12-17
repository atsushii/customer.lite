// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import { formatDateTime } from "../src/ui/format";
import type { WebhookEndpoint } from "../src/project/project-client";
import { emptyStateAction } from "./empty-state";
import { renderAt } from "./render";
import { endpoint, PROJECT, workspaceWithProject } from "./webhook-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const PAGE = "/settings/integrations/webhooks";
const NOW = Date.UTC(2026, 10, 24, 9, 0);

function project(endpoints: WebhookEndpoint[] = [endpoint()]) {
  return createFakeProjectClient({
    webhookEndpoints: { [PROJECT.id]: endpoints },
    now: () => NOW,
  });
}

async function table() {
  return within(await screen.findByRole("table", { name: "Webhook endpoints" }));
}

/** The table row of the endpoint named `name`. */
async function endpointRow(name: string) {
  const cell = (await table()).getByText(name);
  return within(cell.closest("tr")!);
}

describe("the Webhooks page", () => {
  it("tells a member that only admins manage endpoints, and reads nothing", async () => {
    const fake = project();
    const list = vi.spyOn(fake, "listWebhookEndpoints");
    renderAt(PAGE, { workspaces: workspaceWithProject("member"), project: fake });
    expect(await screen.findByRole("heading", { level: 1, name: "Webhooks" })).toBeVisible();
    expect(screen.getByText(/Only admins of Acme can see and manage/)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("lists each endpoint's name, URL, event types, state, secret and failures", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project([
        endpoint(),
        endpoint({
          id: "whk_2",
          name: "Clicks to analytics",
          url: "https://analytics.example.com/in",
          eventTypes: ["message.opened", "message.clicked", "message.bounced"],
          frequency: "first",
          enabled: false,
          lastFailure: { at: NOW, status: 503, errorClass: null, givenUp: true },
          lastGivenUpAt: NOW,
          status: "failing",
        }),
        endpoint({
          id: "whk_3",
          name: "Timing out",
          lastFailure: { at: NOW, status: null, errorClass: "timeout", givenUp: false },
          status: "failing",
        }),
      ]),
    });
    const first = await endpointRow("Orders backend");
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Endpoint",
      "Status",
      "Last failure",
      "Events",
      "Actions",
    ]);
    expect(first.getByText("https://hooks.example.com/customer-lite")).toBeVisible();
    expect(first.getByText("All event types")).toBeVisible();
    expect(first.getByText("Enabled")).toBeVisible();
    expect(first.getByText("cl_whsec_…wXyZ")).toBeVisible();
    expect(first.getAllByText("None").length).toBeGreaterThan(0);

    const second = await endpointRow("Clicks to analytics");
    expect(second.getByText("Bounced, Opened, Clicked")).toBeVisible();
    expect(second.getByText("First time only")).toBeVisible();
    expect(second.getByText("Disabled")).toBeVisible();
    expect(second.getByText(/HTTP 503, given up/)).toBeVisible();
    expect(second.getByText(/Events lost, last on/)).toBeVisible();

    const third = await endpointRow("Timing out");
    expect(third.getByText(/Timed out/)).toBeVisible();
  });

  it("explains receiving events, and no longer says they are not built", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    await table();
    expect(
      screen.queryByText(/not built yet|receives only test events|receives nothing/),
    ).toBeNull();
    const help = screen.getByRole("region", { name: "Receiving events" });
    expect(help).toHaveTextContent('{"events":[');
    expect(within(help).getByRole("link", { name: /Standard Webhooks/ })).toHaveAttribute(
      "href",
      "https://www.standardwebhooks.com/",
    );
    expect(help).toHaveTextContent(/Deduplicate events by their id/);
    expect(help).toHaveTextContent(/email address/);
    expect(help).toHaveTextContent(/never resend/i);
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Integrations" }),
    ).toHaveAttribute("href", "/settings/integrations");
  });

  it("offers one primary action, Add endpoint, when there is none", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project([]) });
    const add = await waitFor(() =>
      emptyStateAction("No webhook endpoints yet", { button: "Add endpoint" }),
    );
    expect(add).toHaveClass("button-primary");
    expect(screen.getAllByRole("button", { name: "Add endpoint" })).toHaveLength(1);
    await user.click(add);
    expect(screen.getByRole("heading", { name: "New endpoint" })).toHaveFocus();
  });

  it("creates an endpoint with the event types chosen in groups, and shows its secret once", async () => {
    const user = userEvent.setup();
    const fake = project([]);
    const create = vi.spyOn(fake, "createWebhookEndpoint");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    const form = within(screen.getByRole("form", { name: "New endpoint" }));
    expect(form.getByText(/receives personal data/)).toBeVisible();
    await user.type(form.getByLabelText("Name"), "Clicks");
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/clicks");

    // Every type starts chosen; each group has its own check box.
    const delivery = form.getByRole("checkbox", { name: "Delivery" });
    expect(delivery).toBeChecked();
    await user.click(delivery);
    for (const name of ["Sent", "Delivered", "Delayed", "Content rejected", "Failed"]) {
      expect(form.getByRole("checkbox", { name: new RegExp(`^${name}`) })).not.toBeChecked();
    }
    await user.click(form.getByRole("checkbox", { name: "Subscription" }));
    const problems = form.getByRole("checkbox", { name: "Problems" });
    await user.click(form.getByRole("checkbox", { name: /^Soft bounced/ }));
    expect(problems).toHaveProperty("indeterminate", true);
    await user.click(form.getByRole("radio", { name: /First time only/ }));
    await user.click(form.getByRole("button", { name: "Create endpoint" }));

    expect(create).toHaveBeenCalledWith(PROJECT.id, {
      name: "Clicks",
      url: "https://hooks.example.com/clicks",
      eventTypes: ["message.bounced", "message.complained", "message.opened", "message.clicked"],
      frequency: "first",
      idempotencyKey: expect.any(String),
    });
    const secret = within(await screen.findByRole("region", { name: "Copy the signing secret" }));
    expect(secret.getByText(/^cl_whsec_/)).toBeVisible();
    expect(secret.getByText(/You will not see this secret again/)).toBeVisible();
    expect(secret.getByRole("button", { name: "Copy secret" })).toHaveFocus();
    expect(screen.getByText("Created Clicks.")).toHaveAttribute("role", "status");
    expect(
      (await endpointRow("Clicks")).getByText("Bounced, Complained, Opened, Clicked"),
    ).toBeVisible();
    // A second secret waits until this one is stored.
    expect(screen.getByRole("button", { name: "Add endpoint" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Rotate the secret of Clicks" })).toBeDisabled();
    await user.click(secret.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: "Copy the signing secret" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add endpoint" })).toHaveFocus();
  });

  it("asks for at least one event type", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project([]) });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    const form = within(screen.getByRole("form", { name: "New endpoint" }));
    for (const group of ["Delivery", "Problems", "Engagement", "Subscription"]) {
      await user.click(form.getByRole("checkbox", { name: group }));
    }
    expect(form.getByText("Choose at least one event type.")).toBeVisible();
  });

  it("shows the server's issues next to their fields", async () => {
    const user = userEvent.setup();
    const fake = project([]);
    vi.spyOn(fake, "createWebhookEndpoint").mockRejectedValueOnce(
      new ProjectError("validation_error", {
        issues: [{ path: "url", message: "must be an https: URL" }],
      }),
    );
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    const form = within(screen.getByRole("form", { name: "New endpoint" }));
    await user.type(form.getByLabelText("Name"), "Orders");
    await user.type(form.getByLabelText("URL"), "http://hooks.example.com");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    expect(await form.findByText("must be an https: URL")).toBeVisible();
    expect(form.getByLabelText("URL")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Nothing was created");
  });

  it("retries a create whose answer was lost with the same idempotency key", async () => {
    const user = userEvent.setup();
    const fake = project([]);
    const create = vi
      .spyOn(fake, "createWebhookEndpoint")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    const form = within(screen.getByRole("form", { name: "New endpoint" }));
    await user.type(form.getByLabelText("Name"), "Orders");
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/o");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Try again without changing the fields: that retry does not create a second/,
    );
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    await screen.findByRole("region", { name: "Copy the signing secret" });
    const keys = create.mock.calls.map(([, input]) => input.idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it("edits an endpoint, sending only what changed, and disables it", async () => {
    const user = userEvent.setup();
    const fake = project();
    const update = vi.spyOn(fake, "updateWebhookEndpoint");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Edit Orders backend" }));
    expect(screen.getByRole("heading", { name: "Edit Orders backend" })).toHaveFocus();
    const form = within(screen.getByRole("form", { name: "Edit Orders backend" }));
    expect(form.getByLabelText("URL")).toHaveValue("https://hooks.example.com/customer-lite");
    const enabled = form.getByRole("switch", { name: "Enabled" });
    expect(enabled).toHaveAccessibleDescription(
      /A disabled endpoint is kept and sent nothing\. Its pending events are dropped, and so are events that happen while it is disabled\./,
    );
    await user.click(enabled);
    await user.click(form.getByRole("button", { name: "Save changes" }));
    expect(update).toHaveBeenCalledWith(PROJECT.id, "whk_1", { enabled: false });
    expect(await screen.findByRole("status")).toHaveTextContent("Saved Orders backend.");
    expect((await endpointRow("Orders backend")).getByText("Disabled")).toBeVisible();
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Orders backend" })).toHaveFocus();
  });

  it("deletes an endpoint after a confirmation", async () => {
    const user = userEvent.setup();
    const fake = project();
    const remove = vi.spyOn(fake, "deleteWebhookEndpoint");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Delete Orders backend" }));
    expect(remove).not.toHaveBeenCalled();
    expect(row.getByText(/Nothing more is sent to it, its pending events included/)).toBeVisible();
    const confirm = row.getByRole("button", { name: "Confirm delete" });
    expect(confirm).toHaveFocus();
    await user.click(confirm);
    expect(remove).toHaveBeenCalledWith(PROJECT.id, "whk_1");
    expect(await screen.findByRole("status")).toHaveTextContent("Deleted Orders backend.");
    expect(await screen.findByText("No webhook endpoints yet")).toBeVisible();
  });

  it("rotates the secret after a confirmation, and says how long the old one keeps signing", async () => {
    const user = userEvent.setup();
    const fake = project();
    const rotate = vi.spyOn(fake, "rotateWebhookEndpointSecret");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Rotate the secret of Orders backend" }));
    expect(row.getByText(/The current one keeps signing for 24 hours/)).toBeVisible();
    await user.click(row.getByRole("button", { name: "Confirm rotate" }));
    expect(rotate).toHaveBeenCalledWith(PROJECT.id, "whk_1");
    const secret = within(await screen.findByRole("region", { name: "Copy the signing secret" }));
    expect(secret.getByText(/keeps signing beside it until .*, 24 hours from now/)).toBeVisible();
    expect((await endpointRow("Orders backend")).getByText(/1 earlier, until/)).toBeVisible();
  });

  it("does not offer Add endpoint past the limit of 10", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project(
        Array.from({ length: 10 }, (_, i) => endpoint({ id: `whk_${i}`, name: `Endpoint ${i}` })),
      ),
    });
    await table();
    expect(screen.getByRole("button", { name: "Add endpoint" })).toBeDisabled();
    expect(screen.getByText(/A project has at most 10 endpoints/)).toBeVisible();
  });

  it("shows an alert with Try again when the endpoints cannot be read", async () => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "listWebhookEndpoints").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the webhook endpoints");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await table();
  });

  it("shows each endpoint's ID, as Recent changes names it", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    expect((await endpointRow("Orders backend")).getByText("whk_1")).toBeVisible();
  });

  it("stacks its table on a narrow screen, each cell after its column's name", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    const row = await endpointRow("Orders backend");
    const table = screen.getByRole("table", { name: "Webhook endpoints" });
    expect(table.closest(".table-wrap")).toHaveClass("table-stack");
    expect(row.getByRole("button", { name: "Edit Orders backend" }).closest("td")).toHaveAttribute(
      "data-label",
      "Actions",
    );
  });

  it("tells receivers how large a request can be", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project([
        endpoint({
          lastFailure: { at: NOW, status: 413, errorClass: null, givenUp: false },
          status: "failing",
        }),
      ]),
    });
    await table();
    const help = screen.getByRole("region", { name: "Receiving events" });
    expect(help).toHaveTextContent(/96,000 bytes/);
    expect((await endpointRow("Orders backend")).getByText(/HTTP 413: too large/)).toBeVisible();
  });

  it("offers no Create endpoint while no event type is chosen", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project([]) });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    const form = within(screen.getByRole("form", { name: "New endpoint" }));
    await user.type(form.getByLabelText("Name"), "Orders");
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/o");
    for (const group of ["Delivery", "Problems", "Engagement", "Subscription"]) {
      await user.click(form.getByRole("checkbox", { name: group }));
    }
    expect(form.getByRole("button", { name: "Create endpoint" })).toBeDisabled();
  });

  it("shows a server issue about a part of a field, and about the Enabled switch", async () => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "updateWebhookEndpoint").mockRejectedValueOnce(
      new ProjectError("validation_error", {
        issues: [
          { path: "eventTypes.0", message: "is not an event type" },
          { path: "enabled", message: "must be a boolean" },
        ],
      }),
    );
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(
      (await endpointRow("Orders backend")).getByRole("button", { name: "Edit Orders backend" }),
    );
    const form = within(screen.getByRole("form", { name: "Edit Orders backend" }));
    await user.click(form.getByRole("switch", { name: "Enabled" }));
    await user.click(form.getByRole("button", { name: "Save changes" }));
    expect(await form.findByText("is not an event type")).toBeVisible();
    expect(form.getByText("must be a boolean")).toBeVisible();
  });

  it("after a lost create answer and a retry that finds it made, creates no second endpoint", async () => {
    const user = userEvent.setup();
    const fake = project([]);
    const real = fake.createWebhookEndpoint.bind(fake);
    const create = vi
      .spyOn(fake, "createWebhookEndpoint")
      .mockImplementationOnce(async (...args) => {
        await real(...args);
        throw new TypeError("Failed to fetch");
      });
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    const form = within(screen.getByRole("form", { name: "New endpoint" }));
    await user.type(form.getByLabelText("Name"), "Orders");
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/o");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    await screen.findByRole("alert");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));

    // The retry is answered conflict: the form closes and the page shows the one endpoint.
    expect(await screen.findByRole("alert")).toHaveTextContent(/An earlier try already created/);
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    expect((await table()).getAllByText("Orders")).toHaveLength(1);
    expect(await fake.listWebhookEndpoints(PROJECT.id)).toHaveLength(1);
    const keys = create.mock.calls.map(([, input]) => input.idempotencyKey);
    expect(new Set(keys).size).toBe(1);
  });

  it("starts a new attempt, with a new key, after Cancel", async () => {
    const user = userEvent.setup();
    const fake = project([]);
    const create = vi
      .spyOn(fake, "createWebhookEndpoint")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    let form = within(screen.getByRole("form", { name: "New endpoint" }));
    await user.type(form.getByLabelText("Name"), "Orders");
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/o");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    await screen.findByRole("alert");
    await user.click(form.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add endpoint" }));
    form = within(screen.getByRole("form", { name: "New endpoint" }));
    await user.type(form.getByLabelText("Name"), "Analytics");
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/a");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    await screen.findByRole("region", { name: "Copy the signing secret" });
    const keys = create.mock.calls.map(([, input]) => input.idempotencyKey);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("starts a new attempt when the fields change after a lost answer", async () => {
    const user = userEvent.setup();
    const fake = project([]);
    const create = vi
      .spyOn(fake, "createWebhookEndpoint")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Add endpoint" }));
    const form = within(screen.getByRole("form", { name: "New endpoint" }));
    await user.type(form.getByLabelText("Name"), "Orders");
    await user.type(form.getByLabelText("URL"), "https://hooks.example.com/o");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    await screen.findByRole("alert");
    await user.type(form.getByLabelText("Name"), " v2");
    await user.click(form.getByRole("button", { name: "Create endpoint" }));
    await screen.findByRole("region", { name: "Copy the signing secret" });
    const keys = create.mock.calls.map(([, input]) => input.idempotencyKey);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("shows one secret at a time: no other create or rotate while one is on its way", async () => {
    const user = userEvent.setup();
    const fake = project([endpoint(), endpoint({ id: "whk_2", name: "Support inbox" })]);
    let answer!: () => void;
    const real = fake.rotateWebhookEndpointSecret.bind(fake);
    vi.spyOn(fake, "rotateWebhookEndpointSecret").mockImplementationOnce(
      (...args) =>
        new Promise((resolve) => {
          answer = () => resolve(real(...args));
        }),
    );
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const first = await endpointRow("Orders backend");
    await user.click(first.getByRole("button", { name: "Rotate the secret of Orders backend" }));
    await user.click(first.getByRole("button", { name: "Confirm rotate" }));
    expect(screen.getByRole("button", { name: "Add endpoint" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Rotate the secret of Support inbox" }),
    ).toBeDisabled();
    answer();
    await screen.findByRole("region", { name: "Copy the signing secret" });
    expect(
      screen.getByRole("button", { name: "Rotate the secret of Support inbox" }),
    ).toBeDisabled();
  });

  it("offers no rotation while a form is open, so a create's secret never replaces it", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    await table();
    await user.click(screen.getByRole("button", { name: "Add endpoint" }));
    expect(
      screen.getByRole("button", { name: "Rotate the secret of Orders backend" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Edit Orders backend" }));
    expect(
      screen.getByRole("button", { name: "Rotate the secret of Orders backend" }),
    ).toBeDisabled();
  });

  it("closes an open rotate confirmation when the form opens", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Rotate the secret of Orders backend" }));
    await user.click(screen.getByRole("button", { name: "Add endpoint" }));
    expect(screen.queryByRole("button", { name: "Confirm rotate" })).toBeNull();
  });

  it("keeps a deleted endpoint gone when a rotation answers after the delete", async () => {
    const user = userEvent.setup();
    const fake = project([endpoint(), endpoint({ id: "whk_2", name: "Support inbox" })]);
    let answer!: () => void;
    const real = fake.rotateWebhookEndpointSecret.bind(fake);
    vi.spyOn(fake, "rotateWebhookEndpointSecret").mockImplementationOnce(
      (...args) =>
        new Promise((resolve) => {
          answer = () => resolve(real(...args));
        }),
    );
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const support = await endpointRow("Support inbox");
    await user.click(support.getByRole("button", { name: "Rotate the secret of Support inbox" }));
    await user.click(support.getByRole("button", { name: "Confirm rotate" }));
    const orders = await endpointRow("Orders backend");
    await user.click(orders.getByRole("button", { name: "Delete Orders backend" }));
    await user.click(orders.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(screen.queryByText("Orders backend")).toBeNull());
    answer();
    await screen.findByRole("region", { name: "Copy the signing secret" });
    expect(screen.queryByText("Orders backend")).toBeNull();
  });

  it("never retries a rotation with no answer, reads the endpoints again, and names the old ending", async () => {
    const user = userEvent.setup();
    const fake = project();
    const rotate = vi
      .spyOn(fake, "rotateWebhookEndpointSecret")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const list = vi.spyOn(fake, "listWebhookEndpoints");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Rotate the secret of Orders backend" }));
    await user.click(row.getByRole("button", { name: "Confirm rotate" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/The secret may have been rotated/);
    expect(alert).toHaveTextContent(/wXyZ/);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(rotate).toHaveBeenCalledTimes(1);
  });

  it("reads the endpoints again after a delete with no answer", async () => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "deleteWebhookEndpoint").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const list = vi.spyOn(fake, "listWebhookEndpoints");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Delete Orders backend" }));
    await user.click(row.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/may not have been deleted/);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it("keeps a rotation's new ending when a read that started before it answers after it", async () => {
    const user = userEvent.setup();
    const fake = project([endpoint(), endpoint({ id: "whk_2", name: "Support inbox" })]);
    vi.spyOn(fake, "deleteWebhookEndpoint").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const realList = fake.listWebhookEndpoints.bind(fake);
    let answerRead!: () => void;
    const list = vi.spyOn(fake, "listWebhookEndpoints");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const orders = await endpointRow("Orders backend");
    // The read the lost delete starts takes the list as it is now, and answers later.
    list.mockImplementationOnce(async (projectId) => {
      const before = await realList(projectId);
      await new Promise<void>((resolve) => (answerRead = resolve));
      return before;
    });
    await user.click(orders.getByRole("button", { name: "Delete Orders backend" }));
    await user.click(orders.getByRole("button", { name: "Confirm delete" }));
    await screen.findByRole("alert");
    const support = await endpointRow("Support inbox");
    await user.click(support.getByRole("button", { name: "Rotate the secret of Support inbox" }));
    await user.click(support.getByRole("button", { name: "Confirm rotate" }));
    await screen.findByRole("region", { name: "Copy the signing secret" });
    answerRead();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await endpointRow("Support inbox")).queryByText("cl_whsec_…wXyZ")).toBeNull();
  });

  it("keeps the secret out of the browser's storage", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Rotate the secret of Orders backend" }));
    await user.click(row.getByRole("button", { name: "Confirm rotate" }));
    const panel = within(await screen.findByRole("region", { name: "Copy the signing secret" }));
    const secret = panel.getByText(/^cl_whsec_/).textContent!;
    const stored = [localStorage, sessionStorage]
      .flatMap((storage) => Object.keys(storage).map((key) => storage.getItem(key) ?? ""))
      .join("\n");
    expect(stored).not.toContain(secret.slice(9));
  });

  it("shows each endpoint's status in words, whether it is enabled, and when it was last delivered", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project([
        endpoint({ status: "active", lastDeliveredAt: NOW - 60_000 }),
        endpoint({ id: "whk_2", name: "Quiet", enabled: false }),
        endpoint({
          id: "whk_3",
          name: "Broken",
          lastFailure: { at: NOW, status: 401, errorClass: null, givenUp: false },
          lastDeliveredAt: NOW - 86_400_000,
          status: "failing",
        }),
      ]),
    });
    const active = await endpointRow("Orders backend");
    expect(active.getByText("Active")).toBeVisible();
    expect(active.getByText(/^Last delivered/)).toHaveTextContent(
      `Last delivered ${formatDateTime(NOW - 60_000)}`,
    );
    expect(active.getByText("Enabled")).toBeVisible();

    const quiet = await endpointRow("Quiet");
    expect(quiet.getByText("No recent events")).toBeVisible();
    expect(quiet.getByText("Never delivered")).toBeVisible();
    expect(quiet.getByText("Disabled")).toBeVisible();

    const broken = await endpointRow("Broken");
    expect(broken.getByText("Failing")).toBeVisible();
    expect(broken.getByText(/^Last delivered/)).toHaveTextContent(
      `Last delivered ${formatDateTime(NOW - 86_400_000)}`,
    );
    // The last failure stays in its own column.
    expect(broken.getByText("HTTP 401")).toBeVisible();
    // On a failing endpoint, a test is the next thing to do.
    expect(broken.getByText("Send a test to see what it answers now.")).toBeVisible();
    expect(active.queryByText(/Send a test to see/)).toBeNull();

    // What each status means, and how coarse Last delivered is, are said once, under the table.
    const legend = screen.getByRole("list", { name: "What each status means" });
    expect(legend).toHaveTextContent(/Active: events reached it in the last 7 days/);
    expect(legend).toHaveTextContent(/No recent events: none did, which is not a fault/);
    expect(legend).toHaveTextContent(/Failing: a batch failed, and none has reached it since/);
    expect(legend).toHaveTextContent(/at most every 5 minutes/);
    expect(legend).toHaveTextContent(/Deleting the endpoint and adding it again does not clear/);
  });

  it("sends a test and shows its answer, what to do, and the test event's ID", async () => {
    const user = userEvent.setup();
    const fake = project([
      endpoint({
        lastFailure: { at: NOW, status: 401, errorClass: null, givenUp: false },
        status: "failing",
      }),
    ]);
    const test = vi.spyOn(fake, "testWebhookEndpoint").mockResolvedValueOnce({
      eventId: "mev_test_1",
      status: 401,
      errorClass: null,
    });
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Send test to Orders backend" }));
    expect(test).toHaveBeenCalledWith(PROJECT.id, "whk_1");
    const region = await screen.findByRole("region", { name: "Test of Orders backend" });
    const panel = within(region);
    expect(panel.getByRole("heading", { name: "Test of Orders backend" })).toHaveFocus();
    expect(panel.getByText("Failed: HTTP 401")).toBeVisible();
    expect(region).toHaveTextContent(/signing secret, ending in wXyZ/);
    expect(region).toHaveTextContent("mev_test_1");
    expect(region).toHaveTextContent(/A test changes nothing on the endpoint/);
    await user.click(panel.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: "Test of Orders backend" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send test to Orders backend" })).toHaveFocus();
  });

  it("says a failing endpoint that accepts a test stays failing until its next batch", async () => {
    const user = userEvent.setup();
    const fake = project([
      endpoint({
        lastFailure: { at: NOW, status: 503, errorClass: null, givenUp: false },
        status: "failing",
      }),
    ]);
    vi.spyOn(fake, "testWebhookEndpoint").mockResolvedValueOnce({
      eventId: "mev_test_1",
      status: 204,
      errorClass: null,
    });
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
    const region = await screen.findByRole("region", { name: "Test of Orders backend" });
    expect(within(region).getByText("Accepted: HTTP 204")).toBeVisible();
    expect(region).toHaveTextContent(/stays Failing until the next batch of events reaches it/);
    // The page still shows the status the API answers.
    expect((await endpointRow("Orders backend")).getByText("Failing")).toBeVisible();
  });

  it("waits 10 seconds between tests, as the API allows one a project", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fake = project([endpoint(), endpoint({ id: "whk_2", name: "Support inbox" })]);
      const test = vi.spyOn(fake, "testWebhookEndpoint").mockResolvedValue({
        eventId: "mev_test_1",
        status: 204,
        errorClass: null,
      });
      renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
      await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
      await screen.findByRole("region", { name: "Test of Orders backend" });
      const support = screen.getByRole("button", { name: "Send test to Support inbox" });
      expect(support).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("button", { name: "Send test to Orders backend" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      expect(screen.getByText(/Another test can be sent 10 seconds after this one/)).toBeVisible();
      await user.click(support);
      expect(test).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(support).toHaveAttribute("aria-disabled", "false");
      expect(screen.queryByText(/Another test can be sent/)).toBeNull();
      await user.click(support);
      expect(test).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the 10-second wait when the test answers, as the API's own wait starts when it gets the test", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fake = project();
      let answer!: () => void;
      vi.spyOn(fake, "testWebhookEndpoint").mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () => resolve({ eventId: "mev_test_1", status: 204, errorClass: null });
          }),
      );
      renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
      const button = await screen.findByRole("button", { name: "Send test to Orders backend" });
      await user.click(button);
      await act(() => vi.advanceTimersByTimeAsync(9_000));
      answer();
      await screen.findByRole("region", { name: "Test of Orders backend" });
      await act(() => vi.advanceTimersByTimeAsync(9_000));
      expect(button).toHaveAttribute("aria-disabled", "true");
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(button).toHaveAttribute("aria-disabled", "false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no answer of a test whose endpoint was deleted before the test answered", async () => {
    const user = userEvent.setup();
    const fake = project();
    let answer!: () => void;
    vi.spyOn(fake, "testWebhookEndpoint").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ eventId: "mev_test_1", status: 204, errorClass: null });
        }),
    );
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Send test to Orders backend" }));
    await user.click(row.getByRole("button", { name: "Delete Orders backend" }));
    await user.click(row.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(screen.queryByText("Orders backend")).toBeNull());
    answer();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("region", { name: /^Test of/ })).toBeNull();
  });

  it("leaves the focus where the user moved it while the test was on its way, and says the answer", async () => {
    const user = userEvent.setup();
    const fake = project();
    let answer!: () => void;
    vi.spyOn(fake, "testWebhookEndpoint").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ eventId: "mev_test_1", status: 401, errorClass: null });
        }),
    );
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
    await user.click(screen.getByRole("button", { name: "Edit Orders backend" }));
    const name = screen.getByLabelText("Name");
    await user.click(name);
    answer();
    await screen.findByRole("region", { name: "Test of Orders backend" });
    expect(name).toHaveFocus();
    expect(screen.getByText("Test of Orders backend: Failed: HTTP 401")).toBeInTheDocument();
  });

  it.each([
    [{ status: 204, errorClass: null }, /The receiver got a webhook\.test event with the ID mev_t/],
    [{ status: null, errorClass: "timeout" }, /The receiver may have got a webhook\.test event/],
    [{ status: null, errorClass: "secret_unavailable" }, /Nothing reached the receiver/],
    [{ status: null, errorClass: "url_refused" }, /Nothing reached the receiver/],
    [{ status: null, errorClass: "network" }, /The receiver may have got a webhook\.test event/],
  ] as const)("says whether the receiver got the test event, for %j", async (answer, words) => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "testWebhookEndpoint").mockResolvedValueOnce({ eventId: "mev_t", ...answer });
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
    expect(await screen.findByRole("region", { name: "Test of Orders backend" })).toHaveTextContent(
      words,
    );
  });

  it("marks Active green only while the endpoint is enabled", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project([
        endpoint({ status: "active", lastDeliveredAt: NOW }),
        endpoint({
          id: "whk_2",
          name: "Off",
          status: "active",
          lastDeliveredAt: NOW,
          enabled: false,
        }),
      ]),
    });
    const on = (await endpointRow("Orders backend")).getByText("Active").closest(".status");
    const off = (await endpointRow("Off")).getByText("Active").closest(".status");
    expect(on).toHaveAttribute("data-tone", "success");
    expect(off).toHaveAttribute("data-tone", "hollow");
  });

  it("keeps the danger mark of a disabled endpoint that is failing", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project([
        endpoint({
          enabled: false,
          lastFailure: { at: NOW, status: 503, errorClass: null, givenUp: true },
          status: "failing",
        }),
      ]),
    });
    const mark = (await endpointRow("Orders backend")).getByText("Failing").closest(".status");
    expect(mark).toHaveAttribute("data-tone", "danger");
  });

  it("says a refusal it has no words for was answered, not lost", async () => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "testWebhookEndpoint").mockRejectedValueOnce(
      new ProjectError("validation_error"),
    );
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/No test was sent/);
    expect(alert).not.toHaveTextContent(/lost/);
  });

  it("offers no test of an endpoint whose delete is on its way", async () => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "deleteWebhookEndpoint").mockImplementationOnce(() => new Promise(() => {}));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Delete Orders backend" }));
    await user.click(row.getByRole("button", { name: "Confirm delete" }));
    expect(row.getByRole("button", { name: "Send test to Orders backend" })).toBeDisabled();
  });

  it.each([
    ["rate_limited", /No test was sent: a project sends at most one test every 10 seconds/],
    ["webhooks_unavailable", /No test was sent: this installation cannot send webhooks/],
    ["forbidden", /No test was sent: only admins/],
  ] as const)("says why no test was sent when the API answers %s", async (code, words) => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "testWebhookEndpoint").mockRejectedValueOnce(new ProjectError(code));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByRole("region", { name: /^Test of/ })).toBeNull();
  });

  it("drops the last test's answer when the next test is refused", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fake = project();
      vi.spyOn(fake, "testWebhookEndpoint")
        .mockResolvedValueOnce({ eventId: "mev_test_1", status: 204, errorClass: null })
        .mockRejectedValueOnce(new ProjectError("rate_limited"));
      renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
      const button = await screen.findByRole("button", { name: "Send test to Orders backend" });
      await user.click(button);
      await screen.findByRole("region", { name: "Test of Orders backend" });
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await user.click(button);
      expect(await screen.findByRole("alert")).toHaveTextContent(/No test was sent/);
      expect(screen.queryByRole("region", { name: /^Test of/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the endpoints again when the endpoint to test is gone", async () => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "testWebhookEndpoint").mockRejectedValueOnce(new ProjectError("not_found"));
    const list = vi.spyOn(fake, "listWebhookEndpoints");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/No test was sent/);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("region", { name: /^Test of/ })).toBeNull();
  });

  it("says a test with no answer may have been sent", async () => {
    const user = userEvent.setup();
    const fake = project();
    vi.spyOn(fake, "testWebhookEndpoint").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    await user.click(await screen.findByRole("button", { name: "Send test to Orders backend" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/The test may have been sent/);
  });

  it("drops a test's answer when its endpoint is deleted", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    const row = await endpointRow("Orders backend");
    await user.click(row.getByRole("button", { name: "Send test to Orders backend" }));
    await screen.findByRole("region", { name: "Test of Orders backend" });
    await user.click(row.getByRole("button", { name: "Delete Orders backend" }));
    await user.click(row.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Test of Orders backend" })).toBeNull(),
    );
  });
});
