// SPDX-License-Identifier: AGPL-3.0-only
import {
  ActionError,
  actions as registry,
  errorBodySchema,
  GETTING_STARTED_HEADING,
  gettingStartedSteps,
  SENDING_CONFIRMATION_NOTE,
  logError,
  inputJsonSchema,
  invokeApiAction,
  isApiAction,
  mcpToolName,
  outputJsonSchema,
  StoreBusyError,
  temporarilyUnavailableBody,
  toErrorBody,
  type Action,
  type ActionDeps,
  type ApiAction,
  type ApiCaller,
  type Authentication,
  type AuthenticationRefusal,
  type GrantCaller,
  type ProjectKeyCaller,
  type ErrorCode,
  type ObjectJsonSchema,
} from "@customer-lite/core";

// The MCP surface (ADR 0005, ADR 0031): one tool per `api` action, generated
// from the registry and dispatched through invokeApiAction, so scope checks,
// validation, and errors are the REST API's. Streamable HTTP in its stateless
// form: every POST carries one JSON-RPC message and gets a JSON reply; there
// are no sessions and no server-sent events.

/** Newest first. `initialize` answers with the client's version if listed, else the newest. */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/**
 * Resolves the caller of an MCP request from its credentials, or why it has
 * none: a project API key, or an OAuth grant where `MCP_OAUTH` is on (ADR
 * 0026, ADR 0051). `/mcp` never accepts the session cookie (ADR 0040), so
 * session-only actions answer `forbidden` here, as REST does with a key (ADR 0041).
 */
export type McpAuthenticator = (
  request: Request,
) => Promise<Authentication<ProjectKeyCaller | GrantCaller>>;

export interface McpServerOptions {
  deps: ActionDeps;
  authenticate: McpAuthenticator;
  /**
   * The URL of `/mcp`'s protected-resource metadata (RFC 9728), where MCP
   * OAuth is on: the 401 challenge names it, so clients find the
   * authorization server (ADR 0051). Unset, the challenge is a plain `Bearer`.
   */
  resourceMetadataUrl?: string;
  /** The actions to serve; their `api` actions become the tools. Defaults to the registry. */
  actions?: readonly Action[];
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: ObjectJsonSchema;
  outputSchema: ObjectJsonSchema;
  annotations: { readOnlyHint: boolean; idempotentHint: boolean; destructiveHint: boolean };
  /** The action behind the tool and the error codes it can return, as in the REST API. */
  _meta: { "customer-lite/action": string; "customer-lite/errors": readonly ErrorCode[] };
}

const errorFields = Object.keys(errorBodySchema.shape.error.shape).map((k) => `"${k}"`);
const SERVER_INSTRUCTIONS = [
  "Customer.lite stores customers and their events, and runs workflows that send email. " +
    "Each tool is one REST API action, with the same input, validation, and errors. " +
    `A refused call returns isError with {"error":{${errorFields.join(",")}}}. Descriptions name ` +
    "actions as REST does, such as customers.upsert: the tool has `_` in place of the dot.",
  "",
  SENDING_CONFIRMATION_NOTE,
  "",
  `${GETTING_STARTED_HEADING}:`,
  ...gettingStartedSteps(mcpToolName).map((step, index) => `${index + 1}. ${step}`),
].join("\n");

const JSON_RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /** Implementation-defined server error, used for authentication failures. */
  unauthorized: -32001,
  /** Implementation-defined server error: a busy store (`StoreBusyError`); try again later. */
  temporarilyUnavailable: -32002,
} as const;

type JsonRpcId = string | number | null;

class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export function mcpTool(action: ApiAction): McpTool {
  return {
    name: mcpToolName(action),
    description: action.description,
    inputSchema: inputJsonSchema(action),
    outputSchema: outputJsonSchema(action),
    annotations: {
      readOnlyHint: action.annotations.readOnly,
      idempotentHint: action.annotations.idempotent,
      destructiveHint: action.annotations.destructive,
    },
    _meta: { "customer-lite/action": action.name, "customer-lite/errors": action.errors },
  };
}

/** The scopes a client asks for when the challenge sends it to authorize (ADR 0051). */
const CHALLENGE_SCOPES = "read write";

