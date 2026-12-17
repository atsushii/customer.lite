// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from "react-router";
import { mcpOAuthOn } from "../mcp-oauth";
import { mcpAddCommand } from "../mcp-url";
import type { ProjectRead } from "../project/project-read";
import { CopyableText } from "../ui/CopyableText";
import { useCurrentWorkspace } from "../workspaces/current-workspace";

/**
 * Your assistant (DESIGN.md, "Overview"): the one way on the home to connect the user's AI
 * assistant, which authors the workflows over MCP, as Customer.io keeps its Agent within reach.
 * The dashboard cannot read whether Claude Code is connected, so it claims nothing about it: the
 * command is open while the project has nothing yet, and one press away once it has a workflow.
 * Where an assistant connects with a key, an admin whose project has no active key is asked for
 * one first; where MCP OAuth is on (ADR 0051), no key is needed.
 */
export function YourAssistant({
  progress,
  open,
}: {
  progress: ProjectRead<{ hasActiveKey: boolean | null }>;
  /** Whether the command starts open: while the project has nothing yet (the Overview decides). */
  open: boolean;
}) {
  const admin = useCurrentWorkspace().role === "admin";
  const signIn = mcpOAuthOn();
  // What an admin creates first. A workspace with no project yet has nothing to connect to, with a
  // key or a sign-in, and API keys creates the project with its first key; where an assistant
  // connects with a key, a project may have no active one. A member may not list keys, so is asked
  // for nothing, and keys that could not be listed ask for nothing either.
  const needs = !admin
    ? null
    : progress.status === "no-project"
      ? "project"
      : !signIn && progress.status === "ready" && progress.data.hasActiveKey === false
        ? "key"
        : null;
  const command = mcpAddCommand();
  return (
    <div className="stack-tight">
      <p>
        Your AI assistant writes and changes workflows over MCP. Saving never makes a version live:
        that is a separate, confirmed step.
      </p>
      {/* Open while the project has nothing yet, closed once it has: `open` is set again only
          when that changes, so in between it is the person's to open or close. */}
      <details className="assistant-connect" open={open}>
        <summary>Connect Claude Code</summary>
        <div className="assistant-connect-body">
          {needs === "project" ? (
            <p>
              This workspace has no project yet. Create its first API key in{" "}
              <Link to="/settings/api-keys">API keys</Link>, which creates the project; the key is
              shown once.
            </p>
          ) : needs === "key" ? (
            <p>
              This project has no active API key yet. Create one in{" "}
              <Link to="/settings/api-keys">API keys</Link> first; it is shown once.
            </p>
          ) : null}
          <p className="muted">
            {signIn
              ? "Add this MCP server to Claude Code; no API key is needed:"
              : admin
                ? "Add this MCP server to Claude Code, with a project API key:"
                : "Add this MCP server to Claude Code, with the project API key an admin gave you:"}
          </p>
          <CopyableText
            text={signIn ? command : `${command} --header "Authorization: Bearer <your API key>"`}
          />
          {signIn ? (
            <>
              <p className="muted">
                Then run <span className="mono">/mcp</span> in Claude Code and allow it in your
                browser, signing in if asked.
              </p>
              <p className="muted">
                <Link to="/settings/connected-assistants">Connected assistants</Link> lists the
                assistants you connected, and revokes them.
              </p>
            </>
          ) : null}
        </div>
      </details>
    </div>
  );
}
