// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { LoadMore, usePagedList, type PagedList } from "../../project/paged-list";
import { NoProject } from "../../project/NoProject";
import {
  MAX_EXTERNAL_ID,
  type Customer,
  type Message,
  type Page,
  type ProjectClient,
  type Run,
} from "../../project/project-client";
import { type ProjectAnswer, useProjectClient, useProjectRead } from "../../project/project-read";
import { Refresh } from "../../project/Refresh";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { formatDateTime } from "../../ui/format";
import { PageHeader, Section, SummaryItem } from "../../ui/layout";
import { Table } from "../../ui/Table";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { TabPanel, Tabs } from "../../ui/Tabs";
import { AuthorText } from "../../workflows";
import { VersionStepLink, WorkflowVersionLink } from "../workflows/version-links";
import { listedMessageVerdict, VerdictWords } from "../messages/message-verdict";
import { RunStatus } from "../runs/run-status";
import { RunTable } from "../runs/RunTable";
import { CustomerAttributesForm } from "./CustomerAttributesForm";
import {
  CustomerActivity,
  useActivity,
  type ActivityList,
  type ActivityFirstPages,
} from "./CustomerActivity";
import { Subscription } from "./Subscription";

interface CustomerRead {
  customer: Customer;
  /** The first page of the customer's messages and of their events, the newest first. */
  activity: ActivityFirstPages;
}

function readCustomer(customerId: string) {
  return async (client: ProjectClient, projectId: string): Promise<CustomerRead> => {
    const [customer, messages, events] = await Promise.all([
      client.getCustomer(projectId, customerId),
      client.listMessages(projectId, { customerId }),
      client.listEvents(projectId, { customerId }),
    ]);
    return { customer, activity: { messages, events } };
  };
}

/**
 * One customer: their subscription, their activity (messages and events), the workflows they are
 * or were in (read on their own), and their attributes.
 */
export function CustomerDetail() {
  const { customerId = "" } = useParams();
  const { state, reload, refresh } = useProjectRead(
    `customer:${customerId}`,
    readCustomer(customerId),
  );

  if (state.status === "ready") {
    // Keyed, so the events read for one customer never join another's.
    return (
      <CustomerView
        key={`${state.projectId}/${state.data.customer.id}`}
        answer={state}
        onRefresh={refresh}
      />
    );
  }
  // An ID longer than the API takes names no customer either.
  const missing =
    state.status === "error" &&
    (state.code === "not_found" ||
      (state.code === "validation_error" && customerId.length > MAX_EXTERNAL_ID));
  if (state.status === "no-project" || missing) {
    return <CustomerNotFound customerId={customerId} noProject={state.status === "no-project"} />;
  }
  return (
    <>
      {/* The ID is the address bar's, not yet a customer's: tinted, as in "Customer not found". */}
      <PageHeader title="Customer" description={<AuthorText mono>{customerId}</AuthorText>} />
      {state.status === "loading" ? <LoadingState label="Loading the customer" /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the customer" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
    </>
  );
}

function CustomerNotFound({ customerId, noProject }: { customerId: string; noProject: boolean }) {
  return (
    <>
      <PageHeader title="Customer not found" />
      {noProject ? (
        <NoProject />
      ) : (
        <EmptyState title="No such customer" action={<Link to="/customers">All customers</Link>}>
          This workspace&apos;s project has no customer <AuthorText mono>{customerId}</AuthorText>.
        </EmptyState>
      )}
    </>
  );
}

function CustomerView({
  answer,
  onRefresh,
}: {
  answer: ProjectAnswer<CustomerRead>;
  onRefresh: () => void;
}) {
  const { projectId } = answer;
  const [params] = useSearchParams();
  const tab = params.get("tab") === "attributes" ? "attributes" : "overview";
  const [visited, setVisited] = useState(() => new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));
  const [attributeFilter, setAttributeFilter] = useState("");
  const { activity: first } = answer.data;
  const [edited, setEdited] = useState<{
    customer: Customer;
    beforeRefresh?: CustomerRead;
  } | null>(null);
  // The write returns the customer. An explicit successful read replaces it, while a save
  // leaves the messages and events already loaded on Overview in place.
  const refreshed = edited?.beforeRefresh !== undefined && edited.beforeRefresh !== answer.data;
  if (refreshed) setEdited(null);
  const customer = (refreshed ? undefined : edited?.customer) ?? answer.data.customer;
  const client = useProjectClient();
  const activity = useActivity(first, {
    messages: (cursor) => client.listMessages(projectId, { customerId: customer.id, cursor }),
    events: (cursor) => client.listEvents(projectId, { customerId: customer.id, cursor }),
  });
  return (
    <>
      <PageHeader
        // Not the ID: an external ID is often an address, which the tab's name would show to anyone
        // who sees the screen, and the history's titles would keep.
        title="Customer"
        heading={<AuthorText mono>{customer.id}</AuthorText>}
      />
      <Refresh
        answer={answer}
        onRefresh={() => {
          if (edited !== null) setEdited({ ...edited, beforeRefresh: answer.data });
          onRefresh();
        }}
        what="customer"
      />
      <Tabs
        label="Customer"
        prefix="customer"
        selected={tab}
        tabs={[
          { id: "overview", label: "Overview", to: { search: "" } },
          { id: "attributes", label: "Attributes", to: { search: "?tab=attributes" } },
        ]}
      />
      {visited.has("overview") ? (
        <TabPanel prefix="customer" id="overview" selected={tab === "overview"}>
          <ul className="summary-list" aria-label="Summary">
            <SummaryItem label="Email">
              {customer.email === null ? (
                <span className="muted">No email</span>
              ) : (
                <AuthorText among="author-values">{customer.email}</AuthorText>
              )}
            </SummaryItem>
            <SummaryItem label="Subscription">
              <Subscription customer={customer} withTime />
            </SummaryItem>
            <SummaryItem label="Created">
              <span className="numeric">{formatDateTime(customer.createdAt)}</span>
            </SummaryItem>
            <SummaryItem label="Updated">
              <span className="numeric">{formatDateTime(customer.updatedAt)}</span>
            </SummaryItem>
          </ul>
          <CustomerHistory customerId={customer.id} projectId={projectId} activity={activity} />
          <Section title="Not shown yet">
            <p className="muted">
              Whether the address is suppressed after a bounce or complaint is not shown: no action
              reads it yet.
            </p>
          </Section>
        </TabPanel>
      ) : null}
      {visited.has("attributes") ? (
        <TabPanel prefix="customer" id="attributes" selected={tab === "attributes"}>
          <Section title="Attributes">
            <CustomerAttributesForm
              search={
                <input
                  type="search"
                  className="input"
                  aria-label="Find by attribute name"
                  placeholder="Find by attribute name"
                  value={attributeFilter}
                  onChange={(event) => setAttributeFilter(event.target.value)}
                />
              }
              customer={customer}
              projectId={projectId}
              onSaved={(saved) => setEdited({ customer: saved })}
            />
            <Attributes attributes={customer.attributes} filter={attributeFilter} />
          </Section>
        </TabPanel>
      ) : null}
    </>
  );
}

