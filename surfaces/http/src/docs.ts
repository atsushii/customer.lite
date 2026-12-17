// SPDX-License-Identifier: AGPL-3.0-only
import {
  callerRequirements,
  errorBodyJsonSchema,
  SELECTIONS,
  errorStatus,
  GETTING_STARTED_HEADING,
  gettingStartedSteps,
  inputJsonSchema,
  isApiAction,
  mcpToolName,
  outputJsonSchema,
  type Action,
  type ApiAction,
  type CallerRequirements,
  SENDING_CONFIRMATION_NOTE,
  type ObjectJsonSchema,
} from "@customer-lite/core";
import { OPENAPI_PATH, openApiPath } from "./openapi";

// The API reference and llms.txt, generated from the action registry (ADR 0005,
// ADR 0019). The committed copies in docs/ are kept current by a file snapshot
// test; `pnpm docs:generate` rewrites them.

const GENERATED_NOTE =
  "Generated from the action registry in `core/src/actions/registry.ts`; run `pnpm docs:generate` after changing an action.";

/** The reference's summary in its front matter, which the site uses as its meta description. */
const REFERENCE_DESCRIPTION =
  "Every Customer.lite action as a REST endpoint and an MCP tool, with the same input, validation and errors, generated from the action registry.";

function hints(action: ApiAction): string {
  const { readOnly, idempotent, destructive } = action.annotations;
  const list = [readOnly && "read-only", idempotent && "idempotent", destructive && "destructive"];
  return list.filter(Boolean).join(", ") || "none";
}

function typeOf(schema: Record<string, unknown>): string {
  if (Array.isArray(schema.enum)) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (Array.isArray(schema.anyOf))
    return schema.anyOf.map((s) => typeOf(s as Record<string, unknown>)).join(" | ");
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  return typeof schema.type === "string" ? schema.type : "any";
}

/** One line per top-level field; the full JSON Schemas are in the OpenAPI document and the MCP tool list. */
function fields(schema: ObjectJsonSchema): string[] {
  const required = new Set(schema.required ?? []);
  const entries = Object.entries(schema.properties ?? {});
  if (entries.length === 0) return ["- none"];
  return entries.map(([name, property]) => {
    const notes = [typeOf(property), required.has(name) ? "required" : "optional"];
    if (property.default !== undefined) notes.push(`default ${JSON.stringify(property.default)}`);
    const description = typeof property.description === "string" ? `: ${property.description}` : "";
    return `- \`${name}\` (${notes.join(", ")})${description}`;
  });
}

/** Who may call the action, and the workspace role a session needs (ADR 0041). */
function caller({ credentials, role, selection }: CallerRequirements): string {
  if (!credentials.includes("session")) return "a project API key";
  const roleText = role === null ? "" : `, with the \`${role}\` role or above`;
  // An organization action reaches only the organization's admins (ADR 0068).
  const selected =
    selection === null
      ? ""
      : selection.noun === "organization"
        ? `, an admin of the organization the \`${selection.header}\` header names`
        : ` in the ${selection.noun} the \`${selection.header}\` header names`;
  const session = `a signed-in user (session cookie)${selected}${roleText}`;
  if (credentials.includes("api_key")) return `a project API key, or ${session}`;
  // A workspace action a key may not call: a grant of such a user still may, on MCP (ADR 0041).
  return credentials.includes("oauth_grant")
    ? `${session}, or that user's MCP connection; a project API key gets forbidden`
    : `${session} only`;
}

/** The action's example as a REST request and as an MCP tool call, or nothing without one. */
function example(action: ApiAction): string[] {
  if (action.example === undefined) return [];
  const input = action.example as Record<string, unknown>;
  const rest = { ...input };
  const path = openApiPath(action.path).replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = String(rest[name]);
    delete rest[name];
    return encodeURIComponent(value);
  });
  const fieldsLeft = Object.keys(rest).length > 0;
  const request =
    action.method === "GET"
      ? `\`GET ${path}${fieldsLeft ? `?${new URLSearchParams(Object.entries(rest).map(([k, v]) => [k, String(v)]))}` : ""}\``
      : `\`${action.method} ${path}\`${fieldsLeft ? ` with \`${JSON.stringify(rest)}\`` : ""}`;
  return [
    "Example:",
    "",
    `- REST: ${request}`,
    `- MCP: \`${mcpToolName(action)}\` with \`${JSON.stringify(input)}\``,
    "",
  ];
}

/** GitHub's heading anchor for an action name: `customers.upsert` → `customersupsert`. */
function anchor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, "");
}

