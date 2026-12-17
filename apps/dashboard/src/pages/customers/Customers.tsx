// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { LoadMore, usePagedList } from "../../project/paged-list";
import { NoProject } from "../../project/NoProject";
import {
  MAX_EMAIL,
  MAX_EXTERNAL_ID,
  type Customer,
  type Page,
  type ProjectClient,
} from "../../project/project-client";
import { type ProjectAnswer, useProjectClient, useProjectRead } from "../../project/project-read";
import { Refresh } from "../../project/Refresh";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { formatDate } from "../../ui/format";
import { PageHeader } from "../../ui/layout";
import { Table } from "../../ui/Table";
import { useMounted } from "../../ui/use-mounted";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { useCurrentWorkspace, useWorkspacesClient } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { workspacesErrorCode } from "../../workspaces/workspaces-client";
import { AuthorText } from "../../workflows";
import { CustomerLink } from "./CustomerLink";
import { Subscription } from "./Subscription";

const listCustomers = (client: ProjectClient, projectId: string) => client.listCustomers(projectId);

/** The project's customers, newest first, and lookups by exact ID and by email. */
export function Customers() {
  const { state, reload, refresh } = useProjectRead("customers", listCustomers);
  return (
    <>
      {/* There from the start, so the heading does not move when the list arrives. */}
      <PageHeader
        title="Customers"
        actions={
          state.status === "no-project" ? undefined : (
            <div className="lookups">
              <Lookup />
              <EmailLookup />
            </div>
          )
        }
      />
      {state.status === "loading" ? <LoadingState label="Loading the customers" /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the customers" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
      {state.status === "no-project" ? <NoProject /> : null}
      {state.status === "ready" ? <CustomerList answer={state} onRefresh={refresh} /> : null}
    </>
  );
}

function CustomerList({
  answer,
  onRefresh,
}: {
  answer: ProjectAnswer<Page<Customer>>;
  onRefresh: () => void;
}) {
  const client = useProjectClient();
  const customers = usePagedList(answer.data, (cursor) =>
    client.listCustomers(answer.projectId, cursor),
  );
  return (
    <div className="stack-tight">
      <Refresh answer={answer} onRefresh={onRefresh} what="customers" />
      <Table
        stackWhenNarrow
        caption="Customers"
        columns={["Customer", "Email", "Subscription", "Created", "Updated"]}
        rowKeys={customers.items.map((customer) => customer.id)}
        rows={customers.items.map((customer) => [
          <CustomerLink id={customer.id} />,
          customer.email === null ? (
            <span className="muted">No email</span>
          ) : (
            <AuthorText among="author-values">{customer.email}</AuthorText>
          ),
          <Subscription customer={customer} />,
          <span className="numeric">{formatDate(customer.createdAt)}</span>,
          <span className="numeric">{formatDate(customer.updatedAt)}</span>,
        ])}
        empty={
          <EmptyState title="No customers yet">
            Your app adds customers with <code>customers.upsert</code>.
          </EmptyState>
        }
      />
      <LoadMore list={customers} noun={["customer", "customers"]} />
    </div>
  );
}

/** Opens a customer by their exact external ID, through `customers.get` on their page. */
function Lookup() {
  const navigate = useNavigate();
  const inputId = useId();
  const hintId = useId();
  const [id, setId] = useState("");
  // The ID exactly as typed: an ID may start or end with a space. Only spaces name no one.
  const empty = id.trim() === "";
  return (
    <form
      className="lookup"
      onSubmit={(event) => {
        event.preventDefault();
        if (!empty) void navigate(`/customers/${encodeURIComponent(id)}`);
      }}
    >
      <div className="field">
        <span className="lookup-label">
          <label htmlFor={inputId}>Customer ID</label>
          <span className="field-hint" id={hintId}>
            The exact ID your app gave the customer.
          </span>
        </span>
        <input
          id={inputId}
          className="input input-mono"
          value={id}
          aria-describedby={hintId}
          autoComplete="off"
          maxLength={MAX_EXTERNAL_ID}
          spellCheck={false}
          onChange={(event) => setId(event.target.value)}
        />
      </div>
      <Button type="submit" disabled={empty}>
        Open
      </Button>
    </form>
  );
}

type EmailLookupState =
  | { status: "idle" | "finding" | "not-found" | "invalid" | "no-project" }
  | { status: "error"; message: string };

/** What the email lookup says under its field, by its state; nothing while idle. */
function emailLookupResult(lookup: EmailLookupState): string | null {
  switch (lookup.status) {
    case "idle":
      return null;
    case "finding":
      return "Looking up…";
    case "not-found":
      return "No customer has this email.";
    case "invalid":
      return "Enter one email address, such as ada@example.com.";
    case "no-project":
      return "This workspace has no project yet.";
    case "error":
      return `Could not look the email up. ${lookup.message}`;
  }
}

/**
 * Opens the customer of an email through `customers.getByEmail`: the newest created one with it,
 * whatever its case. The email stays in this form's state alone, never in the URL (ADR 0032).
 */
function EmailLookup() {
  const navigate = useNavigate();
  const workspace = useCurrentWorkspace();
  const workspaces = useWorkspacesClient();
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  const inputId = useId();
  const hintId = useId();
  const [email, setEmail] = useState("");
  const [lookup, setLookup] = useState<EmailLookupState>({ status: "idle" });
  // Only the answer to the latest lookup of the email on screen counts, and none once the page
  // is gone.
  const generation = useRef(0);
  const mounted = useMounted();
  const typed = email.trim();

  async function find() {
    const started = ++generation.current;
    const current = () => mounted() && started === generation.current;
    setLookup({ status: "finding" });
    try {
      // The project of the workspace on screen, looked up each time, as the page's reads do.
      const [project] = await workspaces.listProjects(workspace.id);
      if (project === undefined) {
        if (current()) setLookup({ status: "no-project" });
        return;
      }
      const customer = await client.getCustomerByEmail(project.id, typed);
      if (current()) void navigate(`/customers/${encodeURIComponent(customer.id)}`);
    } catch (error) {
      if (!current()) return;
      const code = workspacesErrorCode(error);
      if (code === "not_found") setLookup({ status: "not-found" });
      else if (code === "validation_error") setLookup({ status: "invalid" });
      else setLookup({ status: "error", message: readRefusal(code) });
      // not_found is also the answer once the user is no longer in the workspace, so every
      // refusal reads the workspaces again, as the page's reads do.
      reread(error);
    }
  }

  return (
    <form
      className="lookup"
      noValidate
      aria-busy={lookup.status === "finding"}
      onSubmit={(event) => {
        event.preventDefault();
        if (typed !== "") void find();
      }}
    >
      <div className="field">
        <span className="lookup-label">
          <label htmlFor={inputId}>Email</label>
          <span className="field-hint" id={hintId}>
            Any case. The newest customer with it opens.
          </span>
        </span>
        <input
          id={inputId}
          className="input"
          type="email"
          value={email}
          aria-describedby={hintId}
          autoComplete="off"
          maxLength={MAX_EMAIL}
          spellCheck={false}
          onChange={(event) => {
            generation.current++;
            setEmail(event.target.value);
            setLookup({ status: "idle" });
          }}
        />
      </div>
      <Button type="submit" disabled={typed === "" || lookup.status === "finding"}>
        Find
      </Button>
      <div className="lookup-result" role="status">
        {emailLookupResult(lookup)}
      </div>
    </form>
  );
}