/**
 * The workflows the customer is or was in: their runs of every status, newest started first. They
 * are read on their own, so a failure is this section's alert and the rest of the page stays, with
 * Refresh and the time of the answer, 50 a page with Load more.
 */
const EMPTY_RUN_PAGE: Page<Run> = { items: [], nextCursor: null };

function CustomerHistory({
  customerId,
  projectId,
  activity,
}: {
  customerId: string;
  projectId: string;
  activity: ActivityList;
}) {
  const { state, reload, refresh } = useProjectRead(
    `customer-runs:${customerId}`,
    (client, projectId) => client.listRuns(projectId, { customerId }),
  );
  const client = useProjectClient();
  const list = usePagedList(state.status === "ready" ? state.data : EMPTY_RUN_PAGE, (cursor) => {
    return client.listRuns(projectId, { customerId, cursor });
  });
  const readState =
    state.status === "loading" ? (
      <LoadingState label="Loading the runs" />
    ) : state.status === "error" ? (
      <ErrorState title="Could not load the runs" onRetry={reload}>
        {readRefusal(state.code)}
      </ErrorState>
    ) : null;
  return (
    <>
      <Section title="Activity">
        <CustomerActivity
          customerId={customerId}
          activity={activity}
          trace={(eventId) =>
            state.status === "ready" ? (
              <EventTrace
                eventId={eventId}
                customerId={customerId}
                allRuns={list}
                allMessages={activity.messages}
              />
            ) : (
              <p className="muted">
                <a href="#customer-runs">Check the customer’s runs</a> for the latest read status.
              </p>
            )
          }
        />
      </Section>
      <Section title="Runs" id="customer-runs">
        {readState}
        {state.status === "ready" ? (
          <div className="stack-tight">
            <Refresh answer={state} onRefresh={refresh} what="runs" label="Refresh runs" />
            <RunTable
              caption={`Runs of ${customerId}`}
              runs={list.items}
              firstColumn="workflow"
              // No action: a test event for a real customer could start a send (DESIGN.md, States), and
              // the Activity section's empty state above already offers All workflows.
              empty={
                <EmptyState title="Not in any workflow yet">
                  A run starts when this customer sends a workflow&apos;s trigger event while a
                  version is live.
                </EmptyState>
              }
            />
            <LoadMore list={list} noun={["run", "runs"]} />
          </div>
        ) : null}
      </Section>
    </>
  );
}