/** The index of every API action: routes, tool names, scopes, errors, and top-level fields. */
export function renderApiReference(actions: readonly Action[]): string {
  const sections = actions.filter(isApiAction).map((action) => {
    const requirements = callerRequirements(action);
    return [
      `## ${action.name}`,
      "",
      action.description,
      "",
      `- REST: \`${action.method} ${openApiPath(action.path)}\``,
      `- MCP tool: \`${mcpToolName(action)}\``,
      `- Caller: ${caller(requirements)}`,
      ...(requirements.apiScope === null ? [] : [`- Scope: \`${requirements.apiScope}\``]),
      `- Hints: ${hints(action)}`,
      `- Errors: ${action.errors.map((code) => `\`${code}\` (${errorStatus[code]})`).join(", ")}`,
      "",
      "Input:",
      "",
      ...fields(inputJsonSchema(action)),
      "",
      "Output:",
      "",
      ...fields(outputJsonSchema(action)),
      "",
      ...example(action),
    ].join("\n");
  });
  return [
    "---",
    `description: ${JSON.stringify(REFERENCE_DESCRIPTION)}`,
    "---",
    "",
    "# API reference",
    "",
    GENERATED_NOTE,
    "",
    "Every action is a REST endpoint and an MCP tool with the same input, validation, and errors. " +
      "Project actions authenticate with a project API key (`Authorization: Bearer cl_sk_…`), which acts on its own project, " +
      `or, on REST, with a signed-in user's session cookie, which names the project in the \`${SELECTIONS.project.header}\` header. ` +
      "MCP accepts a project API key or, when MCP OAuth is enabled, a grant for the selected project. " +
      "Session-only actions need a signed-in user's session cookie from the dashboard; a key or an MCP connection gets `forbidden`. " +
      `A session's writes must be same-origin with a JSON body, and an action on one workspace names it in the \`${SELECTIONS.workspace.header}\` header. ` +
      "A session's membership and role in the project's or selected workspace are read when each request starts, before the action runs, " +
      "so a call already running when the user is demoted or removed completes. " +
      "On a session's call, `validation_error` (no header), `not_found` (such as `project not found`, for a project " +
      "outside the user's workspaces), and `forbidden` (a role too low) can come from the header, before the input is read. " +
      "A session's call can also get `rate_limited` with 429 when its session cannot be read for now, with `Retry-After` when the wait is known.",
    "",
    "- REST: the paths below, on `<api-origin>` ([placeholders](../quickstart.md#before-you-start)); a session calls them on `<app-origin>`, since `<api-origin>` ignores cookies where it is a host of its own. Input is the merge of path parameters, the query string (GET), and the JSON body. " +
      `The OpenAPI document with the full JSON Schemas is served at \`<api-origin>${OPENAPI_PATH}\`.`,
    "- MCP: Streamable HTTP at `<mcp-url>`. See [MCP setup](../mcp-setup.md) for authentication. A tool's arguments are the action's input; `tools/list` returns the same JSON Schemas.",
    `- Sending: ${SENDING_CONFIRMATION_NOTE}`,
    "- Errors: both surfaces return the error body below. REST returns it with the status shown, and " +
      "`internal_error` with 500. MCP returns it as the text of a tool result with `isError: true`, except " +
      "`unauthorized`, which MCP answers with HTTP 401 before any tool runs, and `internal_error`, which MCP " +
      "answers with JSON-RPC error -32603. On a self-hosted installation on Postgres, a call whose store stayed " +
      "busy with concurrent writes, with nothing written, gets `temporarily_unavailable` with 503 and " +
      "`Retry-After`: try it again after that many seconds. MCP answers it with HTTP 503, `Retry-After`, and " +
      "JSON-RPC error -32002, whose `data` is the error body. A call that had already written when its store " +
      "stayed busy gets `internal_error` instead, since what it did is unknown.",
    "",
    "Error body: an object with one field, `error`, which has:",
    "",
    ...fields(errorBodyJsonSchema().properties!.error as ObjectJsonSchema),
    "",
    ...sections,
  ].join("\n");
}

export function renderLlmsTxt(actions: readonly Action[]): string {
  const lines = actions
    .filter(isApiAction)
    .map(
      (action) =>
        `- [${action.name}](api/reference.md#${anchor(action.name)}): ${action.description} ` +
        `REST \`${action.method} ${openApiPath(action.path)}\`, MCP tool \`${mcpToolName(action)}\`.`,
    );
  return [
    "# Customer.lite",
    "",
    "> Customer messaging automation for indie developers: customer and event APIs, event-driven workflows " +
      "that send email, and MCP so your AI assistant can create and operate them.",
    "",
    "Connect an AI assistant to the MCP endpoint `/mcp` (Streamable HTTP). See [MCP setup](mcp-setup.md) for API keys and OAuth. " +
      `The same actions are REST endpoints under \`/api\`, described by \`${OPENAPI_PATH}\`.`,
    "",
    SENDING_CONFIRMATION_NOTE,
    "",
    `## ${GETTING_STARTED_HEADING}`,
    "",
    "An MCP tool's name is the action's with `_` in place of the dot.",
    "",
    ...gettingStartedSteps((action) => action.name).map((step, index) => `${index + 1}. ${step}`),
    "",
    "## Run it yourself",
    "",
    "- [Self-hosting](self-hosting.md): run Customer.lite on your own Cloudflare account.",
    "- [Self-hosting with Docker and Postgres](self-hosting-docker.md): run it as a Docker image on Postgres.",
    "",
    "## API actions",
    "",
    ...lines,
    "",
  ].join("\n");
}
