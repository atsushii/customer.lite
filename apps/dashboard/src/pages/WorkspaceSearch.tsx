// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { Link } from "react-router";
import { MAX_EMAIL, MAX_PAGE } from "../project/project-client";
import { useProjectRead } from "../project/project-read";
import { Button } from "../ui/Button";
import { PageHeader } from "../ui/layout";
import { workspacesErrorCode } from "../workspaces/workspaces-client";
import { AuthorId, AuthorText } from "../workflows";
import { useRereadAfterRefusal } from "../workspaces/reread";

import { CustomerLink } from "./customers/CustomerLink";
import { workflowPath } from "./workflows/paths";

async function optionalMatch<T>(lookup: Promise<T>, reread: (error: unknown) => void) {
  try {
    return await lookup;
  } catch (error) {
    if (workspacesErrorCode(error) === "validation_error") return null;
    if (workspacesErrorCode(error) === "not_found") {
      reread(error);
      return null;
    }
    throw error;
  }
}

function SearchResults({ query }: { query: string }) {
  const [expanded, setExpanded] = useState(false);
  const reread = useRereadAfterRefusal();
  const { state, reload } = useProjectRead(query, async (client, projectId) => {
    // One unavailable read must not hide a successful match from another group.
    const missing: string[] = [];
    async function group<T>(label: string, request: Promise<T>): Promise<T | null> {
      try {
        return await request;
      } catch (error) {
        const code = workspacesErrorCode(error);
        if (code === "forbidden" || code === "unauthorized" || code === "not_found") throw error;
        missing.push(label);
        return null;
      }
    }
    const [workflows, customer, message] = await Promise.all([
      group("workflows", client.searchWorkflows(projectId, query)),
      query.length <= MAX_EMAIL && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(query)
        ? group("customers", optionalMatch(client.getCustomerByEmail(projectId, query), reread))
        : null,
      /^msg_[a-f0-9]{32}$/.test(query)
        ? group("messages", optionalMatch(client.getMessage(projectId, query), reread))
        : null,
    ]);
    return {
      missing,
      limited: workflows?.hasMore === true,
      workflows: workflows?.workflows ?? [],
      customer,
      message,
    };
  });
  if (state.status === "loading") return <p role="status">Searching…</p>;
  if (state.status === "no-project") return <p>This workspace has no project yet.</p>;
  if (state.status === "error")
    return (
      <div role="alert">
        Could not search this workspace. <Button onClick={reload}>Try again</Button>
      </div>
    );
  const { workflows, customer, message } = state.data;
  const count = workflows.length + Number(Boolean(customer)) + Number(Boolean(message));
  const empty = count === 0;
  return (
    <div className="stack" aria-label="Search results">
      {state.data.missing.length > 0 && (
        <div role="alert">
          Could not search {state.data.missing.join(", ")}.{" "}
          <Button onClick={reload}>Try again</Button>
        </div>
      )}
      {empty && state.data.missing.length === 0 && (
        <p role="status">
          {state.data.limited
            ? "No matches in the searched records."
            : "No matches in this workspace."}
        </p>
      )}
      {state.data.limited && (
        <p>
          Showing the {MAX_PAGE} most recent matches. Enter a more specific workflow name to narrow
          the results.
        </p>
      )}
      {!empty && (
        <p role="status">
          {count} {count === 1 ? "match" : "matches"}
        </p>
      )}
      {customer && (
        <section>
          <h2>Customer</h2>
          {customer.id.includes("@") ? (
            <>
              <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                <AuthorText>{customer.id}</AuthorText>
              </Button>
              {expanded && (
                <dl aria-label="Customer details">
                  <dt>Email</dt>
                  <dd>{customer.email}</dd>
                  <dt>Subscription</dt>
                  <dd>{customer.unsubscribed ? "Unsubscribed" : "Subscribed"}</dd>
                  <dt>Attributes</dt>
                  <dd>
                    <AuthorText>{JSON.stringify(customer.attributes)}</AuthorText>
                  </dd>
                </dl>
              )}
            </>
          ) : (
            <CustomerLink id={customer.id} />
          )}
        </section>
      )}
      {workflows.length > 0 && (
        <section>
          <h2>Workflows</h2>
          <ul>
            {workflows.map((workflow) => (
              <li key={workflow.id}>
                <Link to={workflowPath(workflow.id)}>
                  <AuthorText>{workflow.name}</AuthorText> · <AuthorId>{workflow.id}</AuthorId>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {message && (
        <section>
          <h2>Message</h2>
          <Link to={"/messages/" + encodeURIComponent(message.id)}>{message.id}</Link>
        </section>
      )}
    </div>
  );
}

export function WorkspaceSearch() {
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState("");

  return (
    <>
      <PageHeader title="Search workspace" />
      <form
        role="search"
        className="lookup"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(text.trim());
        }}
      >
        <div className="field">
          <label htmlFor="workspace-search-input">
            Customer email, workflow name or message ID
          </label>
          <input
            type="search"
            autoComplete="off"
            spellCheck={false}
            id="workspace-search-input"
            className="input"
            maxLength={MAX_EMAIL}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setSubmitted("");
            }}
          />
        </div>
        <Button type="submit" disabled={!text.trim()}>
          Search
        </Button>
      </form>
      {submitted && <SearchResults key={submitted} query={submitted} />}
    </>
  );
}