/** Join the pages already read for this customer. More pages can add runs or messages. */
function EventTrace({
  eventId,
  customerId,
  allRuns,
  allMessages,
}: {
  eventId: string;
  customerId: string;
  allRuns: PagedList<Run>;
  allMessages: PagedList<Message>;
}) {
  const runs = allRuns.items.filter(
    (run) => run.eventId === eventId && run.customerId === customerId,
  );
  const messagesByRun = new Map<string, Message[]>();
  for (const message of allMessages.items) {
    if (message.customerId !== customerId) continue;
    const existing = messagesByRun.get(message.runId);
    if (existing) existing.push(message);
    else messagesByRun.set(message.runId, [message]);
  }
  return (
    <div className="stack-tight">
      {runs.length === 0 ? (
        <p>
          {allRuns.hasMore
            ? "No matching run among the records read so far."
            : "No matching run in the customer’s last run read."}
        </p>
      ) : null}
      {runs.map((run) => {
        const messages = messagesByRun.get(run.id) ?? [];
        return (
          <div key={run.id} className="stack-tight">
            <p>
              Run <AuthorText mono>{run.id}</AuthorText> ·{" "}
              <WorkflowVersionLink workflowId={run.workflowId} version={run.version} /> ·{" "}
              <RunStatus run={run} />
              {run.currentStepId === null ? null : (
                <>
                  {" "}
                  ·{" "}
                  <VersionStepLink
                    workflowId={run.workflowId}
                    version={run.version}
                    stepId={run.currentStepId}
                  />
                </>
              )}
            </p>
            {messages.map((message) => (
              <p key={message.id}>
                <Link
                  to={`/messages/${encodeURIComponent(message.id)}`}
                  aria-label={`Message of ${formatDateTime(message.createdAt)}, step ${message.stepId}`}
                >
                  Message
                </Link>
                {" · "}
                <VerdictWords verdict={listedMessageVerdict(message)} />
              </p>
            ))}
            {messages.length === 0 ? (
              <p className="muted">
                {allMessages.hasMore
                  ? "No matching message among the records read so far."
                  : "No message in the records read for this run."}
              </p>
            ) : null}
          </div>
        );
      })}
      {allRuns.hasMore ? (
        <>
          <p className="muted">
            <a href="#customer-runs">Read older runs</a> to check for more matches.
          </p>
        </>
      ) : null}
      {runs.length > 0 && allMessages.hasMore ? (
        <>
          <p className="muted">
            <a href="#customer-activity-pages">Read older activity</a> to check for more messages.
          </p>
        </>
      ) : null}
    </div>
  );
}

function Attributes({
  attributes,
  filter,
}: {
  attributes: Customer["attributes"];
  filter: string;
}) {
  const query = filter.trim().toLowerCase();
  const entries = Object.entries(attributes).filter(([key]) => key.toLowerCase().includes(query));
  return (
    <Table
      caption="Attributes"
      columns={["Attribute", "Value"]}
      rowKeys={entries.map(([name]) => name)}
      rows={entries.map(([name, value]) => [
        <AuthorText among="author-values" mono>
          {name}
        </AuthorText>,
        <AttributeValue value={value} />,
      ])}
      // No action: a test attribute would change a real customer (DESIGN.md, States).
      empty={
        query === "" ? (
          <EmptyState title="No attributes">
            Your app sets a customer&apos;s attributes with <code>customers.upsert</code>.
          </EmptyState>
        ) : (
          <EmptyState title="No matching attributes" />
        )
      }
    />
  );
}

/** A value longer than this, or with more lines, is shown clamped with a toggle. */
const PREVIEW_LINES = 3;
const PREVIEW_CHARS = 240;

/**
 * A string tinted as the app's, since the column mixes it with the dashboard's own JSON;
 * a number, boolean or null as JSON, in plain mono.
 */
function AttributeValue({ value }: { value: Customer["attributes"][string] }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  if (typeof value !== "string") return <span className="mono">{JSON.stringify(value)}</span>;
  const lines = value.split("\n").length;
  const long = lines > PREVIEW_LINES || value.length > PREVIEW_CHARS;
  // A value of more than one line keeps its line breaks in a block.
  if (!long) return <AuthorText block={lines > 1}>{value}</AuthorText>;
  return (
    <div className="attribute-value">
      <AuthorText block id={id} clamped={!expanded}>
        {value}
      </AuthorText>
      <Button
        size="small"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? "Show less" : "Show full value"}
      </Button>
    </div>
  );
}
