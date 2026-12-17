// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";
import { NoProject } from "../../project/NoProject";
import type { MessageWithRunLog } from "../../project/project-client";
import { type ProjectAnswer, useProjectRead } from "../../project/project-read";
import { Refresh } from "../../project/Refresh";
import { readRefusal } from "../../project/refusals";
import { formatDateTime } from "../../ui/format";
import { PageHeader, Section, SummaryItem } from "../../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { AuthorText } from "../../workflows";
import { CustomerLink } from "../customers/CustomerLink";
import { Delivery, EngagementNote, MessageState } from "./message-status";
import { MessageRetryNote } from "./message-retry";
import { MessageVerdict } from "./message-verdict";
import { MessageStep, MessageWorkflow, UnrecordedWorkflowNote } from "./message-workflow";
import { StepLog } from "./step-log";

/**
 * One message: whether the customer got it and why not, its send state and delivery result,
 * and the step log of its run.
 */
export function MessageDetail() {
  const { messageId = "" } = useParams();
  const { state, reload, refresh } = useProjectRead(`message:${messageId}`, (client, projectId) =>
    client.getMessage(projectId, messageId),
  );

  // `messages.get` takes only the ID, so a refused input is an ID that names no message.
  const missing =
    state.status === "error" && (state.code === "not_found" || state.code === "validation_error");
  if (state.status === "no-project" || missing) {
    return <MessageNotFound messageId={messageId} noProject={state.status === "no-project"} />;
  }
  let body: ReactNode;
  if (state.status === "ready") body = <MessageBody answer={state} onRefresh={refresh} />;
  else if (state.status === "loading") body = <LoadingState label="Loading the message" />;
  else {
    body = (
      <ErrorState title="Could not load the message" onRetry={reload}>
        {readRefusal(state.code)}
      </ErrorState>
    );
  }
  return (
    <>
      {/* One header while the message loads and once it is here, so the heading keeps the focus
          a navigation gave it. */}
      <PageHeader
        title="Message"
        description={
          state.status === "ready" ? (
            // The message's own ID, which the server made: plain mono, as an ID on its own.
            <span className="mono">{state.data.id}</span>
          ) : (
            // The ID is the address bar's, not yet a message's: tinted, as in "Message not found".
            <AuthorText mono>{messageId}</AuthorText>
          )
        }
      />
      {body}
    </>
  );
}

function MessageNotFound({ messageId, noProject }: { messageId: string; noProject: boolean }) {
  return (
    <>
      <PageHeader title="Message not found" />
      {noProject ? (
        <NoProject />
      ) : (
        <EmptyState title="No such message">
          This workspace&apos;s project has no message <AuthorText mono>{messageId}</AuthorText>.
          The project&apos;s messages are listed under <Link to="/messages">Messages</Link>.
        </EmptyState>
      )}
    </>
  );
}

function MessageBody({
  answer,
  onRefresh,
}: {
  answer: ProjectAnswer<MessageWithRunLog>;
  onRefresh: () => void;
}) {
  const message = answer.data;
  return (
    <>
      <Refresh answer={answer} onRefresh={onRefresh} what="message" />
      <MessageVerdict message={message} />
      <MessageRetryNote message={message} />
      <ul className="summary-list message-summary" aria-label="Summary">
        <SummaryItem label="State">
          <MessageState message={message} />
        </SummaryItem>
        <SummaryItem label="Delivery">
          <Delivery status={message.deliveryStatus} facts={message.facts} />
        </SummaryItem>
        <SummaryItem label="Customer">
          <CustomerLink id={message.customerId} />
        </SummaryItem>
        <SummaryItem label="Workflow">
          <MessageWorkflow message={message} />
        </SummaryItem>
        <SummaryItem label="Step">
          <MessageStep message={message} />
        </SummaryItem>
        <SummaryItem label="Attempts">
          <span className="numeric">{message.attemptCount}</span>
        </SummaryItem>
        <SummaryItem label="Created">
          <span className="numeric">{formatDateTime(message.createdAt)}</span>
        </SummaryItem>
        <SummaryItem label="Updated">
          <span className="numeric">{formatDateTime(message.updatedAt)}</span>
        </SummaryItem>
      </ul>
      <UnrecordedWorkflowNote messages={[message]} />
      <EngagementNote messages={[message]} />
      <RecordedLinkClicks engagements={message.engagements} />
      <Section title="Step log">
        <StepLog entries={message.runLog} ownStepId={message.stepId} />
      </Section>
    </>
  );
}

function RecordedLinkClicks({ engagements }: { engagements: MessageWithRunLog["engagements"] }) {
  const clicks = new Map<number, number>();
  let total = 0;
  for (const { kind, linkIndex, reason } of engagements) {
    if (kind !== "click" || linkIndex === null || reason === "decoy") continue;
    clicks.set(linkIndex, (clicks.get(linkIndex) ?? 0) + 1);
    total++;
  }
  if (total === 0) return null;
  const links = [...clicks].sort(([left, a], [right, b]) => b - a || left - right);
  return (
    <Section title="Recorded link clicks">
      <p>{`${total} recorded ${total === 1 ? "click" : "clicks"} across ${links.length} distinct ${links.length === 1 ? "link" : "links"} in this message.`}</p>
      <ol>
        {links.map(([index, count]) => (
          <li key={index}>{`Link ${index + 1} · ${count} ${count === 1 ? "click" : "clicks"}`}</li>
        ))}
      </ol>
      <p className="muted">
        Links are numbered by position in this email. Counts include recorded machine clicks.
        Tracking deduplicates requests and limits records per message. Unique readers and
        destination URLs are unavailable.
      </p>
    </Section>
  );
}
