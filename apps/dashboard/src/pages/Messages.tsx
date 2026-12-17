// SPDX-License-Identifier: AGPL-3.0-only
import { Fragment, useMemo, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { LoadMore, usePagedList } from "../project/paged-list";
import { NoProject } from "../project/NoProject";
import { type Message, type Page, type Refusal, refusalOf } from "../project/project-client";
import { type ProjectAnswer, useProjectClient, useProjectRead } from "../project/project-read";
import { Refresh } from "../project/Refresh";
import { readRefusal } from "../project/refusals";
import { PageHeader } from "../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../ui/states";
import { AuthorText } from "../workflows";
import { CodeInWords } from "./messages/message-status";
import {
  ENGAGEMENT_WORDS,
  mayHaveBeenSent,
  REASON_WORDS,
  stateWords,
} from "./messages/message-codes";
import {
  isFiltered,
  messagesPath,
  readMessagesLink,
  type GivenNumbers,
  type MessageFilters,
} from "./messages/message-list-link";
import { MessageFilterControls } from "./messages/MessageFilterControls";
import { MessageTable } from "./messages/MessageTable";
import { periodInWords, wordsZone } from "./messages/period-words";

// The project's messages that the link's filters name (DESIGN.md, "Customers, Customer, Message
// and Events"), newest created first, a page at a time. messages.list checks most filters on the
// messages it reads, so a page can hold none and still have more after it: the page reads one
// more only when Load more asks.

const ALL_MESSAGES = <Link to="/messages">Show all messages</Link>;

/** What the server said of each filter it refused. */
type Refused = { refused: NonNullable<Refusal["issues"]> };

/** The first page `read` reads, or what the server refused of the link's filters. */
async function firstPage(read: () => Promise<Page<Message>>): Promise<Page<Message> | Refused> {
  try {
    return await read();
  } catch (error) {
    const refusal = refusalOf(error);
    // Only a link can name what the list does not take, such as one changed by hand.
    if (refusal?.code === "validation_error") return { refused: refusal.issues ?? [] };
    throw error;
  }
}

export function Messages() {
  const [params] = useSearchParams();
  const { filters, timeZone, given } = readMessagesLink(params);
  // The filters as the link writes them name the read: another link reads afresh.
  const key = `messages:${messagesPath(filters)}`;
  const { state, reload, refresh } = useProjectRead(key, (client, projectId) =>
    firstPage(() => client.listMessages(projectId, filters)),
  );
  const refused = state.status === "ready" && "refused" in state.data ? state.data.refused : null;
  const filtered = isFiltered(filters) && refused === null;

  let body: ReactNode;
  if (refused !== null) {
    body = (
      <div className="stack-tight">
        <FilterLine filters={filters} timeZone={timeZone} given={given} />
        <EmptyState
          title="The list does not take these filters"
          action={
            <ul className="refused-filters" aria-label="What the server refused">
              {refused.map((issue, index) => (
                <li key={index}>
                  <span className="mono">{issue.path}</span>: {issue.message}
                </li>
              ))}
            </ul>
          }
        />
      </div>
    );
  } else if (state.status === "ready" && !("refused" in state.data)) {
    // Keyed, so the pages read for one link never join another's.
    body = (
      <MessagesView
        key={`${state.projectId}/${key}`}
        answer={{ ...state, data: state.data }}
        onRefresh={refresh}
        filters={filters}
        timeZone={timeZone}
        given={given}
      />
    );
  } else if (state.status === "no-project") {
    body = <NoProject />;
  } else if (state.status === "loading") {
    body = <LoadingState label="Loading the messages" />;
  } else if (state.status === "error") {
    body = (
      <ErrorState title="Could not load the messages" onRetry={reload}>
        {readRefusal(state.code)}
      </ErrorState>
    );
  }
  return (
    <>
      <PageHeader
        title="Messages"
        description={
          filtered
            ? "The project's messages these filters select, newest first."
            : "The project's messages, newest first, and what happened to each."
        }
      />
      {state.status === "no-project" ? null : (
        <MessageFilterControls filters={filters} timeZone={timeZone} />
      )}
      {body}
    </>
  );
}

function MessagesView({
  answer,
  onRefresh,
  filters,
  timeZone,
  given,
}: {
  answer: ProjectAnswer<Page<Message>>;
  onRefresh: () => void;
  filters: MessageFilters;
  timeZone: string | null;
  given: GivenNumbers;
}) {
  const { projectId } = answer;
  const client = useProjectClient();
  const list = usePagedList(answer.data, (cursor) =>
    client.listMessages(projectId, { ...filters, cursor }),
  );
  const filtered = isFiltered(filters);
  let empty: ReactNode;
  if (list.hasMore) {
    empty = (
      <EmptyState title="None of the messages read so far match these filters">
        Older messages may match. Load more reads them.
      </EmptyState>
    );
  } else if (filtered) {
    // The line above the list has the link to all messages.
    empty = <EmptyState title="No messages match these filters" />;
  } else {
    empty = (
      <EmptyState title="No messages yet">
        A message appears here when a live workflow sends to a customer, or skips them.
      </EmptyState>
    );
  }
  return (
    <div className="stack-tight">
      <Refresh answer={answer} onRefresh={onRefresh} what="messages" />
      {filtered ? <FilterLine filters={filters} timeZone={timeZone} given={given} /> : null}
      <MessageTable
        caption="Messages"
        messages={list.items}
        withCustomer={filters.customerId === undefined}
        withWorkflow={filters.workflowId === undefined}
        withVersion={filters.version === undefined}
        showEstimateNote={
          filters.engagement?.endsWith("opened") || filters.engagement?.endsWith("clicked")
        }
        empty={empty}
      />
      <LoadMore list={list} noun={["message", "messages"]} afterEmptyPage={afterEmptyPage} />
    </div>
  );
}

/**
 * What a click of Load more that added no rows did. With rows on screen it says none of those read
 * matched; with none, the empty state already says so, and the line says only what was read.
 */
function afterEmptyPage({ shown, hasMore }: { shown: number; hasMore: boolean }): string {
  if (shown === 0) return hasMore ? "Read the next older messages." : "Read to the oldest message.";
  return hasMore
    ? "None of the next messages read matched. Load more reads older ones."
    : "None of the next messages read matched, and there are no older ones.";
}

/** The filters in words, then the way to all messages. */
function FilterLine(props: {
  filters: MessageFilters;
  timeZone: string | null;
  given: GivenNumbers;
}) {
  return (
    <p className="message-filters">
      <FilterWords {...props} /> · {ALL_MESSAGES}
    </p>
  );
}

/**
 * The filters in words: "Bounced · from welcome (v3) · Oct 24 to Nov 22, 2026". The parts are set
 * apart by dots, as in the Delivery period line: a comma would sit after the tint of an ID and
 * read as a space before it. IDs are the link's, so they are tinted as author text. A period's
 * days are said in the zone the link names, as the figure it came from counted them; in the
 * browser's when it names none; and in UTC, saying so, when it names one this browser does not
 * know. A period or version that is no instant or number is said as the link names it. A state
 * and reason whose message may have been sent say so (ADR 0012).
 */
function FilterWords({
  filters,
  timeZone,
  given,
}: {
  filters: MessageFilters;
  timeZone: string | null;
  given: GivenNumbers;
}) {
  const zone = useMemo(() => wordsZone(timeZone), [timeZone]);
  const { engagement, state, reason, workflowId, version, stepId, customerId, from, to } = filters;
  const parts: ReactNode[] = [];
  if (engagement !== undefined) {
    parts.push(<CodeInWords code={engagement} words={ENGAGEMENT_WORDS} />);
  }
  if (state !== undefined || reason !== undefined) {
    const word = state === undefined ? "Any state" : (stateWords(state) ?? state);
    // Only a failure carries a reason whose message may have been sent.
    const maybeSent = mayHaveBeenSent(state ?? "failed", reason ?? null);
    parts.push(
      <span>
        {reason === undefined ? word : `${word}: `}
        {reason === undefined ? null : <CodeInWords code={reason} words={REASON_WORDS} />}
        {maybeSent ? " (may have been sent)" : null}
      </span>,
    );
  }
  if (workflowId !== undefined) {
    parts.push(
      <span>
        from <AuthorText mono>{workflowId}</AuthorText>
        {version === undefined
          ? null
          : Number.isInteger(version)
            ? ` (v${version})`
            : ` (version ${given.version})`}
      </span>,
    );
  }
  if (stepId !== undefined) {
    parts.push(
      <span>
        step <AuthorText mono>{stepId}</AuthorText>
      </span>,
    );
  }
  if (customerId !== undefined) {
    parts.push(
      <span>
        to <AuthorText mono>{customerId}</AuthorText>
      </span>,
    );
  }
  if (from !== undefined && to !== undefined) {
    const days = periodInWords(from, to, zone);
    parts.push(
      days === null ? (
        <span>{`the period from ${given.from} to ${given.to}, as the link names it`}</span>
      ) : (
        <span>
          {days}
          {zone.unknown ? " (in UTC: the link's time zone is not known)" : null}
        </span>
      ),
    );
  }
  return (
    <span>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index === 0 ? null : " · "}
          {part}
        </Fragment>
      ))}
    </span>
  );
}