/**
 * The challenge of a refused request (ADR 0051): `Bearer`, naming the
 * protected-resource metadata and the scopes to ask for where OAuth is on,
 * with `error="invalid_token"` only when a bearer token was presented and is
 * not valid (RFC 6750). It is MCP's own, not shared with REST, because only
 * `/mcp` is an OAuth protected resource.
 */
function challengeOf(refusal: AuthenticationRefusal, resourceMetadataUrl?: string): string {
  const params = ['realm="customer-lite"'];
  if (resourceMetadataUrl !== undefined) {
    params.push(`resource_metadata="${resourceMetadataUrl}"`, `scope="${CHALLENGE_SCOPES}"`);
  }
  if (refusal === "invalid_token") params.push('error="invalid_token"');
  return `Bearer ${params.join(", ")}`;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function errorReply(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/**
 * The answer to an error thrown while authenticating or dispatching: a busy store's 503, which
 * may be tried again, or an internal error that hides its cause.
 */
function thrownErrorReply(id: JsonRpcId, error: unknown) {
  if (error instanceof StoreBusyError) {
    // As REST answers it (ADR 0005), with its error body as the data; logged by its name only.
    logError(`answered temporarily_unavailable: ${error.name}`);
    const { message } = temporarilyUnavailableBody.error;
    return jsonResponse(
      503,
      {
        jsonrpc: "2.0",
        id,
        error: { code: JSON_RPC.temporarilyUnavailable, message, data: temporarilyUnavailableBody },
      },
      { "retry-after": String(error.retryAfterSeconds) },
    );
  }
  // Never echo internal errors, which could carry data or secrets.
  logError("unhandled MCP error", error);
  return jsonResponse(
    id === null ? 500 : 200,
    errorReply(id, JSON_RPC.internalError, "internal error"),
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A tool result for a refused call: the REST error body, for the model to read and correct. */
function toolError(error: ActionError) {
  return { isError: true, content: [{ type: "text", text: JSON.stringify(toErrorBody(error)) }] };
}

interface ToolIndex {
  byToolName: Map<string, ApiAction>;
  /** For a hint when a tool is called by its action's name. */
  byActionName: Map<string, ApiAction>;
  /** Built on the first `tools/list`: most requests are tool calls. */
  tools(): McpTool[];
}

// Composition roots create a handler per request, but an action list (the
// registry in production) does not change, so its tool index lives as long as the isolate.
const toolIndexes = new WeakMap<readonly Action[], ToolIndex>();

function toolIndexOf(actions: readonly Action[]): ToolIndex {
  let index = toolIndexes.get(actions);
  if (index === undefined) {
    const apiActions = actions.filter(isApiAction);
    let tools: McpTool[] | undefined;
    index = {
      byToolName: new Map(apiActions.map((a) => [mcpToolName(a), a])),
      byActionName: new Map(apiActions.map((a) => [a.name, a])),
      tools: () => (tools ??= apiActions.map(mcpTool)),
    };
    toolIndexes.set(actions, index);
  }
  return index;
}

export function createMcpHandler(
  options: McpServerOptions,
): (request: Request) => Promise<Response> {
  const { byToolName, byActionName, tools } = toolIndexOf(options.actions ?? registry);

  async function callTool(caller: ApiCaller, params: Record<string, unknown>) {
    const action = typeof params.name === "string" ? byToolName.get(params.name) : undefined;
    if (action === undefined) {
      // An assistant may call a tool by its action's name, which the docs use.
      const named = typeof params.name === "string" ? byActionName.get(params.name) : undefined;
      const hint = named === undefined ? "" : `; did you mean ${mcpToolName(named)}?`;
      throw new JsonRpcError(JSON_RPC.invalidParams, `unknown tool: ${String(params.name)}${hint}`);
    }
    const args = params.arguments ?? {};
    if (!isObject(args)) {
      throw new JsonRpcError(JSON_RPC.invalidParams, "tool arguments must be a JSON object");
    }
    try {
      const output = await invokeApiAction(action, caller, options.deps, args);
      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    } catch (error) {
      if (error instanceof ActionError) return toolError(error);
      throw error;
    }
  }

  async function dispatch(caller: ApiCaller, method: string, params: Record<string, unknown>) {
    switch (method) {
      case "initialize": {
        const requested = params.protocolVersion;
        if (typeof requested !== "string") {
          throw new JsonRpcError(JSON_RPC.invalidParams, "protocolVersion must be a string");
        }
        const protocolVersion =
          MCP_PROTOCOL_VERSIONS.find((v) => v === requested) ?? MCP_PROTOCOL_VERSIONS[0];
        return {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "customer-lite", version: "0.0.0" },
          instructions: SERVER_INSTRUCTIONS,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: tools() };
      case "tools/call":
        return callTool(caller, params);
      default:
        throw new JsonRpcError(JSON_RPC.methodNotFound, `method not found: ${method}`);
    }
  }

  // Every answer, errors included, is no-store as on REST: a result can carry a confirmation token.
  return async (request) => {
    const response = await answer(request);
    response.headers.set("cache-control", "no-store");
    return response;
  };

  async function answer(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      // No server-sent event stream and no sessions to delete.
      return new Response(null, { status: 405, headers: { allow: "POST" } });
    }
    // The MCP specification requires validating Origin against DNS rebinding.
    // No browser-based client is supported yet, so any Origin is refused.
    if (request.headers.has("origin")) {
      return jsonResponse(
        403,
        errorReply(null, JSON_RPC.invalidRequest, "requests from browser origins are not accepted"),
      );
    }
    let authentication: Authentication<ProjectKeyCaller | GrantCaller>;
    try {
      authentication = await options.authenticate(request);
    } catch (error) {
      return thrownErrorReply(null, error);
    }
    if ("refusal" in authentication) {
      return jsonResponse(
        401,
        errorReply(null, JSON_RPC.unauthorized, "missing or invalid credential"),
        { "www-authenticate": challengeOf(authentication.refusal, options.resourceMetadataUrl) },
      );
    }
    const caller: ApiCaller = authentication.caller;
    const version = request.headers.get("mcp-protocol-version");
    if (version !== null && !MCP_PROTOCOL_VERSIONS.some((v) => v === version)) {
      return jsonResponse(
        400,
        errorReply(null, JSON_RPC.invalidRequest, `unsupported MCP protocol version: ${version}`),
      );
    }

    let message: unknown;
    try {
      message = JSON.parse(await request.text());
    } catch {
      return jsonResponse(400, errorReply(null, JSON_RPC.parseError, "the body is not valid JSON"));
    }
    if (!isObject(message) || message.jsonrpc !== "2.0") {
      const reason = Array.isArray(message)
        ? "JSON-RPC batches are not supported"
        : "the body is not a JSON-RPC 2.0 message";
      return jsonResponse(400, errorReply(null, JSON_RPC.invalidRequest, reason));
    }
    if (!("method" in message)) {
      // A response needs no reply (and this server sends no requests to answer).
      if ("id" in message && ("result" in message || "error" in message)) {
        return new Response(null, { status: 202 });
      }
      return jsonResponse(
        400,
        errorReply(null, JSON_RPC.invalidRequest, "the message has neither a method nor a result"),
      );
    }
    if (typeof message.method !== "string") {
      return jsonResponse(
        400,
        errorReply(null, JSON_RPC.invalidRequest, "the method must be a string"),
      );
    }
    // A notification needs no reply.
    if (!("id" in message)) return new Response(null, { status: 202 });
    const id = message.id;
    if (typeof id !== "string" && typeof id !== "number") {
      return jsonResponse(
        400,
        errorReply(null, JSON_RPC.invalidRequest, "the id must be a string or number"),
      );
    }
    const params = message.params ?? {};
    if (!isObject(params)) {
      return jsonResponse(
        200,
        errorReply(id, JSON_RPC.invalidParams, "params must be a JSON object"),
      );
    }

    try {
      return jsonResponse(200, {
        jsonrpc: "2.0",
        id,
        result: await dispatch(caller, message.method, params),
      });
    } catch (error) {
      if (error instanceof JsonRpcError)
        return jsonResponse(200, errorReply(id, error.code, error.message));
      return thrownErrorReply(id, error);
    }
  }
}
