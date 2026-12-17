// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  ApiError,
  createApiClient,
  type ActionInput,
  type ActionOutput,
  type ClientOptions,
} from "../src/index";

interface Sent {
  url: string;
  init: RequestInit;
}

function stubFetch(status: number, body: unknown, sent: Sent[] = []): typeof fetch {
  return async (url, init) => {
    sent.push({ url: String(url), init: init ?? {} });
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { "content-type": "application/json" } });
  };
}

function client(fetchStub: typeof fetch, options: ClientOptions = {}) {
  return createApiClient({ fetch: fetchStub, ...options });
}

describe("types generated from OpenAPI", () => {
  it("requires a concrete sample or customer ID for an email preview", () => {
    type Input = ActionInput<"emails.preview">;
    type Content = { content: { subject: string; body: string } };
    interface Sample {
      email?: string;
      attributes?: Record<string, string>;
    }
    expectTypeOf<Content & { sample: Sample }>().toExtend<Input>();
    expectTypeOf<Content & { customerId: string; eventId: string }>().toExtend<Input>();
    expectTypeOf<
      Content & { sample: { attributes: { trackingOptOut: "yes" } } }
    >().not.toExtend<Input>();
    expectTypeOf<
      Content & { sample: { attributes: { trackingOptOut: true } } }
    >().toExtend<Input>();
    expectTypeOf<Content & { sample: undefined }>().not.toExtend<Input>();
    expectTypeOf<Content & { sample: Sample; customerId: string }>().not.toExtend<Input>();
  });

  it("flatten path, query, and body fields into one input, as MCP does", () => {
    expectTypeOf<ActionInput<"customers.upsert">>().toEqualTypeOf<{
      id: string;
      email?: string | null;
      attributes?: { [key: string]: string | number | boolean | null };
    }>();
    expectTypeOf<ActionInput<"messages.list">>().toEqualTypeOf<{
      customerId?: string;
      workflowId?: string;
      version?: number;
      stepId?: string;
      state?: "queued" | "waiting" | "sending" | "accepted" | "unknown" | "failed" | "skipped";
      reason?:
        | "unavailable"
        | "rejected"
        | "unconfirmed"
        | "retries_exhausted"
        | "outcome_unknown"
        | "plan_limit"
        | "paused"
        | "customer_missing"
        | "no_address"
        | "unsubscribed"
        | "suppressed"
        | "workflow_stopped"
        | "sender_not_verified"
        | "content_too_large";
      engagement?:
        | "sent"
        | "sent_delivered"
        | "sent_bounced"
        | "sent_complained"
        | "sent_human_opened"
        | "sent_human_clicked"
        | "bounced"
        | "complained"
        | "unsubscribed"
        | "clicked"
        | "human_clicked"
        | "opened"
        | "human_opened";
      from?: number;
      to?: number;
      limit?: number;
      cursor?: string;
    }>();
    expectTypeOf<ActionOutput<"metrics.get">>().toHaveProperty("billableEmails");
  });

  it("make the input optional only when every field is", () => {
    const api = createApiClient();
    expectTypeOf(api.call<"metrics.get">).toBeCallableWith("metrics.get");
    // @ts-expect-error customers.get needs its id.
    expectTypeOf(api.call<"customers.get">).toBeCallableWith("customers.get");
    // @ts-expect-error no such action.
    expectTypeOf(api.call).toBeCallableWith("customers.delete", {});
  });
});

describe("call", () => {
  it("puts path fields in the path and the rest in the JSON body", async () => {
    const sent: Sent[] = [];
    const api = client(stubFetch(200, { id: "c/1", email: "a@example.test" }, sent), {
      baseUrl: "https://api.test",
    });
    const output = await api.call("customers.upsert", { id: "c/1", email: "a@example.test" });
    expect(output).toEqual({ id: "c/1", email: "a@example.test" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.test/api/customers/c%2F1");
    expect(sent[0]!.init).toMatchObject({
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
    });
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ email: "a@example.test" });
  });

  it("puts a GET action's fields in the query string, with no body", async () => {
    const sent: Sent[] = [];
    await client(stubFetch(200, { messages: [] }, sent)).call("messages.list", {
      customerId: "c1",
      limit: 10,
    });
    expect(sent[0]!.url).toBe("/api/messages?customerId=c1&limit=10");
    expect(sent[0]!.init.method).toBe("GET");
    expect(sent[0]!.init.body).toBeUndefined();
    expect(sent[0]!.init.headers).toEqual({});
  });

  it("adds the headers the caller provides to every request", async () => {
    const sent: Sent[] = [];
    let project = "prj_1";
    const api = client(stubFetch(200, {}, sent), {
      headers: () => ({ "Customer-Lite-Project": project }),
    });
    await api.call("metrics.get");
    project = "prj_2";
    await api.call("metrics.get");
    expect(sent.map((s) => s.init.headers)).toEqual([
      { "Customer-Lite-Project": "prj_1" },
      { "Customer-Lite-Project": "prj_2" },
    ]);
  });

  // Input the types refuse, as a caller without them (a test fixture) can send it.
  function untypedCall(sent: Sent[]) {
    const api = client(stubFetch(200, { messages: [] }, sent));
    return api.call as (name: string, input: unknown) => Promise<unknown>;
  }

  it("leaves out empty query fields and refuses ones with no query form", async () => {
    const sent: Sent[] = [];
    const call = untypedCall(sent);
    await call("messages.list", { customerId: "c1", limit: null });
    expect(sent[0]!.url).toBe("/api/messages?customerId=c1");
    await expect(call("messages.list", { customerId: ["c1"] })).rejects.toThrow(TypeError);
    await expect(call("messages.list", { customerId: true })).rejects.toThrow(TypeError);
    expect(sent).toHaveLength(1);
  });

  it("refuses a GET action's field that has no place in the path or query", async () => {
    const sent: Sent[] = [];
    await expect(
      untypedCall(sent)("messages.list", { customerId: "c1", extra: 1 }),
    ).rejects.toThrow(TypeError);
    expect(sent).toEqual([]);
  });

  it('refuses a call without a path field instead of sending "undefined"', async () => {
    const sent: Sent[] = [];
    await expect(untypedCall(sent)("customers.get", {})).rejects.toThrow(
      "customers.get needs the path field id",
    );
    expect(sent).toEqual([]);
  });

  it("keeps a content type the caller sets, in any letter case", async () => {
    const sent: Sent[] = [];
    await client(stubFetch(200, {}, sent), {
      headers: () => ({ "Content-Type": "application/json; charset=utf-8" }),
    }).call("customers.unsubscribe", { id: "c1" });
    expect(sent[0]!.init.headers).toEqual({ "Content-Type": "application/json; charset=utf-8" });
  });

  it("reports a 2xx response without a JSON body as internal_error", async () => {
    const error = await client(stubFetch(200, "<html>ok</html>"))
      .call("metrics.get")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 200, code: "internal_error" });
  });

  it("throws the error envelope as an ApiError", async () => {
    const envelope = {
      error: {
        code: "validation_error",
        message: "invalid input",
        issues: [{ path: "email", message: "Invalid email" }],
      },
    };
    const error = await client(stubFetch(400, envelope))
      .call("customers.upsert", { id: "c1", email: "nope" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: "validation_error",
      message: "invalid input",
      body: envelope,
    });
  });

  it("reports a response without the envelope as internal_error", async () => {
    const error = await client(stubFetch(502, "<html>Bad gateway</html>"))
      .call("metrics.get")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, code: "internal_error" });
  });
});
