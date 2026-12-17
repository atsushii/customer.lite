// SPDX-License-Identifier: AGPL-3.0-only
import { screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { formatDateTime } from "../src/ui/format";
import { SIGNUP } from "./customer-fixtures";
import { renderAt } from "./render";
import { domain, fakeDomains } from "./sending-domain-fixtures";
import { PROJECT, workspaceWithProject } from "./webhook-fixtures";

const page = "/settings/integrations";

it("distinguishes a configured unused key from project event activity", async () => {
  renderAt(page, {
    workspaces: workspaceWithProject("admin", {
      listApiKeys: async () => [
        {
          id: "k1",
          name: null,
          prefix: "cl_sk_",
          last4: "abcd",
          createdAt: 0,
          createdBy: "user-1",
          revokedAt: null,
          lastUsedAt: null,
        },
      ],
    }),
    project: createFakeProjectClient(),
  });
  expect(await screen.findByText("1 active key")).toBeVisible();
  expect(screen.getByText("Events received by this project.")).toBeVisible();
  expect(await screen.findByText("No received events on record.")).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Data in" })).getByRole("link", { name: "Events" }),
  ).toHaveAttribute("href", "/events");
});

it("shows the newest observed project event to a member without reading keys", async () => {
  const listApiKeys = vi.fn();
  renderAt(page, {
    workspaces: workspaceWithProject("member", { listApiKeys }),
    project: createFakeProjectClient({
      events: {
        [PROJECT.id]: [SIGNUP, { ...SIGNUP, id: "older", receivedAt: SIGNUP.receivedAt - 1000 }],
      },
    }),
  });
  expect(
    await screen.findByText(`Last event received ${formatDateTime(SIGNUP.receivedAt)}.`),
  ).toBeVisible();
  expect(listApiKeys).not.toHaveBeenCalled();
});

it("says activity is unknown when the event read fails", async () => {
  renderAt(page, {
    workspaces: workspaceWithProject("admin"),
    project: {
      ...createFakeProjectClient(),
      listEvents: vi.fn().mockRejectedValue(new Error("offline")),
    },
  });
  expect(
    await screen.findByText("Event activity is unknown. Check Events for details."),
  ).toBeVisible();
  expect(screen.queryByText("No received events on record.")).toBeNull();
});

it("links each pending and verified sending domain to its own diagnostics", async () => {
  renderAt(page, {
    workspaces: workspaceWithProject("member"),
    project: createFakeProjectClient(),
    sendingDomains: fakeDomains(
      [
        domain({ id: "dns1", domain: "first.example", status: "pending_dns" }),
        domain({ id: "dns2", domain: "second.example", status: "verified" }),
      ],
      { role: "member" },
    ),
  });
  expect(
    await screen.findByRole("link", { name: "first.example · Waiting for DNS records" }),
  ).toHaveAttribute("href", "/settings/sending-domains/dns1");
  expect(screen.getByRole("link", { name: "second.example · Ready to send" })).toHaveAttribute(
    "href",
    "/settings/sending-domains/dns2",
  );
});

it("keeps observed activity available when the admin key read fails", async () => {
  renderAt(page, {
    workspaces: workspaceWithProject("admin", {
      listApiKeys: vi.fn().mockRejectedValue(new Error("offline")),
    }),
    project: createFakeProjectClient({ events: { [PROJECT.id]: [SIGNUP] } }),
  });
  expect(await screen.findByText(/Could not read what is connected/)).toBeVisible();
  expect(
    await screen.findByText(`Last event received ${formatDateTime(SIGNUP.receivedAt)}.`),
  ).toBeVisible();
});

it("links a verified domain with a DNS warning to its diagnostic details", async () => {
  renderAt(page, {
    workspaces: workspaceWithProject("admin"),
    project: createFakeProjectClient(),
    sendingDomains: fakeDomains([
      domain({ id: "dns3", domain: "warn.example", status: "verified", dnsWarningSince: 1 }),
    ]),
  });
  const link = await screen.findByRole("link", {
    name: "warn.example · Verified · Check DNS warning",
  });
  expect(link).toHaveAttribute("href", "/settings/sending-domains/dns3");
});
