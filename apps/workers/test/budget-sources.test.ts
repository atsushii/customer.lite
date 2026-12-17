// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1OrganizationBillingStore,
  createDurableObjectWorkspaceBudget,
} from "@customer-lite/adapter-cloudflare";
import { createExecutionContext, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { BUDGET_PUSH_CRON, createWorker, SIGN_IN_CLEANUP_CRON } from "../src/worker";
import { cloudModeTestEnv, operator } from "./fixture";
import {
  budgetBound,
  clock,
  envOverrides,
  raisedControlPlaneAlerts,
  workerOptions,
} from "./worker";

// An organization's send budget sources on the Worker (ADR 0063, ADR 0068): in cloud mode the
// operator sets the organization's allowance and grants it credits through the control
// plane's D1, with the audit trail of the allowance's changes, and pushes them to the
// organization's budget where a root binds one; without one, nothing is pushed until a resync
// after one is. Self-hosted installations have no budget, so the endpoints are not there.

/** A workspace in its own organization, which holds its allowance (ADR 0068). */
async function seedWorkspace(): Promise<string> {
  const workspaceId = `wsp_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await env.CONTROL_DB.batch([
    env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(
      workspaceId,
    ),
    env.CONTROL_DB.prepare("INSERT INTO organizations (id, created_at) VALUES (?, 0)").bind(
      `org_${workspaceId}`,
    ),
    env.CONTROL_DB.prepare(
      "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)",
    ).bind(workspaceId, `org_${workspaceId}`),
  ]);
  return workspaceId;
}

describe("the send budget's operator endpoints", () => {
  it("are not there without cloud mode, which alone has a budget", async () => {
    const workspaceId = await seedWorkspace();
    const answer = await operator(
      "PUT",
      `/operator/organizations/org_${workspaceId}/email-allowance`,
      {
        allowance: 1000,
      },
    );
    expect(answer).toEqual({
      status: 404,
      body: { error: { code: "not_found", message: "this installation has no send budget" } },
    });
  });

  it("set the allowance with its audit trail, and grant credits once per key, in cloud mode", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    const workspaceId = await seedWorkspace();
    const organizationId = `org_${workspaceId}`;
    const path = `/operator/organizations/${organizationId}`;
    const allowancePath = `/operator/organizations/${organizationId}/email-allowance`;

    expect(await operator("PUT", allowancePath, { allowance: 10_000 })).toEqual({
      status: 200,
      body: {
        organizationId,
        workspaceIds: [workspaceId],
        version: 1,
        allowance: 10_000,
        push: "no_budget",
      },
    });
    await operator("PUT", allowancePath, { allowance: 20_000 });
    const read = await operator("GET", allowancePath);
    expect(read.body).toMatchObject({
      organizationId,
      workspaceIds: [workspaceId],
      version: 2,
      allowance: 20_000,
      changes: [
        { version: 1, allowance: 10_000 },
        { version: 2, allowance: 20_000 },
      ],
    });

    const credits = { idempotencyKey: "early-access-1", amount: 5000 };
    const granted = await operator("POST", `${path}/credits`, credits);
    expect(granted.body).toMatchObject({
      outcome: "granted",
      creditGrant: { organizationId, amount: 5000 },
      push: "no_budget",
    });
    const again = await operator("POST", `${path}/credits`, credits);
    expect(again.body).toMatchObject({
      outcome: "duplicate",
      creditGrant: { id: granted.body.creditGrant.id },
    });
    const row = await env.CONTROL_DB.prepare(
      "SELECT origin, idempotency_key, payment_reference FROM credit_grants WHERE organization_id = ?",
    )
      .bind(organizationId)
      .first();
    expect(row).toEqual({
      origin: "operator",
      idempotency_key: "operator:early-access-1",
      payment_reference: null,
    });

    expect(
      await operator("POST", "/operator/budget-sources/resync", { workspaceId }),
    ).toMatchObject({
      status: 200,
      body: {
        results: [
          {
            organizationId: `org_${workspaceId}`,
            allowanceVersion: null,
            creditGrantIds: [granted.body.creditGrant.id],
            push: "no_budget",
          },
        ],
      },
    });
    // No budget bound: no retirement either.
    expect((await operator("POST", "/operator/budget/retire-workspace-objects", {})).status).toBe(
      404,
    );
  });

  it("answer not_found for the allowance and credits of an organization that does not exist, in cloud mode", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    const missing = "/operator/organizations/org_missing";
    for (const method of ["GET", "PUT"]) {
      expect(
        await operator(
          method,
          "/operator/organizations/org_missing/email-allowance",
          method === "PUT" ? { allowance: 1 } : undefined,
        ),
      ).toEqual({
        status: 404,
        body: { error: { code: "not_found", message: "organization not found" } },
      });
    }
    expect(
      (await operator("POST", `${missing}/credits`, { idempotencyKey: "k", amount: 1 })).status,
    ).toBe(404);
  });

  it("no longer route the allowance or credits by workspace, in cloud mode", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    const workspaceId = await seedWorkspace();
    expect(
      await operator("POST", `/operator/workspaces/${workspaceId}/credits`, {
        idempotencyKey: "k",
        amount: 1,
      }),
    ).toEqual({ status: 404, body: { error: { code: "not_found", message: "no such route" } } });
    for (const method of ["GET", "PUT"]) {
      expect(
        await operator(
          method,
          `/operator/workspaces/${workspaceId}/email-allowance`,
          method === "PUT" ? { allowance: 1 } : undefined,
        ),
      ).toEqual({ status: 404, body: { error: { code: "not_found", message: "no such route" } } });
    }
  });

  it("change the allowance of every workspace of one organization, and name them, in cloud mode", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    const first = await seedWorkspace();
    const organizationId = `org_${first}`;
    const second = `wsp_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(second),
      env.CONTROL_DB.prepare(
        "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)",
      ).bind(second, organizationId),
    ]);
    const other = await seedWorkspace();
    expect(await operator("GET", `/operator/workspaces/${second}/organization`)).toEqual({
      status: 200,
      body: { workspaceId: second, organizationId },
    });
    const put = await operator("PUT", `/operator/organizations/${organizationId}/email-allowance`, {
      allowance: 40,
    });
    expect(put).toEqual({
      status: 200,
      body: {
        organizationId,
        workspaceIds: [first, second].sort(),
        version: 1,
        allowance: 40,
        push: "no_budget",
      },
    });
    expect(
      (await operator("GET", `/operator/organizations/org_${other}/email-allowance`)).body,
    ).toMatchObject({ workspaceIds: [other], version: 0, allowance: null });
  });

  it("answer conflict for a new grant to an organization with no open workspace, and still set its allowance, in cloud mode", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    const workspaceId = await seedWorkspace();
    const path = `/operator/organizations/org_${workspaceId}`;
    const recorded = { idempotencyKey: "before-close", amount: 1 };
    await operator("POST", `${path}/credits`, recorded);
    await env.CONTROL_DB.prepare("UPDATE workspaces SET closed_at = 1 WHERE id = ?")
      .bind(workspaceId)
      .run();
    expect(
      (await operator("POST", `${path}/credits`, { idempotencyKey: "k", amount: 1 })).status,
    ).toBe(409);
    expect((await operator("POST", `${path}/credits`, recorded)).body).toMatchObject({
      outcome: "duplicate",
    });
    const allowancePath = `/operator/organizations/org_${workspaceId}/email-allowance`;
    expect((await operator("PUT", allowancePath, { allowance: 0 })).status).toBe(200);
    await env.CONTROL_DB.prepare("UPDATE workspaces SET purge_started_at = 2 WHERE id = ?")
      .bind(workspaceId)
      .run();
    // The organization outlives the workspace (ADR 0068), so its allowance still changes.
    expect((await operator("PUT", allowancePath, { allowance: 5 })).status).toBe(200);
    expect((await operator("GET", allowancePath)).body).toMatchObject({
      workspaceIds: [workspaceId],
      version: 2,
      allowance: 5,
    });
  });
});

