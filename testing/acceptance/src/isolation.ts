// SPDX-License-Identifier: AGPL-3.0-only
import {
  actions,
  apiActions,
  MAX_REPORT_INSTANT,
  mcpToolName,
  PROJECT_HEADER,
  WORKSPACE_HEADER,
} from "@customer-lite/core";
import { approvalDecision, approvalView, encodeCursor } from "@customer-lite/core/testing";
import { describe, expect } from "vitest";
import { checkRegistrar, type ExpectedFailures } from "./expected-failures";
import {
  acceptanceFixture,
  DAY_MS,
  signupWorkflow,
  type ActionResult,
  type Surface,
  type TestProject,
} from "./fixture";
import { grantFixture, type GrantHolder } from "./grants";
import type { AcceptanceCapability, AcceptanceHarness } from "./harness";
import { sessionFixture, type SessionUser } from "./sessions";

/**
 * Cases a root without a capability cannot run (ADR 0079, decision 27): each runs its twin
 * there instead, so nothing is skipped. On a root with every capability the list is empty.
 */
const notApplicableWithout: Record<AcceptanceCapability, readonly string[]> = {
  "fake-provider-provisioning": [
    "sendingDomains.add",
    "sendingDomains.verify",
    "sendingDomains.remove",
  ],
};

/** The isolation cases this root runs as their twins, for the capabilities it lacks. */
export function notApplicableCases(capabilities: ReadonlySet<AcceptanceCapability>): string[] {
  return Object.entries(notApplicableWithout)
    .filter(([capability]) => !capabilities.has(capability as AcceptanceCapability))
    .flatMap(([, cases]) => cases);
}

/** The check's title, by which a root lists it as expected to fail. */
export const CHECK = "walking skeleton: one project cannot read or change another project's data";

/**
 * Milestone check 3: one project cannot read or change another project's data. In the
 * isolation fixture, p1 and p2 share a workspace, and p3 is in another one.
 * Every API action is called through REST and through MCP with p2's and p3's
 * keys on p1's records: each must answer as if the record did not exist and
 * change nothing in p1. A write must also have run in the caller's own project,
 * so a surface that refuses every call cannot pass. The owner's view is always
 * read back through REST.
 *
 * Every project action also runs as a session (ADR 0041): a user who is an
 * admin of p2's workspace selecting p2, and one who is an admin of p3's
 * workspace only selecting p3, must see the same as the keys. The latter
 * naming p1 or p2 gets not_found from every project action: a session reaches
 * a project only through a membership in its workspace.
 */
