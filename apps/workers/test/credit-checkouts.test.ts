// SPDX-License-Identifier: AGPL-3.0-only
import type { CheckoutExpiryOutcome } from "@customer-lite/core";
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BUDGET_PUSH_CRON, createWorker } from "../src/worker";
import { cloudModeTestEnv, operator } from "./fixture";
import { budgetBound, clock, creditSales, envOverrides, workerOptions } from "./worker";

// On the Worker, closing the last open workspace of an organization expires the organization's
// open credit-pack checkouts that the control plane recorded (ADR 0064, amendment of 2026-11-28;
// ADR 0068, amendment of 2026-11-29), and the minute cron retries an expiry that failed while the
// checkout can still be paid. While another of its workspaces is open, its checkouts stay payable,
// and no other organization's checkout is expired.

const HOUR = 3_600_000;

const randomId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

async function seedOrganization(): Promise<string> {
  const organizationId = randomId("org");
  await env.CONTROL_DB.prepare("INSERT INTO organizations (id, created_at) VALUES (?, 0)")
    .bind(organizationId)
    .run();
  return organizationId;
}

async function seedWorkspace(organizationId: string): Promise<string> {
  const workspaceId = randomId("wsp");
  await env.CONTROL_DB.batch([
    env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(
      workspaceId,
    ),
    env.CONTROL_DB.prepare(
      "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)",
    ).bind(workspaceId, organizationId),
  ]);
  return workspaceId;
}

async function recordCheckout(organizationId: string, checkoutId: string, expiresAt: number) {
  await env.CONTROL_DB.prepare(
    "INSERT INTO credit_checkouts (processor, checkout_id, organization_id, expires_at) VALUES ('fake', ?, ?, ?)",
  )
    .bind(checkoutId, organizationId, expiresAt)
    .run();
}

/**
 * The organization's checkouts still open now. One that ended stays recorded, for its payment's
 * late event (ADR 0068, amendment of 2026-12-06), but is no longer open.
 */
async function recorded(organizationId: string): Promise<string[]> {
  const rows = await env.CONTROL_DB.prepare(
    "SELECT checkout_id FROM credit_checkouts WHERE organization_id = ? AND expires_at > ? ORDER BY checkout_id",
  )
    .bind(organizationId, clock.now())
    .all<{ checkout_id: string }>();
  return rows.results.map((r) => r.checkout_id);
}

/** Sells through a processor named `fake` whose expiry answers `answer`, recording each checkout it expires. */
function wireFakeProcessor(packCredits: number | null = 10_000) {
  const state = { answer: "ended" as CheckoutExpiryOutcome["status"], expired: [] as string[] };
  creditSales.current = {
    packCredits,
    processor: {
      name: "fake",
      createCheckout: async () => ({ status: "failed" }),
      readWebhook: async () => ({ kind: "ignored" }),
      paymentReversal: async () => null,
      expireCheckout: async (checkoutId) => {
        state.expired.push(checkoutId);
        return { status: state.answer };
      },
    },
  };
  return state;
}

const cron = () =>
  createWorker(workerOptions).scheduled!(
    { cron: BUDGET_PUSH_CRON, scheduledTime: clock.now(), noRetry: () => {} },
    { ...env, ...envOverrides },
    createExecutionContext(),
  );

describe("closing workspaces of an organization with open credit-pack checkouts, on the Worker", () => {
  it("expires the organization's open checkouts at the close of its last open workspace only, and no other organization's", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    budgetBound.current = true;
    const processor = wireFakeProcessor();
    const organization = await seedOrganization();
    const first = await seedWorkspace(organization);
    const last = await seedWorkspace(organization);
    const other = await seedOrganization();
    await seedWorkspace(other);
    await recordCheckout(organization, `cs_${organization}`, clock.now() + HOUR);
    await recordCheckout(other, `cs_${other}`, clock.now() + HOUR);
    expect((await operator("POST", `/operator/workspaces/${first}/close`)).status).toBe(200);
    // Its other workspace is open: the checkout stays payable, by the close and by the cron.
    await cron();
    expect(processor.expired).toEqual([]);
    expect(await recorded(organization)).toEqual([`cs_${organization}`]);
    expect((await operator("POST", `/operator/workspaces/${last}/close`)).status).toBe(200);
    expect(processor.expired).toEqual([`cs_${organization}`]);
    expect(await recorded(organization)).toEqual([]);
    expect(await recorded(other)).toEqual([`cs_${other}`]);
    // The minute cron leaves an organization with an open workspace alone.
    await cron();
    expect(processor.expired).toEqual([`cs_${organization}`]);
  });

  it("closes while the processor fails, and the minute cron expires the checkout once it can", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    budgetBound.current = true;
    const processor = wireFakeProcessor();
    processor.answer = "failed";
    const organization = await seedOrganization();
    const workspaceId = await seedWorkspace(organization);
    const id = `cs_${organization}`;
    await recordCheckout(organization, id, clock.now() + HOUR);
    expect((await operator("POST", `/operator/workspaces/${workspaceId}/close`)).status).toBe(200);
    expect(await recorded(organization)).toEqual([id]);
    await cron();
    expect(await recorded(organization)).toEqual([id]);
    processor.answer = "ended";
    await cron();
    // Once at the close, then once by each run of the minute cron.
    expect(processor.expired).toEqual([id, id, id]);
    expect(await recorded(organization)).toEqual([]);
  });

  it("expires a checkout started before packs stopped being sold", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    budgetBound.current = true;
    const processor = wireFakeProcessor(null);
    const organization = await seedOrganization();
    const workspaceId = await seedWorkspace(organization);
    await recordCheckout(organization, `cs_${organization}`, clock.now() + HOUR);
    expect((await operator("POST", `/operator/workspaces/${workspaceId}/close`)).status).toBe(200);
    expect(processor.expired).toEqual([`cs_${organization}`]);
    expect(await recorded(organization)).toEqual([]);
  });
});
