// SPDX-License-Identifier: AGPL-3.0-only
import {
  MESSAGE_EVENT_TYPES,
  WEBHOOK_TEST_EVENT_TYPE,
  apiActions,
  errorStatus,
  mcpToolName,
  workflowDefinitionSchema,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

// The hand-written guides in docs/ (the docs home, the top-level pages, and docs/concepts/)
// describe only what is built. These checks keep the facts they share with the registry
// from drifting: the error codes and their statuses, the action and tool names, the
// enumerations they list, and the JSON examples they show. The generated reference has its
// own check (docs.test.ts), and the architecture document is background, not a guide.
// Limits that are settings of apps/workers (such as MAX_WORKSPACES_PER_USER) are not
// checked here: a surface does not depend on the app.
const pages = import.meta.glob<string>(
  ["../../../docs/*.md", "../../../docs/concepts/*.md", "!../../../docs/architecture.md"],
  { query: "?raw", import: "default", eager: true },
);
const guides = Object.entries(pages).map(([path, text]) => ({
  rel: path.replace("../../../docs/", ""),
  text,
}));
const guide = (rel: string) => guides.find((g) => g.rel === rel)?.text ?? "";

const actionNames = new Set(apiActions.map((action) => action.name));
const toolNames = new Set(apiActions.map(mcpToolName));
const resources = [...new Set(apiActions.map((action) => action.name.split(".")[0]))];

function action(name: string) {
  const found = apiActions.find((a) => a.name === name);
  if (!found) throw new Error(`no action ${name}`);
  return found;
}

/** The options of an enum field of an action's output (or of a nested object of it). */
function outputEnum(name: string, ...path: string[]): string[] {
  let schema = action(name).output as z.ZodType;
  for (const key of path) {
    schema = (schema as unknown as { shape: Record<string, z.ZodType> }).shape[key]!;
    while ("unwrap" in schema && typeof schema.unwrap === "function")
      schema = schema.unwrap() as z.ZodType;
  }
  return (schema as unknown as { options: string[] }).options;
}

/** Strips fenced code blocks, at any indentation, from a Markdown text. */
const withoutFences = (markdown: string) =>
  markdown.replace(/^([ \t]*)(`{3,}|~{3,})[\s\S]*?^\1\2[`~]*[ \t]*$/gm, "");

/** Every inline code span of a Markdown text, fenced blocks excluded. */
function codeSpans(markdown: string): string[] {
  return [...withoutFences(markdown).matchAll(/`([^`\n]+)`/g)].map(([, span]) => span ?? "");
}

/** The code spans of the one line that starts with `start`. */
function spansOfLine(markdown: string, start: string): string[] {
  const line = markdown.split("\n").find((l) => l.startsWith(start));
  if (line === undefined) throw new Error(`no line starts with ${start}`);
  return codeSpans(line);
}

/** Every ```json block, at any indentation, parsed. */
function jsonBlocks(markdown: string): unknown[] {
  return [...markdown.matchAll(/^([ \t]*)```json\n([\s\S]*?)^\1```[ \t]*$/gm)].map(
    ([, indent = "", body = ""]) =>
      JSON.parse(
        body
          .split("\n")
          .map((line) => line.slice(indent.length))
          .join("\n"),
      ) as unknown,
  );
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

describe("the hand-written guides", () => {
  it("are found", () => {
    expect(guides.map((g) => g.rel)).toEqual(
      expect.arrayContaining(["README.md", "quickstart.md", "errors-and-limits.md"]),
    );
  });

  it("list every error code with its HTTP status, and no other", () => {
    const rows = [
      ...guide("errors-and-limits.md").matchAll(/^- \*\*`([a-z_]+)`\*\* \((\d{3})\):/gm),
    ].map(([, code, status]) => [code, Number(status)]);
    const expected = [...Object.entries(errorStatus), ["internal_error", 500]];
    expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(expected));
    expect(rows).toHaveLength(expected.length);
  });

  it("name only actions and MCP tools that exist", () => {
    // Every `a.b` span is an action, unless it is one of these event or file names.
    // Event names in code spans: an example events.track name, and the webhook event types.
    const notActions = new Set<string>([
      "user.signed_up",
      "project.created",
      "llms.txt",
      "docker-compose.yml",
      "package.json",
      ...MESSAGE_EVENT_TYPES,
      WEBHOOK_TEST_EVENT_TYPE,
    ]);
    const tool = new RegExp(`^(${resources.join("|")})_[a-zA-Z]+$`);
    let checked = 0;
    for (const { rel, text } of guides) {
      for (const span of codeSpans(text)) {
        if (/^[a-z][\w-]*\.[a-z][\w-]*$/i.test(span) && !notActions.has(span)) {
          expect(actionNames, `${rel}: ${span}`).toContain(span);
          checked++;
        }
        if (tool.test(span)) {
          expect(toolNames, `${rel}: ${span}`).toContain(span);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("list exactly the message states, delivery results, and approval statuses", () => {
    const sending = guide("concepts/sending.md");
    const states = [...sending.matchAll(/^\| `([a-z_]+)` \|/gm)].map(([, state]) => state);
    expect(states.sort()).toEqual([...outputEnum("messages.get", "state")].sort());
    const deliveries = spansOfLine(sending, "`deliveryStatus` is what").filter(
      (span) => span !== "deliveryStatus" && span !== "metrics.get",
    );
    expect(deliveries.sort()).toEqual([...outputEnum("messages.get", "deliveryStatus")].sort());
    const approvals = spansOfLine(sending, "- `sendApprovals.get` shows its status").filter(
      (span) => span !== "sendApprovals.get",
    );
    expect(approvals.sort()).toEqual([...outputEnum("sendApprovals.get", "status")].sort());
  });

  it("show only workflow definitions and previews the API accepts, as written", () => {
    let definitions = 0;
    let previews = 0;
    for (const { rel, text } of guides) {
      for (const value of jsonBlocks(text)) {
        if (!isObject(value)) continue;
        if ("trigger" in value) {
          // Parsed back unchanged, so an example with a key the API drops fails too.
          expect(workflowDefinitionSchema.parse(value), rel).toEqual(value);
          definitions++;
        }
        if (value.status === "confirmation_required") {
          const parsed = action("workflows.activate").output.safeParse(value);
          expect(parsed.error?.issues ?? [], rel).toEqual([]);
          previews++;
        }
      }
    }
    expect(definitions).toBeGreaterThan(0);
    expect(previews).toBeGreaterThan(0);
  });
});
