// SPDX-License-Identifier: AGPL-3.0-only
import {
  apiActions,
  defineEndpointAction,
  inputJsonSchema,
  outputJsonSchema,
  type ActionDeps,
  type GrantCaller,
  type ProjectKeyCaller,
  type ApiScope,
  type Authentication,
  StoreBusyError,
  unrestrictedApiAccess,
} from "@customer-lite/core";
import { probeApiAction, scopeForTest } from "@customer-lite/core/testing";
import { describe, expect, it, vi } from "vitest";
import { createMcpHandler, MCP_PROTOCOL_VERSIONS } from "../src/index";

// Protocol behaviour of the MCP surface, on a probe action. The registry's
// tools, the end-to-end workflow, isolation, and REST parity run on workerd in
// apps/workers/test.

const scope = scopeForTest("wsp_1", "prj_1");

const endpoint = defineEndpointAction({
  kind: "endpoint",
  name: "probes.receive",
  description: "An HTTP-only probe endpoint.",
  method: "POST",
  path: "/probes/receive",
  auth: "provider_signature",
  handler: async () => ({ status: 200, body: {} }),
});

function keyCaller(apiScopes: readonly ApiScope[]): Authentication<ProjectKeyCaller> {
  return {
    caller: {
      principal: "project_key",
      credential: "api_key",
      keyId: "key_test",
      scope,
      apiScopes,
    },
  };
}

function server(
  authentication: Authentication<ProjectKeyCaller> = keyCaller(["read", "write", "send", "admin"]),
) {
  const run = vi.fn((_input: { n: number }): unknown => ({ ok: true }));
  const probe = probeApiAction({ scope: "write", result: run });
  const handle = createMcpHandler({
    deps: { apiAccess: unrestrictedApiAccess } as ActionDeps,
    authenticate: async () => authentication,
    actions: [probe.action, endpoint],
  });
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const response = await handle(
      new Request("https://app.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: text === "" ? null : (JSON.parse(text) as any),
    };
  };
  const rpc = (method: string, params?: unknown) =>
    post({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) });
  return { handle, post, rpc, run, probe: probe.action };
}