describe("the organizations' send budgets, where a root binds them", () => {
  const NOV_10 = Date.UTC(2031, 10, 10);
  const DEC_1 = Date.UTC(2031, 11, 1);
  const budget = () =>
    createDurableObjectWorkspaceBudget(env.TEST_WORKSPACE_BUDGET, async (workspaceId) => {
      const row = await env.CONTROL_DB.prepare(
        "SELECT organization_id FROM organization_workspaces WHERE workspace_id = ?",
      )
        .bind(workspaceId)
        .first<{ organization_id: string }>();
      return row?.organization_id ?? null;
    });
  const bind = () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    budgetBound.current = true;
    clock.set(NOV_10);
  };
  const cron = (cron: string) =>
    createWorker(workerOptions).scheduled!(
      { cron, scheduledTime: clock.now(), noRetry: () => {} },
      { ...env, ...envOverrides },
      createExecutionContext(),
    );

  it("pushes the operator's allowance and credits to the organization's budget, the allowance with its month", async () => {
    bind();
    const workspaceId = await seedWorkspace();
    const path = `/operator/organizations/org_${workspaceId}`;
    expect(
      (
        await operator("PUT", `/operator/organizations/org_${workspaceId}/email-allowance`, {
          allowance: 300,
        })
      ).body,
    ).toMatchObject({ push: "pushed" });
    const granted = await operator("POST", `${path}/credits`, { idempotencyKey: "k", amount: 7 });
    expect(granted.body).toMatchObject({ push: "pushed" });
    expect(await budget().balance(`org_${workspaceId}`)).toEqual({
      allowance: {
        source: "operator",
        emails: 300,
        start: Date.UTC(2031, 10, 1),
        end: DEC_1,
        version: NOV_10,
        left: 300,
      },
      credits: { left: 7 },
    });
  });

  it("pushes the next month from the minute cron once the pushed one ends, and nothing before", async () => {
    bind();
    const workspaceId = await seedWorkspace();
    await operator("PUT", `/operator/organizations/org_${workspaceId}/email-allowance`, {
      allowance: 9,
    });
    clock.set(DEC_1 - 1);
    await cron(BUDGET_PUSH_CRON);
    expect((await budget().balance(`org_${workspaceId}`)).allowance).toMatchObject({ end: DEC_1 });
    clock.set(DEC_1);
    await cron(BUDGET_PUSH_CRON);
    expect((await budget().balance(`org_${workspaceId}`)).allowance).toMatchObject({
      start: DEC_1,
      end: Date.UTC(2032, 0, 1),
      emails: 9,
      left: 9,
    });
    const due = await env.CONTROL_DB.prepare(
      "SELECT allowance_push_due_at AS due FROM organizations WHERE id = ?",
    )
      .bind(`org_${workspaceId}`)
      .first<{ due: number }>();
    expect(due).toEqual({ due: Date.UTC(2032, 0, 1) });
  });

  describe("a renewal whose payment fails (ADR 0068)", () => {
    const JAN = Date.UTC(2031, 0, 20, 9);
    const FEB = Date.UTC(2031, 1, 20, 9);
    const MAR = Date.UTC(2031, 2, 20, 9);
    const WINDOW = 17 * 86_400_000;
    const line = (start: number, end: number) => ({ start, end });

    /** An organization with these admins, January paid and February open after a failed attempt. */
    async function failingRenewal(admins: string[]) {
      const workspaceId = await seedWorkspace();
      const organizationId = `org_${workspaceId}`;
      for (const [i, email] of admins.entries()) {
        const userId = `usr_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
        await env.CONTROL_DB.batch([
          env.CONTROL_DB.prepare(
            `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
             VALUES (?, '', ?, 1, '2031-01-01', '2031-01-01')`,
          ).bind(userId, email),
          env.CONTROL_DB.prepare(
            "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, ?)",
          ).bind(organizationId, userId, i),
        ]);
      }
      const store = createD1OrganizationBillingStore(env.CONTROL_DB);
      const priceId = `price_${workspaceId}`;
      const plan = { priceId, emailsPerMonth: 20_000, interval: "month" as const };
      await store.recordPrice({ ...plan, amountCents: 1000, currency: "usd" }, JAN);
      const invoice = {
        priceId,
        markedUncollectibleAt: null,
        voidedAt: null,
        reversedAt: null,
      };
      await store.recordSubscriptionState(
        {
          organizationId,
          customerId: `cus_${workspaceId}`,
          subscriptionId: `sub_${workspaceId}`,
          status: "payment_due",
          collectionHalted: false,
          priceId,
          billingCycleAnchor: JAN,
          startedAt: JAN,
          renewsAt: MAR,
          endsAtRenewal: false,
          endedAt: null,
          invoices: [
            {
              ...invoice,
              invoiceId: `in_jan_${workspaceId}`,
              status: "paid",
              paidAt: JAN,
              paymentFailed: false,
              subscriptionLine: line(JAN, FEB),
            },
            {
              ...invoice,
              invoiceId: `in_feb_${workspaceId}`,
              status: "open",
              paidAt: null,
              paymentFailed: true,
              subscriptionLine: line(FEB, MAR),
            },
          ],
        },
        { readAt: FEB + 86_400_000, lendingWindow: WINDOW },
      );
      // Due now, as a verified event's push leaves it; the push records the window's end as due.
      await env.CONTROL_DB.prepare(
        "UPDATE organizations SET allowance_push_due_at = ? WHERE id = ?",
      )
        .bind(FEB + 86_400_000, organizationId)
        .run();
      return { workspaceId, organizationId };
    }

    it("mails every organization admin from the minute cron when lending ends, without the payment processor", async () => {
      const mail = { sent: [] as { to: string; subject: string; text: string }[] };
      bind();
      Object.assign(envOverrides, {
        SYSTEM_MAIL: {
          async send(message: { to: string; subject: string; text: string }) {
            mail.sent.push(message);
            return { messageId: `system-${mail.sent.length}` };
          },
        },
      });
      const { organizationId } = await failingRenewal(["ada@org.test", "bob@org.test"]);
      clock.set(FEB + 86_400_000);
      await cron(BUDGET_PUSH_CRON);
      expect((await budget().balance(organizationId)).allowance).toMatchObject({
        source: "paid",
        end: FEB + WINDOW,
      });
      expect(mail.sent).toEqual([]);
      clock.set(FEB + WINDOW);
      await cron(BUDGET_PUSH_CRON);
      // Due again, as a verified event leaves it: the second push mails no one again.
      await env.CONTROL_DB.prepare(
        "UPDATE organizations SET allowance_push_due_at = ? WHERE id = ?",
      )
        .bind(FEB + WINDOW, organizationId)
        .run();
      await cron(BUDGET_PUSH_CRON);
      expect(
        await env.CONTROL_DB.prepare("SELECT allowance_push_due_at FROM organizations WHERE id = ?")
          .bind(organizationId)
          .first("allowance_push_due_at"),
      ).not.toBe(FEB + WINDOW);
      const ours = mail.sent.filter((m) => m.text.includes(organizationId));
      expect(ours.map((m) => m.to).sort()).toEqual(["ada@org.test", "bob@org.test"]);
      expect(ours[0]!.subject).toBe("Sending from your plan's allowance has stopped");
      expect(ours[0]!.text).toContain(`/organizations/${organizationId}/billing`);
    });

    it("alerts the operator through the root's control-plane alerts for an organization with no admin", async () => {
      bind();
      const { organizationId } = await failingRenewal([]);
      clock.set(FEB + WINDOW);
      raisedControlPlaneAlerts.length = 0;
      await cron(BUDGET_PUSH_CRON);
      expect(raisedControlPlaneAlerts).toContainEqual(
        expect.objectContaining({
          incident: expect.objectContaining({ condition: "billing_mail_no_admin", organizationId }),
        }),
      );
    });

    it("still pushes from the minute cron when the billing mail cannot be built, mailing no one", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      bind();
      Object.assign(envOverrides, { APP_ORIGIN: undefined });
      const { organizationId } = await failingRenewal(["cy@org.test"]);
      clock.set(FEB + 86_400_000);
      await cron(BUDGET_PUSH_CRON);
      expect((await budget().balance(organizationId)).allowance).toMatchObject({
        source: "paid",
        end: FEB + WINDOW,
      });
      expect(log).toHaveBeenCalledWith(expect.stringContaining("sending no billing mail"));
    });
  });

  it("logs a minute cron where no budget is bound, and pushes nothing", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await cron(BUDGET_PUSH_CRON);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("the allowance push cron runs where no send budget is bound"),
    );
    // The daily cron is not the minute one.
    log.mockClear();
    await cron(SIGN_IN_CLEANUP_CRON);
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining("allowance"));
  });

  it("retires a workspace's object of the per-workspace build, and never an organization's", async () => {
    bind();
    const workspaceId = await seedWorkspace();
    await operator("PUT", `/operator/organizations/org_${workspaceId}/email-allowance`, {
      allowance: 1,
    });
    const legacy = env.TEST_WORKSPACE_BUDGET.get(env.TEST_WORKSPACE_BUDGET.idFromName(workspaceId));
    await runInDurableObject(legacy, (_, state) => {
      state.storage.sql.exec("CREATE TABLE budget_account (id INTEGER, workspace_id TEXT)");
      state.storage.sql.exec("INSERT INTO budget_account VALUES (1, ?)", workspaceId);
    });
    let after: string | undefined;
    const retired: string[] = [];
    for (;;) {
      const page = await operator("POST", "/operator/budget/retire-workspace-objects", { after });
      expect(page.status).toBe(200);
      retired.push(...page.body.retired);
      if (page.body.next === null) break;
      after = page.body.next;
    }
    expect(retired).toContain(workspaceId);
    await runInDurableObject(legacy, (_, state) => {
      expect(
        state.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE name = 'budget_account'")
          .toArray(),
      ).toEqual([]);
    });
    expect((await budget().balance(`org_${workspaceId}`)).allowance).toMatchObject({ emails: 1 });
  });
});
