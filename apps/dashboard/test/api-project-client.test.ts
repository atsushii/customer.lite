// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createApiProjectClient } from "../src/project/api-project-client";
import { PROJECT_HEADER } from "../src/project-header";
import { WORKSPACE_HEADER } from "../src/workspace-header";
import { workspacesErrorCode } from "../src/workspaces/workspaces-client";

/** A client whose fetch records each request and answers `answer` with 200. */
function recording(answer: unknown) {
  const sent: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: unknown;
  }[] = [];
  const client = createApiProjectClient({
    fetch: async (input, init) => {
      sent.push({
        method: init?.method ?? "GET",
        path: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      return new Response(JSON.stringify(answer), { status: 200 });
    },
  });
  return { client, sent };
}

describe("the project actions on the API", () => {
  it("previews an email in the named project, with the content and the sample as given", async () => {
    const preview = { subject: "Hi Ada", text: "Hi Ada", html: null, variables: [], problems: [] };
    const { client, sent } = recording(preview);
    const input = {
      content: { subject: "Hi {{ customer.name }}", body: "Hi" },
      sample: { email: "ada@example.test", attributes: { name: "Ada" } },
    };
    expect(await client.previewEmail("prj_1", input)).toEqual(preview);
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/api/emails/preview",
        headers: { "content-type": "application/json", [PROJECT_HEADER]: "prj_1" },
        body: input,
      },
    ]);
  });

  it("throws the API's refusal of a preview, with its code", async () => {
    const client = createApiProjectClient({
      fetch: async () =>
        new Response(JSON.stringify({ error: { code: "not_found", message: "no customer" } }), {
          status: 404,
        }),
    });
    const refused = await client
      .previewEmail("prj_1", { content: { subject: "", body: "" }, customerId: "cus_x" })
      .catch((error: unknown) => error);
    expect(workspacesErrorCode(refused)).toBe("not_found");
  });

  it("names the project in the header of every workflow read, and no workspace", async () => {
    const { client, sent } = recording({ workflows: [], versions: [] });
    await client.listWorkflows("prj_1");
    await client.getWorkflow("prj_1", "wf/1");
    await client.listWorkflowVersions("prj_1", "wf/1");
    await client.getWorkflowVersion("prj_1", "wf/1", 3);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/workflows?limit=100",
      "GET /api/workflows/wf%2F1",
      "GET /api/workflows/wf%2F1/versions?limit=100",
      "GET /api/workflows/wf%2F1/versions/3",
    ]);
    for (const { headers } of sent) {
      expect(headers[PROJECT_HEADER]).toBe("prj_1");
      expect(headers[WORKSPACE_HEADER]).toBeUndefined();
    }
  });

  it("writes only the changed attributes in the named project", async () => {
    const attributes = { firstName: "Ada", seats: 3 };
    const answer = { id: "user/1", attributes };
    const { client, sent } = recording(answer);
    expect(await client.updateCustomerAttributes("prj_1", "user/1", attributes)).toEqual(answer);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: "PUT",
      path: "/api/customers/user%2F1",
      headers: { [PROJECT_HEADER]: "prj_1" },
      body: { attributes },
    });
    expect(sent[0]!.body).toEqual({ attributes });
  });

  it("looks a customer up by email in the body of a POST, never in the URL", async () => {
    const { client, sent } = recording({ id: "user_1" });
    await client.getCustomerByEmail("prj_1", "Ada@Example.test");
    expect(sent.map(({ method, path, body }) => [`${method} ${path}`, body])).toEqual([
      ["POST /api/customers/by-email", { email: "Ada@Example.test" }],
    ]);
    expect(sent[0]!.headers[PROJECT_HEADER]).toBe("prj_1");
  });

  it("names the project on every customer, event and message read, and sends the cursor", async () => {
    const { client, sent } = recording({
      customers: [],
      events: [],
      messages: [],
      nextCursor: null,
    });
    await client.listCustomers("prj_1");
    await client.listCustomers("prj_1", "00ab");
    await client.getCustomer("prj_1", "user/1");
    await client.listEvents("prj_1");
    await client.listEvents("prj_1", { customerId: "user/1", cursor: "00cd", limit: 1 });
    await client.getMessage("prj_1", "msg/1");
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/customers",
      "GET /api/customers?cursor=00ab",
      "GET /api/customers/user%2F1",
      "GET /api/events",
      "GET /api/events?customerId=user%2F1&limit=1&cursor=00cd",
      "GET /api/messages/msg%2F1",
    ]);
    for (const { headers } of sent) {
      expect(headers[PROJECT_HEADER]).toBe("prj_1");
      expect(headers[WORKSPACE_HEADER]).toBeUndefined();
    }
  });

  it("reads a customer's or a workflow's runs in the project, with the status and the cursor", async () => {
    const { client, sent } = recording({ runs: [], nextCursor: "00ef" });
    expect(await client.listRuns("prj_1", { customerId: "user/1" })).toEqual({
      items: [],
      nextCursor: "00ef",
    });
    await client.listRuns("prj_1", { workflowId: "welcome", status: "waiting", cursor: "00ef" });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/runs?customerId=user%2F1",
      "GET /api/runs?workflowId=welcome&status=waiting&cursor=00ef",
    ]);
    for (const { headers } of sent) expect(headers[PROJECT_HEADER]).toBe("prj_1");
  });

  it("names the project when it reads the sending totals", async () => {
    const totals = { billableEmails: 3, delivered: 2, bounced: 1, complained: 0 };
    const { client, sent } = recording(totals);
    expect(await client.getMetrics("prj_1")).toEqual(totals);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /api/metrics"]);
    expect(sent[0]!.headers[PROJECT_HEADER]).toBe("prj_1");
    expect(sent[0]!.headers[WORKSPACE_HEADER]).toBeUndefined();
  });

  it("reads and sets the tracking of the project it names", async () => {
    const tracking = { opens: false, clicks: true };
    const { client, sent } = recording({ projectId: "prj_1", tracking });
    expect(await client.getTracking("prj_1")).toEqual(tracking);
    expect(await client.setTracking("prj_1", tracking)).toEqual(tracking);
    expect(sent.map(({ method, path, body }) => [`${method} ${path}`, body])).toEqual([
      ["GET /api/project/tracking", undefined],
      ["PUT /api/project/tracking", tracking],
    ]);
    for (const { headers } of sent) {
      expect(headers[PROJECT_HEADER]).toBe("prj_1");
      expect(headers[WORKSPACE_HEADER]).toBeUndefined();
    }
  });

  it("reads the sending of the project it names", async () => {
    const sending = {
      projectId: "prj_1",
      paused: { at: 5, by: { kind: "user", id: "user-1" } },
      sendApprovalRequired: false,
    };
    const { client, sent } = recording(sending);
    expect(await client.getSending("prj_1")).toEqual(sending);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/project/sending",
    ]);
    expect(sent[0]!.headers[PROJECT_HEADER]).toBe("prj_1");
    expect(sent[0]!.headers[WORKSPACE_HEADER]).toBeUndefined();
  });

  it("sets the tracking of a workflow of the project it names", async () => {
    const tracking = { opens: true, clicks: false };
    const { client, sent } = recording({ workflowId: "wf_1", tracking });
    expect(await client.setWorkflowTracking("prj_1", "wf_1", tracking)).toEqual(tracking);
    expect(sent.map(({ method, path, body }) => [`${method} ${path}`, body])).toEqual([
      ["PUT /api/workflows/wf_1/tracking", tracking],
    ]);
    expect(sent[0]!.headers[PROJECT_HEADER]).toBe("prj_1");
  });

  it("reads the newest changes of the project it names, as many as it asks for", async () => {
    const page = { changes: [], nextCursor: null, workspaceChanges: "admin_only" };
    const { client, sent } = recording(page);
    expect(await client.listChanges("prj_1", 10)).toEqual(page);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/changes?limit=10",
    ]);
    expect(sent[0]!.headers[PROJECT_HEADER]).toBe("prj_1");
    expect(sent[0]!.headers[WORKSPACE_HEADER]).toBeUndefined();
  });

  it("asks for a period's figures in the query string", async () => {
    const { client, sent } = recording({ report: null });
    await client.getMetrics("prj_1", {
      from: 1000,
      to: 2000,
      timezone: "Europe/Berlin",
      interval: "day",
      workflowId: "wf/1",
    });
    expect(sent[0]!.path).toBe(
      "/api/metrics?from=1000&to=2000&timezone=Europe%2FBerlin&interval=day&workflowId=wf%2F1",
    );
  });

  it("lists the messages a query names, with each filter and the cursor in the query string", async () => {
    const { client, sent } = recording({ messages: [], nextCursor: "00aa" });
    expect(
      await client.listMessages("prj_1", {
        workflowId: "wf/1",
        engagement: "bounced",
        from: 1000,
        to: 2000,
        cursor: "00ff",
      }),
    ).toEqual({ items: [], nextCursor: "00aa" });
    expect(sent[0]!.path).toBe(
      "/api/messages?workflowId=wf%2F1&engagement=bounced&from=1000&to=2000&cursor=00ff",
    );
    expect(sent[0]!.headers[PROJECT_HEADER]).toBe("prj_1");
  });

  it("answers a page with its items and the next page's cursor", async () => {
    const customer = {
      id: "u1",
      email: null,
      attributes: {},
      unsubscribed: false,
      unsubscribedAt: null,
      createdAt: 0,
      updatedAt: 0,
    };
    const { client } = recording({ customers: [customer], nextCursor: "00ef" });
    expect(await client.listCustomers("prj_1")).toEqual({ items: [customer], nextCursor: "00ef" });
  });

  it("sends each call with the project it names", async () => {
    const { client, sent } = recording({ workflows: [] });
    await client.listWorkflows("prj_1");
    await client.listWorkflows("prj_2");
    expect(sent.map(({ headers }) => headers[PROJECT_HEADER])).toEqual(["prj_1", "prj_2"]);
  });

  it("saves with the version the edit started from, in the project it names", async () => {
    const { client, sent } = recording({});
    const definition = { trigger: { type: "event" as const, event: "e" }, steps: [] };
    await client.saveWorkflow("prj_1", {
      id: "wf_1",
      name: "Welcome",
      definition,
      expectedLatestVersion: 3,
    });
    expect(sent).toEqual([
      expect.objectContaining({
        method: "PUT",
        path: "/api/workflows/wf_1",
        body: { name: "Welcome", definition, expectedLatestVersion: 3 },
      }),
    ]);
    expect(sent[0]!.headers[PROJECT_HEADER]).toBe("prj_1");
  });

  it("previews an activation without a token, and confirms with the one it is given", async () => {
    const { client, sent } = recording({ status: "done" });
    await client.activateWorkflow("prj_1", "wf_1");
    await client.activateWorkflow("prj_1", "wf_1", "cst_token");
    expect(sent.map(({ method, path, body }) => [method, path, body])).toEqual([
      ["POST", "/api/workflows/wf_1/activate", {}],
      ["POST", "/api/workflows/wf_1/activate", { confirmation: "cst_token" }],
    ]);
  });

  it("lists, creates, changes, deletes, rotates and tests the webhook endpoints of the project it names", async () => {
    const { client, sent } = recording({ webhookEndpoints: [], endpoint: {}, secret: "s" });
    expect(await client.listWebhookEndpoints("prj_1")).toEqual([]);
    await client.createWebhookEndpoint("prj_1", {
      name: "Orders",
      url: "https://hooks.example.com/cl",
      eventTypes: ["message.clicked"],
      frequency: "first",
      idempotencyKey: "attempt-1",
    });
    await client.updateWebhookEndpoint("prj_1", "whk/1", { enabled: false });
    await client.deleteWebhookEndpoint("prj_1", "whk/1");
    await client.rotateWebhookEndpointSecret("prj_1", "whk/1");
    await client.testWebhookEndpoint("prj_1", "whk/1");
    expect(sent.map(({ method, path, body }) => [`${method} ${path}`, body])).toEqual([
      ["GET /api/webhook-endpoints", undefined],
      [
        "POST /api/webhook-endpoints",
        {
          name: "Orders",
          url: "https://hooks.example.com/cl",
          eventTypes: ["message.clicked"],
          frequency: "first",
          idempotencyKey: "attempt-1",
        },
      ],
      ["PUT /api/webhook-endpoints/whk%2F1", { enabled: false }],
      ["POST /api/webhook-endpoints/whk%2F1/delete", {}],
      ["POST /api/webhook-endpoints/whk%2F1/rotate-secret", {}],
      ["POST /api/webhook-endpoints/whk%2F1/test", {}],
    ]);
    for (const { headers } of sent) {
      expect(headers[PROJECT_HEADER]).toBe("prj_1");
      expect(headers[WORKSPACE_HEADER]).toBeUndefined();
    }
  });

  it("gives the pages the code of an error the API answers", async () => {
    const client = createApiProjectClient({
      fetch: async () =>
        new Response(JSON.stringify({ error: { code: "not_found", message: "refused" } }), {
          status: 404,
        }),
    });
    expect(
      await client.getWorkflow("prj_1", "wf_1").then(() => "answered", workspacesErrorCode),
    ).toBe("not_found");
  });
});