export function describeIsolation(
  harness: AcceptanceHarness,
  expected: ExpectedFailures | null = null,
): void {
  const { beforeAll, beforeEach, it, end } = checkRegistrar(CHECK, expected);
  const {
    activate,
    api,
    callAction,
    callTool,
    mcp,
    messagesOf,
    passTime,
    postFakeWebhook,
    postJson,
    seedIsolationFixture,
    setUpSignupFlow,
    waitForDelivery,
  } = acceptanceFixture(harness);
  const sessions = sessionFixture(harness);
  const { addMembership, applySessionSettings, asUser, callActionAsUser, signInUser } = sessions;
  const { grantFor } = grantFixture(harness, sessions);
  const { clock } = harness;
  const notApplicable = new Set(notApplicableCases(harness.capabilities));

  let p1: TestProject;
  let p2: TestProject;
  let p3: TestProject;
  let p1Message: Record<string, unknown>;
  /** A pending approval of p1, and its link. */
  let p1Approval: { id: string; link: string };
  /** The path of the one-click unsubscribe link of p1's message. */
  let p1UnsubscribePath: string;
  /** An admin of workspace A (p1 and p2), and an admin of workspace B (p3) only. */
  let adminOfA: SessionUser;
  let adminOfB: SessionUser;
  /** OAuth grants on MCP (ADR 0051): adminOfA's on p2, and adminOfB's on p3, with every scope. */
  let grantOnP2: GrantHolder;
  let grantOnP3: GrantHolder;
  /** p1's webhook endpoint as it was created; every attempt of another project leaves it so. */
  let p1Endpoint: Record<string, unknown> & { id: string };
  /** A sending domain of p1's workspace A (ADR 0039), which p2 shares and p3 does not. */
  let p1Domain: { id: string; domain: string };

  /** A draft workflow that exists only in p1. Saving it unchanged reads it back without a change. */
  const p1Draft = {
    name: "Owner draft",
    definition: {
      trigger: { type: "event", event: "never" },
      steps: [{ id: "end", type: "exit" }],
    },
  };

  describe(CHECK, () => {
    // Sessions, and MCP OAuth on so that grants reach /mcp (ADR 0051).
    beforeEach(applySessionSettings);

    beforeAll(async () => {
      ({ p1, p2, p3 } = await seedIsolationFixture());
      [adminOfA, adminOfB] = [await signInUser("admin-of-a"), await signInUser("admin-of-b")];
      await addMembership(p1.workspaceId, adminOfA.userId, "admin");
      await addMembership(p3.workspaceId, adminOfB.userId, "admin");
      [grantOnP2, grantOnP3] = [await grantFor(adminOfA, p2), await grantFor(adminOfB, p3)];
      await setUpSignupFlow(p1, "owner-only");
      await api(p1, "POST", "/api/events", { customerId: "owner-only", name: "signup" });
      await passTime(p1, DAY_MS + 1_000);
      await waitForDelivery(p1, "owner-only");
      [p1Message] = (await messagesOf(p1, "owner-only")) as [Record<string, unknown>];
      const sent = harness.recorders.sentMail().find((s) => s.tags.messageId === p1Message.id);
      p1UnsubscribePath = new URL(/^<(.+)>$/.exec(sent!.email.headers!["List-Unsubscribe"]!)![1]!)
        .pathname;
      expect((await api(p1, "PUT", "/api/workflows/owner-draft", p1Draft)).status).toBe(200);
      // Only read by other projects.
      expect((await api(p1, "PUT", "/api/customers/owner-read-only", { email: null })).status).toBe(
        200,
      );
      const schedulePath = "/api/workflows/owner-missed";
      expect(
        (
          await api(p1, "PUT", schedulePath, {
            name: "Owner missed schedule",
            definition: {
              trigger: {
                type: "once",
                at: new Date(clock.now() - DAY_MS).toISOString().slice(0, 16),
                timezone: "UTC",
                recipients: { customers: ["owner-only"] },
              },
              steps: [{ id: "end", type: "exit" }],
            },
          })
        ).status,
      ).toBe(200);
      expect((await activate(p1, "owner-missed")).status).toBe(200);
      await passTime(p1, 1);
      expect((await api(p1, "GET", "/api/schedule-failures")).body.failures).toContainEqual(
        expect.objectContaining({ workflowId: "owner-missed", status: "missed_window" }),
      );
      // A pending approval of p1's needs its workspace to require approval (ADR 0044).
      const required = await asUser(adminOfA, "PUT", "/api/workspace/send-approval", {
        workspace: p1.workspaceId,
        body: { required: true },
      });
      expect(required.status).toBe(200);
      const pending = { ...signupWorkflow, name: "Owner pending" };
      expect((await api(p1, "PUT", "/api/workflows/owner-pending", pending)).status).toBe(200);
      const requested = await activate(p1, "owner-pending");
      expect(requested.body.sendApproval).toMatchObject({ status: "pending" });
      p1Approval = { id: requested.body.sendApproval.id, link: requested.body.approvalLink };
      // A webhook endpoint of p1 (ADR 0059), whose whk_ ID other projects name.
      const endpoint = await api(p1, "POST", "/api/webhook-endpoints", {
        name: "Owner endpoint",
        url: "https://owner-hooks.example.test/in",
      });
      expect(endpoint.status).toBe(200);
      p1Endpoint = endpoint.body.endpoint;
      // A runtime sending domain of workspace A, written as `sendingDomains.add` writes it.
      p1Domain = {
        id: `sdm_iso${p1.projectId}`,
        domain: `owner-${p1.projectId}.example.test`.toLowerCase().replaceAll("_", "-"),
      };
      await harness.seedControlPlane({
        pendingSendingDomains: [
          {
            id: p1Domain.id,
            workspaceId: p1.workspaceId,
            domain: p1Domain.domain,
            ownershipToken: "dv_iso",
            mailFromDomain: `bounce.${p1Domain.domain}`,
            expiresAt: Date.now() + 86_400_000,
          },
        ],
      });
      // A key change of p1, recorded in the control plane (ADR 0057).
      expect((await callActionAsUser(adminOfA, p1.projectId, "apiKeys.create")).ok).toBe(true);
    });

    const notFound = { ok: false, body: { error: { code: "not_found" } } };

    /** p1's sending domain is still there, in p1's workspace, as it was written: its TXT record shows its token. */
    async function expectOwnerDomainUnchanged(): Promise<void> {
      const own = await asUser(adminOfA, "GET", `/api/sending-domains/${p1Domain.id}`, {
        workspace: p1.workspaceId,
      });
      expect(own).toMatchObject({
        status: 200,
        body: { id: p1Domain.id, domain: p1Domain.domain, status: "pending_ownership" },
      });
      expect(JSON.stringify(own.body.records)).toContain("dv_iso");
    }
    const forbidden = { ok: false, body: { error: { code: "forbidden" } } };

    /** Values for the path fields of a route, so the generated client can build its URL. */
    function pathInput(path: string): Record<string, unknown> {
      return {
        ...(path.includes(":id") ? { id: "owner-read-only" } : {}),
        ...(path.includes(":version") ? { version: 1 } : {}),
      };
    }

    /** A made-up cursor before every row of `list`: another project's must still list only its own rows. */
    const cursorBeforeEverything = (
      list: "customers" | "events" | "messages" | "runs" | "changes",
    ) => encodeCursor(list, { at: Number.MAX_SAFE_INTEGER, id: "~" });

    /**
     * A trial customer with the same external ID in p1 and, with `inOther`, in the
     * other project. Each write case uses a fresh ID, so no case depends on another.
     */
    async function sharedCustomerId(
      action: string,
      surface: CallerSurface,
      other: TestProject,
      inOther = false,
    ): Promise<string> {
      const id = `${action}-${surface}-${other.projectId}`;
      const owners = inOther ? [p1, other] : [p1];
      for (const project of owners) {
        const response = await api(project, "PUT", `/api/customers/${id}`, {
          email: `${id}@example.test`,
          attributes: { plan: "trial" },
        });
        expect(response.status).toBe(200);
      }
      return id;
    }

    /** A key on REST or MCP, or a session on REST that selects its project with the header. */
    type CallerSurface = Surface | "session" | "grant";

    /** Calls an action as the other project, on the surface under test. */
    type Call = (name: string, input?: Record<string, unknown>) => Promise<ActionResult>;
    type Case = (call: Call, other: TestProject, surface: CallerSurface) => Promise<void>;

    /** One case per `api` action; each runs on REST and on MCP. */
    const apiCases: Record<string, Case> = {
      "audiences.create": async (call, other, surface) => {
        const input = {
          name: "Region " + surface + " " + other.projectId,
          idempotencyKey: "region-" + surface + "-" + other.projectId,
          condition: { attribute: "location", operator: "equals", value: "japan" },
        };
        const owner = await api(p1, "POST", "/api/audiences", input);
        const second = await call("audiences.create", input);
        expect(second).toMatchObject({ ok: true });
        expect(second.body.id).not.toEqual(owner.body.id);
      },
      "audiences.get": async (call) => {
        const owner = await api(p1, "POST", "/api/audiences", {
          name: "Owner only",
          idempotencyKey: "owner-only",
          condition: { attribute: "location", operator: "exists" },
        });
        expect(await call("audiences.get", { id: owner.body.id })).toMatchObject(notFound);
      },
      "audiences.list": async (call) => {
        const list = await call("audiences.list", { limit: 100 });
        expect(list.ok).toBe(true);
        expect(list.body.audiences).not.toContainEqual(
          expect.objectContaining({ name: "Owner only" }),
        );
      },
      "audiences.preview": async (call) => {
        const owner = await api(p1, "POST", "/api/audiences", {
          name: "Owner only",
          idempotencyKey: "owner-only",
          condition: { attribute: "location", operator: "exists" },
        });
        expect(
          await call("audiences.preview", { recipients: { inAudience: owner.body.id } }),
        ).toMatchObject(notFound);
      },
      "emails.preview": async (call, other, surface) => {
        const content = { subject: "Preview", body: "{{ customer.email }} {{ event.value }}" };
        expect(
          await call("emails.preview", { content, customerId: "owner-read-only" }),
        ).toMatchObject(notFound);
        const customerId = await sharedCustomerId("preview", surface, other, true);
        const event = await api(p1, "POST", "/api/events", {
          customerId,
          name: "preview-source",
          properties: { value: "owner only" },
        });
        expect(event.body.eventId).toEqual(expect.any(String));
        expect(
          await call("emails.preview", { content, customerId, eventId: event.body.eventId }),
        ).toMatchObject(notFound);
      },
      "customers.get": async (call) => {
        expect(await call("customers.get", { id: "owner-read-only" })).toMatchObject(notFound);
      },
      "customers.getByEmail": async (call) => {
        const email = "owner-only@example.test";
        const own = await api(p1, "POST", "/api/customers/by-email", { email });
        expect(own.body).toMatchObject({ id: "owner-only", email });
        expect(await call("customers.getByEmail", { email })).toMatchObject(notFound);
      },
      "customers.list": async (call) => {
        const own = await api(p1, "GET", "/api/customers?limit=100");
        const ownIds = (own.body.customers as Array<{ id: string }>).map((c) => c.id);
        expect(ownIds).toEqual(expect.arrayContaining(["owner-only", "owner-read-only"]));
        for (const input of [
          { limit: 100 },
          { limit: 100, cursor: cursorBeforeEverything("customers") },
        ]) {
          const listed = await call("customers.list", input);
          expect(listed.ok).toBe(true);
          const ids = (listed.body.customers as Array<{ id: string }>).map((c) => c.id);
          expect(ids).not.toContain("owner-only");
          expect(ids).not.toContain("owner-read-only");
        }
      },
      "customers.upsert": async (call, other, surface) => {
        // The same external ID in another project is another customer.
        const id = await sharedCustomerId("upsert", surface, other);
        const intruder = { id, email: "intruder@example.test", attributes: { plan: "x" } };
        expect(await call("customers.upsert", intruder)).toMatchObject({
          ok: true,
          body: intruder,
        });
        const own = await api(p1, "GET", `/api/customers/${id}`);
        expect(own.body).toMatchObject({
          email: `${id}@example.test`,
          attributes: { plan: "trial" },
        });
      },
      "customers.unsubscribe": async (call, other, surface) => {
        const id = await sharedCustomerId("unsubscribe", surface, other, true);
        expect(await call("customers.unsubscribe", { id })).toMatchObject({
          ok: true,
          body: { id, unsubscribed: true },
        });
        expect((await api(p1, "GET", `/api/customers/${id}`)).body.unsubscribed).toBe(false);
      },
      "events.track": async (call, other, surface) => {
        // A signup for a customer ID p1 also has, sent with another project's key, must not start p1's workflow.
        const id = await sharedCustomerId("track", surface, other, true);
        expect(await call("events.track", { customerId: id, name: "signup" })).toMatchObject({
          ok: true,
          body: { eventId: expect.any(String), duplicate: false },
        });
        await passTime(p1, DAY_MS + 1_000);
        expect(await messagesOf(p1, id)).toEqual([]);
      },
      "events.list": async (call) => {
        const own = await api(p1, "GET", "/api/events?customerId=owner-only");
        expect(own.body.events).toEqual([expect.objectContaining({ customerId: "owner-only" })]);
        for (const input of [
          { limit: 100 },
          { customerId: "owner-only" },
          { limit: 100, cursor: cursorBeforeEverything("events") },
        ]) {
          const listed = await call("events.list", input);
          expect(listed.ok).toBe(true);
          const ids = (listed.body.events as Array<{ id: string }>).map((e) => e.id);
          expect(ids).not.toContain(own.body.events[0].id);
        }
      },
      "changes.list": async (call) => {
        const own = await api(p1, "GET", "/api/changes?limit=100");
        // p1's key changes are in the control plane, which only an admin's session reads.
        const ownKeys = await callActionAsUser(adminOfA, p1.projectId, "changes.list", {
          limit: 100,
        });
        const keyChanges = (ownKeys.body.changes as Array<{ id: string; kind: string }>).filter(
          (c) => c.kind.startsWith("api_key_"),
        );
        expect(keyChanges.length).toBeGreaterThan(0);
        const ownIds = [...(own.body.changes as Array<{ id: string }>), ...keyChanges].map(
          (c) => c.id,
        );
        expect(ownIds.length).toBeGreaterThan(keyChanges.length);
        for (const input of [
          { limit: 100 },
          { limit: 100, cursor: cursorBeforeEverything("changes") },
        ]) {
          const listed = await call("changes.list", input);
          expect(listed.ok).toBe(true);
          const ids = (listed.body.changes as Array<{ id: string }>).map((c) => c.id);
          for (const id of ownIds) expect(ids).not.toContain(id);
        }
      },
      "workflows.upsert": async (call) => {
        // A precondition on p1's workflow is checked against the caller's project, where it does not exist.
        expect(
          await call("workflows.upsert", {
            id: "owner-draft",
            ...p1Draft,
            expectedLatestVersion: 1,
          }),
        ).toMatchObject({ ok: false, body: { error: { code: "conflict", latestVersion: 0 } } });
        const hijack = await call("workflows.upsert", {
          id: "trial-welcome",
          name: "Hijacked",
          definition: {
            trigger: { type: "event", event: "signup" },
            steps: [{ id: "end", type: "exit" }],
          },
        });
        expect(hijack).toMatchObject({ ok: true, body: { name: "Hijacked" } });
        // p1's workflow keeps its name, version, and definition.
        const own = await activate(p1, "trial-welcome");
        expect(own.body).toMatchObject({
          name: signupWorkflow.name,
          latestVersion: 1,
          definition: signupWorkflow.definition,
        });
      },
      "workflows.cancelSchedule": async (call) => {
        expect(
          await call("workflows.cancelSchedule", { id: "owner-draft", version: 1 }),
        ).toMatchObject(notFound);
      },
      "workflows.activate": async (call) => {
        expect(await call("workflows.activate", { id: "owner-draft" })).toMatchObject(notFound);
        const own = await api(p1, "PUT", "/api/workflows/owner-draft", p1Draft);
        expect(own.body).toMatchObject({ status: "draft", activationEpoch: 0, latestVersion: 1 });
      },
      // The same workflow ID in the caller's project is another workflow: pausing it there leaves p1's
      // unpaused (ADR 0044).
      "workflows.pause": async (call, other, surface) => {
        expect(await call("workflows.pause", { id: "owner-draft" })).toMatchObject(notFound);
        const id = `pause-${surface}-${other.projectId}`;
        expect((await api(p1, "PUT", `/api/workflows/${id}`, p1Draft)).status).toBe(200);
        expect((await call("workflows.upsert", { id, ...p1Draft })).ok).toBe(true);
        expect(await call("workflows.pause", { id })).toMatchObject({
          ok: true,
          body: { id, paused: { at: expect.any(Number) } },
        });
        for (const own of ["owner-draft", id]) {
          expect((await api(p1, "GET", `/api/workflows/${own}`)).body.paused).toBeNull();
        }
      },
      // Resuming the same workflow ID in the caller's project leaves p1's paused.
      "workflows.resume": async (call, other, surface) => {
        expect(await call("workflows.resume", { id: "owner-draft" })).toMatchObject(notFound);
        const id = `resume-${surface}-${other.projectId}`;
        expect((await api(p1, "PUT", `/api/workflows/${id}`, p1Draft)).status).toBe(200);
        expect((await api(p1, "POST", `/api/workflows/${id}/pause`)).status).toBe(200);
        expect((await call("workflows.upsert", { id, ...p1Draft })).ok).toBe(true);
        expect((await call("workflows.pause", { id })).ok).toBe(true);
        expect(await call("workflows.resume", { id })).toMatchObject({
          ok: true,
          body: { status: "done", result: { id, paused: null } },
        });
        expect((await api(p1, "GET", `/api/workflows/${id}`)).body.paused).not.toBeNull();
      },
      "workflows.search": async (call) => {
        const result = await call("workflows.search", { query: "owner" });
        expect(result.ok).toBe(true);
        const ids = (result.body.workflows as { id: string }[]).map((w) => w.id);
        expect(ids).not.toContain("owner-draft");
        expect(ids).not.toContain("owner-pending");
      },
      "workflows.listScheduleFailures": async (call) => {
        const result = await call("workflows.listScheduleFailures");
        expect(result.ok).toBe(true);
        expect(result.body.failures).not.toContainEqual(
          expect.objectContaining({ workflowId: "owner-missed" }),
        );
      },
      "workflows.list": async (call) => {
        const listed = await call("workflows.list");
        expect(listed.ok).toBe(true);
        const ids = (listed.body.workflows as Array<{ id: string }>).map((w) => w.id);
        expect(ids).not.toContain("owner-draft");
        expect(ids).not.toContain("owner-pending");
      },
      "workflows.get": async (call) => {
        expect(await call("workflows.get", { id: "owner-draft" })).toMatchObject(notFound);
      },
      // Another project's workflow is not found, and its tracking stays as it was (ADR 0046).
      "workflows.setTracking": async (call) => {
        const off = { id: "owner-draft", opens: false, clicks: false };
        expect(await call("workflows.setTracking", off)).toMatchObject(notFound);
        const own = await api(p1, "GET", "/api/workflows/owner-draft");
        expect(own.body.tracking).toEqual({ opens: true, clicks: true });
      },
      "workflows.listVersions": async (call) => {
        expect(await call("workflows.listVersions", { id: "owner-draft" })).toMatchObject(notFound);
      },
      "workflows.getVersion": async (call) => {
        expect(await call("workflows.getVersion", { id: "owner-draft", version: 1 })).toMatchObject(
          notFound,
        );
      },
      "sendApprovals.get": async (call) => {
        expect(await call("sendApprovals.get", { id: p1Approval.id })).toMatchObject(notFound);
      },
      "messages.list": async (call) => {
        const own = await api(p1, "GET", "/api/messages?workflowId=trial-welcome&stepId=welcome");
        expect(own.body.messages).toEqual([expect.objectContaining({ id: p1Message.id })]);
        // Every index of the list, a filter checked row by row, and a cursor before p1's message.
        for (const input of [
          { limit: 100 },
          { customerId: "owner-only" },
          { workflowId: "trial-welcome" },
          { workflowId: "trial-welcome", stepId: "welcome", version: 1 },
          { state: "accepted" },
          { limit: 100, cursor: cursorBeforeEverything("messages") },
        ]) {
          const listed = await call("messages.list", input);
          expect(listed.ok).toBe(true);
          const ids = (listed.body.messages as Array<{ id: string }>).map((m) => m.id);
          expect(ids).not.toContain(p1Message.id);
        }
        // p1's customer, alone, with its workflow, or in a period, lists nothing in another project.
        for (const input of [
          { customerId: p1Message.customerId },
          { customerId: p1Message.customerId, workflowId: "trial-welcome" },
          { customerId: p1Message.customerId, from: 0, to: MAX_REPORT_INSTANT },
        ]) {
          expect(await call("messages.list", input)).toEqual({
            ok: true,
            body: { messages: [], nextCursor: null },
          });
        }
      },
      "runs.list": async (call) => {
        const own = await api(p1, "GET", "/api/runs?customerId=owner-only");
        const owned = (own.body.runs as Array<{ id: string; workflowId: string }>).map((r) => r.id);
        expect(owned).toContain(p1Message.runId);
        // Every order of the list, filters checked row by row, and a cursor before p1's runs.
        for (const input of [
          { customerId: "owner-only" },
          { customerId: "owner-only", workflowId: "trial-welcome", status: "waiting" },
          { workflowId: "trial-welcome" },
          { workflowId: "trial-welcome", status: "waiting" },
          { workflowId: "trial-welcome", status: "completed" },
          { workflowId: "trial-welcome", limit: 100, cursor: cursorBeforeEverything("runs") },
          { customerId: "owner-only", cursor: cursorBeforeEverything("runs") },
        ]) {
          expect(await call("runs.list", input)).toEqual({
            ok: true,
            body: { runs: [], nextCursor: null },
          });
        }
      },
      "messages.get": async (call) => {
        expect(await call("messages.get", { id: p1Message.id })).toMatchObject(notFound);
      },
      "metrics.get": async (call) => {
        expect(await call("metrics.get")).toMatchObject({
          ok: true,
          body: { billableEmails: 0, delivered: 0 },
        });
        // A report over all time, by workflow, counts none of the owner's messages.
        expect(
          await call("metrics.get", { from: 0, to: MAX_REPORT_INSTANT, groupBy: "workflow" }),
        ).toMatchObject({ ok: true, body: { report: { total: { messages: 0 }, groups: [] } } });
      },
      "metrics.workflow": async (call) => {
        // p1's workflow, over a period holding its run. The caller has no such workflow, or only its
        // own (the workflows.upsert case may create one first, with no runs): either way, none of
        // p1's runs are counted.
        const period = { from: clock.now() - 30 * DAY_MS, to: clock.now() + DAY_MS };
        const answer = await call("metrics.workflow", { id: "trial-welcome", ...period });
        if (answer.ok) expect(answer.body).toMatchObject({ versions: [] });
        else expect(answer).toMatchObject(notFound);
      },
      // Session-only (ADR 0041): a project key reaches none of them; workspaces.test.ts runs the
      // session cases, with a user who is a member of one workspace only.
      "workspaces.create": async (call) => {
        expect(await call("workspaces.create", { name: "By key" })).toMatchObject(forbidden);
      },
      "workspaces.list": async (call) => {
        expect(await call("workspaces.list")).toMatchObject(forbidden);
      },
      "workspaces.get": async (call) => {
        expect(await call("workspaces.get")).toMatchObject(forbidden);
      },
      // members.test.ts runs the session cases.
      "members.list": async (call) => {
        expect(await call("members.list")).toMatchObject(forbidden);
      },
      "members.add": async (call) => {
        const input = { email: "intruder@example.test", role: "admin" };
        expect(await call("members.add", input)).toMatchObject(forbidden);
      },
      "members.setRole": async (call) => {
        expect(await call("members.setRole", { userId: "usr_any", role: "admin" })).toMatchObject(
          forbidden,
        );
      },
      "members.remove": async (call) => {
        expect(await call("members.remove", { userId: "usr_any" })).toMatchObject(forbidden);
      },
      // invitations.test.ts runs the session cases.
      "invitations.create": async (call) => {
        const input = { email: "intruder@example.test", role: "admin" };
        expect(await call("invitations.create", input)).toMatchObject(forbidden);
      },
      "invitations.list": async (call) => {
        expect(await call("invitations.list")).toMatchObject(forbidden);
      },
      "invitations.revoke": async (call) => {
        expect(await call("invitations.revoke", { invitationId: "inv_any" })).toMatchObject(
          forbidden,
        );
      },
      "invitations.accept": async (call) => {
        expect(await call("invitations.accept", { token: "cl_inv_any" })).toMatchObject(forbidden);
      },
      // workspaces.test.ts runs the session cases.
      "workspaces.setSendApproval": async (call) => {
        for (const required of [true, false]) {
          expect(await call("workspaces.setSendApproval", { required })).toMatchObject(forbidden);
        }
      },
      // credits.test.ts runs the session case.
      "credits.checkout": async (call) => {
        expect(await call("credits.checkout", { packs: 1 })).toMatchObject(forbidden);
      },
      // organization-billing.test.ts runs the session cases, an admin of another organization included.
      "organizations.list": async (call) => {
        expect(await call("organizations.list")).toMatchObject(forbidden);
      },
      "organizations.rename": async (call) => {
        expect(await call("organizations.rename", { name: "Taken" })).toMatchObject(forbidden);
      },
      "billing.get": async (call) => {
        expect(await call("billing.get")).toMatchObject(forbidden);
      },
      "billing.history": async (call) => {
        expect(await call("billing.history")).toMatchObject(forbidden);
      },
      "billing.plans": async (call) => {
        expect(await call("billing.plans")).toMatchObject(forbidden);
      },
      "billing.checkout": async (call) => {
        expect(
          await call("billing.checkout", { emailsPerMonth: 20_000, interval: "month" }),
        ).toMatchObject(forbidden);
      },
      "billing.previewUpgrade": async (call) => {
        expect(await call("billing.previewUpgrade", { emailsPerMonth: 50_000 })).toMatchObject(
          forbidden,
        );
      },
      "billing.confirmUpgrade": async (call) => {
        expect(await call("billing.confirmUpgrade", { quoteId: "quo_any" })).toMatchObject(
          forbidden,
        );
      },
      "billing.schedulePlanChange": async (call) => {
        expect(
          await call("billing.schedulePlanChange", { emailsPerMonth: 10_000, interval: "month" }),
        ).toMatchObject(forbidden);
      },
      "billing.cancelPlanChange": async (call) => {
        expect(await call("billing.cancelPlanChange")).toMatchObject(forbidden);
      },
      "billing.portal": async (call) => {
        expect(await call("billing.portal")).toMatchObject(forbidden);
      },
      // projects.test.ts runs the session cases.
      "projects.create": async (call) => {
        expect(await call("projects.create", {})).toMatchObject(forbidden);
      },
      "projects.list": async (call) => {
        expect(await call("projects.list")).toMatchObject(forbidden);
      },
      // The caller reads its own project's tracking, never p1's (ADR 0046).
      "projects.getTracking": async (call, other) => {
        expect(await call("projects.getTracking")).toEqual({
          ok: true,
          body: { projectId: other.projectId, tracking: { opens: true, clicks: true } },
        });
      },
      // The caller changes its own project's tracking, never p1's (ADR 0046).
      "projects.setTracking": async (call, other) => {
        const off = { opens: false, clicks: false };
        expect(await call("projects.setTracking", off)).toEqual({
          ok: true,
          body: { projectId: other.projectId, tracking: off },
        });
        const listed = await asUser(adminOfA, "GET", "/api/workspace/projects", {
          workspace: p1.workspaceId,
        });
        const projects = listed.body.projects as Array<{ id: string; tracking: unknown }>;
        expect(projects.find((p) => p.id === p1.projectId)?.tracking).toEqual({
          opens: true,
          clicks: true,
        });
        const on = { opens: true, clicks: true };
        expect((await call("projects.setTracking", on)).ok).toBe(true);
      },
      // The caller reads, pauses, and resumes its own project's sending, never p1's (ADR 0044).
      "sending.get": async (call, other) => {
        expect(await call("sending.get")).toMatchObject({
          ok: true,
          body: { projectId: other.projectId, paused: null },
        });
      },
      "sending.pause": async (call, other) => {
        expect(await call("sending.pause")).toMatchObject({
          ok: true,
          body: { projectId: other.projectId, paused: { at: expect.any(Number) } },
        });
        expect((await api(p1, "GET", "/api/project/sending")).body.paused).toBeNull();
        expect((await call("sending.resume")).ok).toBe(true);
      },
      "sending.resume": async (call, other) => {
        expect((await api(p1, "POST", "/api/project/sending/pause")).status).toBe(200);
        expect((await call("sending.pause")).ok).toBe(true);
        expect(await call("sending.resume")).toMatchObject({
          ok: true,
          body: { status: "done", result: { projectId: other.projectId, paused: null } },
        });
        expect((await api(p1, "GET", "/api/project/sending")).body.paused).not.toBeNull();
        expect((await api(p1, "POST", "/api/project/sending/resume")).status).toBe(200);
      },
      // api-keys.test.ts runs the rest of the session cases. A session here is an
      // admin of the other project, so it reaches that project's keys, never p1's.
      "apiKeys.create": async (call, _other, surface) => {
        const created = await call("apiKeys.create", {});
        if (surface !== "session") return void expect(created).toMatchObject(forbidden);
        expect(created.ok).toBe(true);
        const key = { apiKey: (created.body as { secret: string }).secret };
        expect((await api(key, "GET", "/api/customers/owner-read-only")).status).toBe(404);
      },
      "apiKeys.list": async (call, _other, surface) => {
        const listed = await call("apiKeys.list");
        if (surface !== "session") return void expect(listed).toMatchObject(forbidden);
        expect(listed.ok).toBe(true);
        expect(JSON.stringify(listed.body)).not.toContain(p1.keyId);
      },
      "apiKeys.revoke": async (call, _other, surface) => {
        const revoked = await call("apiKeys.revoke", { id: p1.keyId });
        expect(revoked).toMatchObject(surface === "session" ? notFound : forbidden);
      },
      // Session-only actor actions (ADR 0051); grant-management.test.ts runs the session cases, where
      // a user sees and revokes only their own grants. A key and a grant reach neither, and a grant's
      // refused revocation of itself leaves it working.
      "grants.list": async (call) => {
        expect(await call("grants.list")).toMatchObject(forbidden);
      },
      "grants.revoke": async (call) => {
        expect(await call("grants.revoke", { id: grantOnP2.grantId })).toMatchObject(forbidden);
        expect((await mcp(grantOnP2, "tools/list")).status).toBe(200);
      },
      // Sending domains belong to the workspace (ADR 0039): another project of workspace A reads p1's
      // with its key or grant, a project of another workspace never sees it, and a key writes none.
      // The writes run with provisioning on, so they reach the lookup: another workspace's grant gets
      // not_found, and p1's domain stays as it was. Workspace A's own admin grant may write it, which
      // sending-domain-actions.test.ts covers; here it only adds it again, which returns it unchanged.
      "sendingDomains.list": async (call, other) => {
        const listed = await call("sendingDomains.list");
        expect(listed.ok).toBe(true);
        const shared = other.workspaceId === p1.workspaceId;
        expect(JSON.stringify(listed.body).includes(p1Domain.id)).toBe(shared);
      },
      "sendingDomains.get": async (call, other) => {
        const got = await call("sendingDomains.get", { domainId: p1Domain.id });
        if (other.workspaceId === p1.workspaceId) {
          expect(got).toMatchObject({
            ok: true,
            body: { id: p1Domain.id, domain: p1Domain.domain },
          });
        } else {
          expect(got).toMatchObject(notFound);
        }
      },
      "sendingDomains.add": async (call, other, surface) => {
        harness.settings.override({ PROVIDER_PROVISIONING: "fake" });
        const added = await call("sendingDomains.add", { domain: p1Domain.domain });
        if (surface !== "grant") expect(added).toMatchObject(forbidden);
        else if (other.workspaceId === p1.workspaceId) {
          expect(added).toMatchObject({ ok: true, body: { id: p1Domain.id } });
        } else {
          // The claim is installation-wide: another workspace's add gets a row of its own, which
          // holds nothing until it proves ownership, and never p1's.
          expect(added.ok).toBe(true);
          expect(added.body.id).not.toBe(p1Domain.id);
        }
        await expectOwnerDomainUnchanged();
      },
      "sendingDomains.verify": async (call, other, surface) => {
        harness.settings.override({ PROVIDER_PROVISIONING: "fake" });
        const verified = await call("sendingDomains.verify", { domainId: p1Domain.id });
        if (surface !== "grant") expect(verified).toMatchObject(forbidden);
        else if (other.workspaceId === p1.workspaceId) expect(verified.ok).toBe(true);
        else expect(verified).toMatchObject(notFound);
        await expectOwnerDomainUnchanged();
      },
      "sendingDomains.remove": async (call, other, surface) => {
        harness.settings.override({ PROVIDER_PROVISIONING: "fake" });
        if (surface === "grant" && other.workspaceId === p1.workspaceId) return;
        const removed = await call("sendingDomains.remove", { domainId: p1Domain.id });
        expect(removed).toMatchObject(surface === "grant" ? notFound : forbidden);
        await expectOwnerDomainUnchanged();
      },
      // Another project's whk_ ID is not found on every action, and p1's endpoint stays as it was (ADR 0059).
      "webhookEndpoints.create": async (call) => {
        const created = await call("webhookEndpoints.create", {
          name: "Other endpoint",
          url: "https://other-hooks.example.test/in",
        });
        expect(created.ok).toBe(true);
        const id = (created.body as { endpoint: { id: string } }).endpoint.id;
        expect((await api(p1, "GET", `/api/webhook-endpoints/${id}`)).status).toBe(404);
        expect((await call("webhookEndpoints.delete", { id })).ok).toBe(true);
        await expectOwnerEndpointUnchanged();
      },
      "webhookEndpoints.list": async (call) => {
        const listed = await call("webhookEndpoints.list");
        expect(listed.ok).toBe(true);
        expect(JSON.stringify(listed.body)).not.toContain(p1Endpoint.id);
        expect(JSON.stringify(listed.body)).not.toContain("owner-hooks");
      },
      "webhookEndpoints.get": async (call) => {
        expect(await call("webhookEndpoints.get", { id: p1Endpoint.id })).toMatchObject(notFound);
      },
      "webhookEndpoints.update": async (call) => {
        const update = {
          id: p1Endpoint.id,
          url: "https://attacker.example.test/in",
          enabled: false,
        };
        expect(await call("webhookEndpoints.update", update)).toMatchObject(notFound);
        await expectOwnerEndpointUnchanged();
      },
      "webhookEndpoints.delete": async (call) => {
        expect(await call("webhookEndpoints.delete", { id: p1Endpoint.id })).toMatchObject(
          notFound,
        );
        await expectOwnerEndpointUnchanged();
      },
      "webhookEndpoints.rotateSecret": async (call) => {
        const rotated = await call("webhookEndpoints.rotateSecret", { id: p1Endpoint.id });
        expect(rotated).toMatchObject(notFound);
        await expectOwnerEndpointUnchanged();
      },
      "webhookEndpoints.test": async (call) => {
        const sentBefore = harness.recorders.outboundRequests().length;
        expect(await call("webhookEndpoints.test", { id: p1Endpoint.id })).toMatchObject(notFound);
        // Nothing goes to p1's endpoint.
        expect(harness.recorders.outboundRequests()).toHaveLength(sentBefore);
        await expectOwnerEndpointUnchanged();
      },
    };

    /**
     * The twins of the not-applicable cases (ADR 0079, decision 27), which every root runs, so
     * they are checked where their cases also run. Where domains are set up by hand, the
     * default, `sendingDomains.add`, `verify`, and `remove` answer a grant
     * `provisioning_unavailable` before any lookup, refuse a key and a session as without the
     * capability, and leave p1's domain as it was.
     */
    const twins: Record<string, Case> = Object.fromEntries(
      notApplicableWithout["fake-provider-provisioning"].map((name): [string, Case] => [
        name,
        async (call, _other, surface) => {
          harness.settings.override({ PROVIDER_PROVISIONING: "manual" });
          const input =
            name === "sendingDomains.add" ? { domain: p1Domain.domain } : { domainId: p1Domain.id };
          expect(await call(name, input)).toMatchObject(
            surface === "grant"
              ? { ok: false, body: { error: { code: "provisioning_unavailable" } } }
              : forbidden,
          );
          await expectOwnerDomainUnchanged();
        },
      ]),
    );

    /** The api cases this root runs: every case it can, and every twin. */
    const runnableCases = [
      ...Object.entries(apiCases)
        .filter(([name]) => !notApplicable.has(name))
        .map(([name, check]) => ({ name, title: name, check })),
      ...Object.entries(twins).map(([name, check]) => ({
        name,
        title: `${name} with manual provisioning`,
        check,
      })),
    ];

    async function expectOwnerEndpointUnchanged(): Promise<void> {
      const own = await api(p1, "GET", `/api/webhook-endpoints/${p1Endpoint.id}`);
      expect(own).toMatchObject({ status: 200, body: p1Endpoint });
    }

    /** `endpoint` actions are HTTP-only, so they have no MCP case. */
    const endpointCases: Record<string, (other: TestProject) => Promise<void>> = {
      "providerEvents.receive": async (other) => {
        // Events tagged with another project but carrying p1's message ID are dropped, never written.
        const tags = {
          projectId: other.projectId,
          messageId: p1Message.id as string,
          attemptId: p1Message.attemptId as string,
        };
        const webhook = await harness.fakeProvider.webhook([{ type: "complaint", tags }]);
        expect((await postFakeWebhook(webhook)).body).toEqual({
          applied: 0,
          duplicates: 0,
          unmatched: 1,
        });
      },
      "paymentEvents.receive": async () => {
        // This installation sells no credits: no processor's webhook exists, whatever it names.
        for (const processor of ["stripe", "fake"]) {
          expect(
            await postJson(`/payment-events/${processor}`, { workspaceId: p1.workspaceId }),
          ).toEqual({
            status: 404,
            body: { error: { code: "not_found", message: "unknown payment processor" } },
          });
        }
      },
      "sendApprovals.view": async (other) => {
        // p1's link ID and secret, sent under another project, never show p1's approval.
        const { path, body } = approvalView(p1Approval.link);
        const crossed = path.replace(
          `/approvals/${p1.projectId}/`,
          `/approvals/${other.projectId}/`,
        );
        expect(await postJson(crossed, body)).toEqual({
          status: 404,
          body: { error: { code: "not_found", message: "approval link not found" } },
        });
        // A project the control plane does not know never reaches a project store.
        const unknown = `prj_unknown_${other.projectId}`;
        const toUnknown = path.replace(`/approvals/${p1.projectId}/`, `/approvals/${unknown}/`);
        expect((await postJson(toUnknown, body)).status).toBe(404);
        expect(await harness.hasProjectStore(unknown)).toBe(false);
      },
      "sendApprovals.decide": async (other) => {
        // p1's link ID and secret, sent under another project, never find p1's approval.
        const { path, body } = approvalDecision(p1Approval.link);
        const crossed = path.replace(
          `/approvals/${p1.projectId}/`,
          `/approvals/${other.projectId}/`,
        );
        expect(await postJson(crossed, body)).toMatchObject({
          status: 404,
          body: { error: { code: "not_found" } },
        });
        // A project the control plane does not know never reaches a project store.
        const unknown = `prj_unknown_${other.projectId}`;
        const toUnknown = path.replace(`/approvals/${p1.projectId}/`, `/approvals/${unknown}/`);
        expect((await postJson(toUnknown, body)).status).toBe(404);
        expect(await harness.hasProjectStore(unknown)).toBe(false);
      },
      "customers.unsubscribeByLink": async (other) => {
        // p1's message ID and token, sent under another project, never find p1's message.
        const post = (path: string) =>
          harness.fetch(
            new Request(`https://api.test${path}`, {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: "List-Unsubscribe=One-Click",
            }),
          );
        const crossed = await post(
          p1UnsubscribePath.replace(`/u/${p1.projectId}/`, `/u/${other.projectId}/`),
        );
        expect(crossed.status).toBe(404);
        expect(await crossed.json()).toMatchObject({ error: { code: "not_found" } });
        // A project the control plane does not know never reaches a project store.
        const unknown = `prj_unknown_${other.projectId}`;
        expect(
          (await post(p1UnsubscribePath.replace(`/u/${p1.projectId}/`, `/u/${unknown}/`))).status,
        ).toBe(404);
        expect(await harness.hasProjectStore(unknown)).toBe(false);
        expect((await api(p1, "GET", "/api/customers/owner-only")).body.unsubscribed).toBe(false);
      },
    };

    it("covers every action in the registry", () => {
      expect([...Object.keys(apiCases), ...Object.keys(endpointCases)].sort()).toEqual(
        actions.map((a) => a.name).sort(),
      );
      expect(Object.keys(endpointCases).sort()).toEqual(
        actions
          .filter((a) => a.kind === "endpoint")
          .map((a) => a.name)
          .sort(),
      );
    });

    it("covers every MCP tool the server lists", async () => {
      const listed = await mcp(p1, "tools/list");
      const tools = (listed.body.result.tools as Array<{ name: string }>).map((t) => t.name);
      const covered = actions.filter((a) => a.name in apiCases).map(mcpToolName);
      expect(tools.sort()).toEqual(covered.sort());
    });

    for (const surface of ["rest", "mcp"] as const) {
      for (const { title, check } of runnableCases) {
        for (const [label, other] of [
          ["another project in the same workspace", () => p2],
          ["a project in another workspace", () => p3],
        ] as const) {
          it(`${surface} ${title}: ${label}`, () => {
            const project = other();
            return check(
              (action, input) => callAction(surface, project, action, input),
              project,
              surface,
            );
          });
        }
      }
    }

    // Session-only actions refuse a key in the cases above; workspaces.test.ts and
    // members.test.ts run their session cases.
    const projectActions = apiActions.filter((a) => a.target === "project");
    for (const { name, title, check } of runnableCases) {
      if (!projectActions.some((a) => a.name === name)) continue;
      for (const [label, other, user] of [
        ["another project in the same workspace", () => p2, () => adminOfA],
        ["a project in another workspace", () => p3, () => adminOfB],
      ] as const) {
        it(`session ${title}: ${label}`, () => {
          const project = other();
          return check(
            (action, input) => callActionAsUser(user(), project.projectId, action, input),
            project,
            "session",
          );
        });
      }
    }

    // A grant acts on MCP only, as its user on its one project (ADR 0051): every `any` action
    // sees what a key sees, and every `user`-only action answers forbidden.
    for (const { title, check } of runnableCases) {
      for (const [label, other, holder] of [
        ["another project in the same workspace", () => p2, () => grantOnP2],
        ["a project in another workspace", () => p3, () => grantOnP3],
      ] as const) {
        it(`grant ${title}: ${label}`, () => {
          const grant = holder();
          return check(
            (action, input) => callAction("mcp", grant, action, input),
            other(),
            "grant",
          );
        });
      }
    }

    const projectNotFound = {
      ok: false,
      body: { error: { code: "not_found", message: "project not found" } },
    };

    // Only `any` actions admit a grant; the session-only ones (apiKeys.*) answer forbidden above.
    for (const action of projectActions.filter((a) => a.principal === "any")) {
      const input = pathInput(action.path);
      it(`grant ${action.name}: a tenant header naming another project or workspace`, async () => {
        for (const headers of [
          { [PROJECT_HEADER]: p1.projectId } as Record<string, string>,
          { [PROJECT_HEADER]: p3.projectId },
          { [WORKSPACE_HEADER]: p3.workspaceId },
        ]) {
          const result = await callTool(grantOnP2, mcpToolName(action), input, headers);
          expect(result, JSON.stringify(headers)).toEqual(projectNotFound);
        }
      });
    }
    for (const action of projectActions) {
      // Each input is valid enough for the route; the project is resolved before the input is read.
      const input = pathInput(action.path);
      it(`session ${action.name}: a project of a workspace the user is not a member of`, async () => {
        for (const project of [p1, p2]) {
          const result = await callActionAsUser(adminOfB, project.projectId, action.name, input);
          expect(result, project.projectId).toEqual(projectNotFound);
        }
        const unknown = await callActionAsUser(adminOfB, "prj_unknown", action.name, input);
        expect(unknown).toEqual(projectNotFound);
      });
    }

    for (const [name, check] of Object.entries(endpointCases)) {
      it(`${name}: another project in the same workspace`, () => check(p2));
      it(`${name}: a project in another workspace`, () => check(p3));
    }

    it("leaves the owner's data unchanged after all attempts", async () => {
      expect((await api(p1, "GET", "/api/metrics")).body).toEqual({
        billableEmails: 1,
        delivered: 1,
        bounced: 0,
        complained: 0,
        timezone: "UTC",
        report: null,
      });
      expect(await messagesOf(p1, "owner-only")).toEqual([p1Message]);
      // Undecided: other cases move the clock, so it may read as expired by now.
      expect((await api(p1, "GET", `/api/send-approvals/${p1Approval.id}`)).body).toMatchObject({
        decidedBy: null,
        decidedAt: null,
      });
    });

    it("rejects requests without a valid API key on REST and MCP", async () => {
      const forged = { apiKey: "cl_sk_not-a-real-key-000000" };
      expect((await api(forged, "GET", "/api/metrics")).status).toBe(401);
      expect((await harness.fetch(new Request("https://api.test/api/metrics"))).status).toBe(401);
      expect((await mcp(forged, "tools/list")).status).toBe(401);
      const unauthenticated = new Request("https://api.test/mcp", { method: "POST", body: "{}" });
      expect((await harness.fetch(unauthenticated)).status).toBe(401);
    });

    it("creates no grant on a project of a workspace the user is not a member of", async () => {
      for (const project of [p1, p2]) {
        await expect(grantFor(adminOfB, project, ["read"])).rejects.toThrow("not_found");
      }
      for (const project of [p1, p2]) {
        expect(await harness.hasGrant(adminOfB.userId, project.projectId)).toBe(false);
      }
    });

    it("lets a read-only MCP grant inspect an audience and refuses creation", async () => {
      const reviewer = await signInUser("audience-reviewer");
      await addMembership(p2.workspaceId, reviewer.userId, "member");
      const grant = await grantFor(reviewer, p2, ["read"]);
      const input = {
        name: "Grant audience",
        idempotencyKey: "grant-audience",
        condition: { attribute: "location", operator: "equals", value: "japan" },
      };
      const saved = await api(p2, "POST", "/api/audiences", input);
      expect(saved.status).toBe(200);
      expect(
        await callAction("mcp", grant, "audiences.preview", {
          recipients: { inAudience: saved.body.id },
        }),
      ).toMatchObject({ ok: true });
      expect(
        await callAction("mcp", grant, "audiences.create", {
          ...input,
          name: "Forbidden audience",
          idempotencyKey: "forbidden-audience",
        }),
      ).toMatchObject({ ok: false, body: { error: { code: "forbidden" } } });
    });

    it("refuses a grant whose user left its workspace, and a grant token on REST, with 401", async () => {
      const leaver = await signInUser("grant-leaver");
      await addMembership(p2.workspaceId, leaver.userId, "member");
      const grant = await grantFor(leaver, p2, ["read"]);
      expect((await mcp(grant, "tools/list")).status).toBe(200);
      const removed = await asUser(
        adminOfA,
        "POST",
        `/api/workspace/members/${leaver.userId}/remove`,
        {
          workspace: p2.workspaceId,
        },
      );
      expect(removed.status).toBe(200);
      const refused = await mcp(grant, "tools/list");
      expect(refused.status).toBe(401);
      expect((await api(grant, "GET", "/api/metrics")).status).toBe(401);
      expect((await api(grantOnP2, "GET", "/api/metrics")).status).toBe(401);
    });

    it("challenges a refused MCP request, naming the OAuth metadata only with MCP_OAUTH on", async () => {
      const challenge = async (headers: Record<string, string>) => {
        const response = await harness.fetch(
          new Request("https://api.test/mcp", {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          }),
        );
        expect(response.status).toBe(401);
        return response.headers.get("www-authenticate");
      };
      const oauth =
        'realm="customer-lite", resource_metadata="https://api.test/.well-known/oauth-protected-resource/mcp", scope="read write"';
      expect(await challenge({})).toBe(`Bearer ${oauth}`);
      expect(await challenge({ authorization: "Basic abc" })).toBe(`Bearer ${oauth}`);
      for (const token of ["cl_sk_not-a-real-key-000000", `cl_oat_${"x".repeat(43)}`]) {
        expect(await challenge({ authorization: `Bearer ${token}` })).toBe(
          `Bearer ${oauth}, error="invalid_token"`,
        );
      }
      harness.settings.override({ MCP_OAUTH: "false" });
      expect(await challenge({})).toBe('Bearer realm="customer-lite"');
      expect(await challenge({ authorization: "Basic abc" })).toBe('Bearer realm="customer-lite"');
      expect(await challenge({ authorization: "Bearer cl_sk_not-a-real-key-000000" })).toBe(
        'Bearer realm="customer-lite", error="invalid_token"',
      );
      // With MCP_OAUTH off, a grant's token is not a credential, and no metadata is served.
      expect((await mcp(grantOnP2, "tools/list")).status).toBe(401);
      for (const path of [
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server/api/auth",
      ]) {
        expect((await harness.fetch(new Request(`https://api.test${path}`))).status).toBe(404);
      }
    });
    end();
  });
}