describe("MCP transport", () => {
  it("refuses a request without valid credentials before reading it", async () => {
    const { rpc } = server({ refusal: "missing" });
    const response = await rpc("tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Bearer realm="customer-lite"');
    expect(response.body.error.code).toBe(-32001);
  });

  it("adds error=invalid_token to the challenge when the bearer token is not valid", async () => {
    const response = await server({ refusal: "invalid_token" }).rpc("tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer realm="customer-lite", error="invalid_token"',
    );
    expect(response.body).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32001, message: "missing or invalid credential" },
    });
  });

  it("names the protected-resource metadata and the scopes in the challenge where OAuth is on (ADR 0051)", async () => {
    const metadata = "https://app.test/.well-known/oauth-protected-resource/mcp";
    for (const [refusal, error] of [
      ["missing", ""],
      ["invalid_token", ', error="invalid_token"'],
    ] as const) {
      const handle = createMcpHandler({
        deps: { apiAccess: unrestrictedApiAccess } as ActionDeps,
        authenticate: async () => ({ refusal }),
        resourceMetadataUrl: metadata,
      });
      const response = await handle(
        new Request("https://app.test/mcp", { method: "POST", body: "{}" }),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        `Bearer realm="customer-lite", resource_metadata="${metadata}", scope="read write"${error}`,
      );
    }
  });

  it("answers a grant without the action's scope with a forbidden tool result naming the scope", async () => {
    const probe = probeApiAction({ principal: "any", scope: "send" });
    const grant: GrantCaller = {
      principal: "user",
      credential: "oauth_grant",
      userId: "usr_ann",
      grantId: "grt_1",
      scope,
      apiScopes: ["read", "write"],
      selectedWorkspaceId: undefined,
      selectedProjectId: undefined,
    };
    const handle = createMcpHandler({
      // The role is read first: Ann is a member, who may give send.
      deps: {
        controlStore: { findMembershipRole: async () => "member" },
        apiAccess: unrestrictedApiAccess,
      } as unknown as ActionDeps,
      authenticate: async () => ({ caller: grant }),
      actions: [probe.action],
    });
    const response = await handle(
      new Request("https://app.test/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "probes_run", arguments: { n: 1 } },
        }),
      }),
    );
    const body = (await response.json()) as {
      result: { isError: boolean; content: [{ text: string }] };
    };
    expect(body.result.isError).toBe(true);
    expect(JSON.parse(body.result.content[0].text)).toEqual({
      error: {
        code: "forbidden",
        message:
          'this connection lacks the "Send mail directly" permission (the send scope): reconnect the assistant and tick "Send mail directly" when asked',
      },
    });
    expect(probe.calls).toEqual([]);
  });

  it("refuses requests from a browser origin", async () => {
    const { post } = server();
    const response = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { origin: "https://evil.test" },
    );
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe(-32600);
  });

  it("hides a failure to authenticate behind an internal error, and logs it redacted", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const handle = createMcpHandler({
      deps: { apiAccess: unrestrictedApiAccess } as ActionDeps,
      authenticate: () =>
        Promise.reject(new TypeError("control store down: key cl_sk_123, Bearer cl_sk_123")),
    });
    const response = await handle(
      new Request("https://app.test/mcp", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text).error).toEqual({ code: -32603, message: "internal error" });
    expect(text).not.toContain("cl_sk_123");
    expect(log).toHaveBeenCalledWith(
      "unhandled MCP error",
      "TypeError: control store down: key cl_sk_[redacted], Bearer [redacted]",
    );
  });

  // ADR 0079, decision 15, as REST answers it (ADR 0005): HTTP 503 with Retry-After, and the
  // REST error body as the JSON-RPC error's data, never the database's error.
  it("answers a busy store with HTTP 503 and Retry-After, in authentication or in a tool", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const busyBody = {
      error: {
        code: "temporarily_unavailable",
        message: "the service is busy; try again shortly",
      },
    };
    const handle = createMcpHandler({
      deps: { apiAccess: unrestrictedApiAccess } as ActionDeps,
      authenticate: () => Promise.reject(new StoreBusyError()),
    });
    const refused = await handle(
      new Request("https://app.test/mcp", { method: "POST", body: "{}" }),
    );
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("1");
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.json()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32002, message: busyBody.error.message, data: busyBody },
    });

    const { rpc, run } = server();
    run.mockRejectedValueOnce(new StoreBusyError());
    const response = await rpc("tools/call", { name: "probes_run", arguments: { n: 1 } });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(response.body).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32002, message: busyBody.error.message, data: busyBody },
    });
    expect(log).toHaveBeenCalledWith("answered temporarily_unavailable: StoreBusyError");
    log.mockRestore();
  });

  it("marks every answer no-store, errors included, as REST does", async () => {
    const { handle, post, rpc } = server();
    const answers = [
      (await rpc("tools/list")).headers,
      (await rpc("no/such/method")).headers,
      (await post("{")).headers,
      (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).headers,
      (await handle(new Request("https://app.test/mcp", { method: "GET" }))).headers,
      (await server({ refusal: "invalid_token" }).rpc("ping")).headers,
    ];
    for (const headers of answers) expect(headers.get("cache-control")).toBe("no-store");
  });

  it("answers only POST: there is no event stream and no session", async () => {
    const { handle } = server();
    for (const method of ["GET", "DELETE"]) {
      const response = await handle(new Request("https://app.test/mcp", { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  it("rejects malformed JSON, batches, and non-JSON-RPC bodies", async () => {
    const { post } = server();
    expect((await post("{")).body.error.code).toBe(-32700);
    expect((await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).body.error).toMatchObject({
      code: -32600,
      message: "JSON-RPC batches are not supported",
    });
    expect((await post({ id: 1, method: "ping" })).status).toBe(400);
  });

  it("accepts notifications and responses without a reply", async () => {
    const { post } = server();
    for (const message of [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 7, result: {} },
      { jsonrpc: "2.0", id: 7, error: { code: -32601, message: "no" } },
    ]) {
      expect(await post(message)).toMatchObject({ status: 202, body: null });
    }
  });

  it("refuses a message that is neither a request, a notification, nor a response", async () => {
    const { post } = server();
    for (const message of [
      { jsonrpc: "2.0", id: 1 },
      { jsonrpc: "2.0" },
      { jsonrpc: "2.0", id: 1, method: 42 },
      { jsonrpc: "2.0", method: null },
    ]) {
      const response = await post(message);
      expect({ message, status: response.status, code: response.body?.error.code }).toEqual({
        message,
        status: 400,
        code: -32600,
      });
    }
  });

  it("refuses an unsupported protocol version header", async () => {
    const { post } = server();
    const response = await post(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { "mcp-protocol-version": "1999-01-01" },
    );
    expect(response.status).toBe(400);
  });
});

describe("MCP lifecycle and tools", () => {
  it("negotiates the client's protocol version when supported, else the newest", async () => {
    const { rpc } = server();
    const older = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    expect(older.body.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "customer-lite" },
    });
    const unknown = await rpc("initialize", { protocolVersion: "2099-01-01", capabilities: {} });
    expect(unknown.body.result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
    for (const params of [{ capabilities: {} }, { protocolVersion: 20250618, capabilities: {} }]) {
      expect((await rpc("initialize", params)).body.error).toEqual({
        code: -32602,
        message: "protocolVersion must be a string",
      });
    }
    expect((await rpc("ping")).body.result).toEqual({});
  });

  it("keeps its instructions within 4,096 characters, where some clients cut them", async () => {
    const { rpc } = server();
    const { instructions } = (await rpc("initialize", { protocolVersion: "2025-11-25" })).body
      .result;
    expect(instructions.length).toBeLessThanOrEqual(4_096);
    // So what keeps an assistant from sending on its own is inside the cut, whatever is added.
    const kept = instructions.slice(0, 4_096);
    expect(kept).toContain("send one only when the user asks");
    expect(kept).toContain("no reason to track the event again");
  });

  it("tells the assistant in its instructions how to go from nothing to a live workflow", async () => {
    const { rpc } = server();
    const { instructions } = (await rpc("initialize", { protocolVersion: "2025-11-25" })).body
      .result;
    // In order, each step led by the tool it calls, with the traps an assistant hits without them.
    const steps = instructions.split("\n").filter((line: string) => /^\d+\. /.test(line));
    expect(steps.map((line: string) => line.split(" ")[1])).toEqual([
      "customers_upsert",
      "sendingDomains_list",
      "workflows_upsert",
      "workflows_activate",
      "events_track",
      "messages_list",
    ]);
    for (const trap of [
      "`html`",
      "| default:",
      "verified sending domain",
      "DNS only, never proxied",
      "not seconds",
    ]) {
      expect(instructions).toContain(trap);
    }
    // What keeps an assistant from sending or approving on its own.
    for (const rule of [
      "only if they agree",
      "do not open it yourself",
      "do not activate again",
      "only when the user asks",
    ]) {
      expect(steps.join("\n")).toContain(rule);
    }
    // The steps name tools as the client lists them, never as REST's dotted action names.
    for (const action of apiActions) {
      for (const step of steps) expect(step).not.toContain(action.name);
    }
  });

  it("lists one tool per api action, with the action's schemas and annotations", async () => {
    const { rpc, probe } = server();
    const { tools } = (await rpc("tools/list")).body.result;
    expect(tools).toEqual([
      {
        name: "probes_run",
        description: "A probe action.",
        inputSchema: inputJsonSchema(probe),
        outputSchema: outputJsonSchema(probe),
        annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
        _meta: {
          "customer-lite/action": "probes.run",
          // unsupported_media_type: the CSRF refusal every write declares (ADR 0040).
          "customer-lite/errors": [
            "validation_error",
            "unauthorized",
            "forbidden",
            "subscription_required",
            "unsupported_media_type",
          ],
        },
      },
    ]);
  });

  it("returns a tool's output as structured content and text", async () => {
    const { rpc, run } = server();
    run.mockReturnValueOnce({ ok: true, internal: "dropped" });
    const response = await rpc("tools/call", { name: "probes_run", arguments: { n: 1 } });
    expect(run).toHaveBeenCalledWith({ n: 1 });
    expect(response.body.result).toEqual({
      content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
      structuredContent: { ok: true },
    });
  });

  it("returns refusals as tool errors with the REST error body", async () => {
    const { rpc, run } = server(keyCaller(["read"]));
    const forbidden = await rpc("tools/call", { name: "probes_run", arguments: { n: 1 } });
    expect(forbidden.body.result.isError).toBe(true);
    expect(forbidden.body.result.structuredContent).toBeUndefined();
    expect(JSON.parse(forbidden.body.result.content[0].text)).toEqual({
      error: {
        code: "forbidden",
        message:
          "this API key does not grant the write scope: a workspace admin creates a key with it under API keys in the dashboard",
      },
    });

    const { rpc: rpcAsWriter } = server();
    const invalid = await rpcAsWriter("tools/call", { name: "probes_run", arguments: { n: "x" } });
    expect(JSON.parse(invalid.body.result.content[0].text)).toEqual({
      error: {
        code: "validation_error",
        message: "invalid input",
        issues: [{ path: "n", message: expect.any(String) }],
      },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("returns protocol errors for unknown tools, bad arguments, and unknown methods", async () => {
    const { rpc } = server();
    expect((await rpc("tools/call", { name: "probes.run" })).body.error).toEqual({
      code: -32602,
      message: "unknown tool: probes.run; did you mean probes_run?",
    });
    expect((await rpc("tools/call", { name: "probes.walk" })).body.error).toEqual({
      code: -32602,
      message: "unknown tool: probes.walk",
    });
    expect((await rpc("tools/call", { name: "probes_receive" })).body.error.code).toBe(-32602);
    expect((await rpc("tools/call", { name: "probes_run", arguments: [] })).body.error.code).toBe(
      -32602,
    );
    expect((await rpc("resources/list")).body.error.code).toBe(-32601);
  });

  it("hides internal errors", async () => {
    const { rpc, run } = server();
    run.mockRejectedValueOnce(
      new Error("upstream refused cl_whsec_abc for ann@example.com from 203.0.113.7"),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await rpc("tools/call", { name: "probes_run", arguments: { n: 1 } });
    expect(response.body.error).toEqual({ code: -32603, message: "internal error" });
    expect(log).toHaveBeenCalledWith(
      "unhandled MCP error",
      "Error: upstream refused cl_whsec_[redacted] for [email] from [ip]",
    );
  });
});

describe("MCP tool list", () => {
  it("is built once per action list, not once per handler", async () => {
    const { action } = probeApiAction();
    let schemaReads = 0;
    const counted = {
      ...action,
      get input() {
        schemaReads += 1;
        return action.input;
      },
    };
    const actions = [counted];
    for (let i = 0; i < 2; i++) {
      // A composition root creates a handler per request.
      const handle = createMcpHandler({
        deps: { apiAccess: unrestrictedApiAccess } as ActionDeps,
        authenticate: async () => ({
          caller: {
            principal: "project_key",
            credential: "api_key",
            keyId: "key_test",
            scope,
            apiScopes: ["read"],
          },
        }),
        actions,
      });
      const response = await handle(
        new Request("https://app.test/mcp", {
          method: "POST",
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      );
      expect((await response.json()).result.tools).toHaveLength(1);
    }
    // Building the schemas reads each action's input once; a second read means a second build.
    expect(schemaReads).toBe(1);
  });
});
