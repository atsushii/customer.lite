// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Message } from "../../project/project-client";
import { formatDateTime } from "../../ui/format";
import { Table } from "../../ui/Table";
import { CustomerLink } from "../customers/CustomerLink";
import { mayHaveBeenSent } from "./message-codes";
import { Delivery, EngagementNote, MessageState } from "./message-status";
import {
  MessageStep,
  MessageVersion,
  MessageWorkflow,
  UnrecordedWorkflowNote,
} from "./message-workflow";

/**
 * Messages, newest first as the API lists them: when each was created, linked to its page, then
 * its state with its reason, its delivery result with its strongest engagement under it, and
 * its step, the outcome first so it stays in view where the table scrolls, and first under the
 * time where it stacks. A list of more than one
 * customer's messages has a Customer column after the delivery, and of more than one workflow's
 * a Workflow column with each message's version; one workflow's messages of more than one
 * version, a Version column. The workflow
 * links the version its run pinned, and the step links that version with the step open; a line
 * under the table says why a message has no workflow, when one has none.
 */
export function MessageTable({
  caption,
  messages,
  withCustomer,
  withWorkflow,
  withVersion = false,
  showEstimateNote = false,
  empty,
}: {
  caption: string;
  messages: readonly Message[];
  withCustomer: boolean;
  withWorkflow: boolean;
  /** Without the Workflow column, whether to show the version each message's run pinned. */
  withVersion?: boolean;
  showEstimateNote?: boolean;
  empty: ReactNode;
}) {
  const versionColumn = withVersion && !withWorkflow;
  return (
    <>
      <Table
        stackWhenNarrow
        caption={caption}
        columns={[
          // The outcome first, so it stays in view where the table scrolls in its frame.
          "Created",
          "State",
          "Delivery",
          ...(withCustomer ? ["Customer"] : []),
          ...(withWorkflow ? ["Workflow"] : []),
          ...(versionColumn ? ["Version"] : []),
          "Step",
        ]}
        rowKeys={messages.map((message) => message.id)}
        rows={messages.map((message) => [
          // A message has no name, and its ID is too long for a column: its time opens its page.
          <Link className="numeric message-link" to={`/messages/${encodeURIComponent(message.id)}`}>
            {/* The spaces are their own text, so the name reads "Message of Nov 4, …", not "ofNov".
              The step and the customer tell apart two messages of the same minute. */}
            <span className="visually-hidden">Message of</span> {formatDateTime(message.createdAt)}
            <span className="visually-hidden">
              {`, step ${message.stepId}${withCustomer ? `, to ${message.customerId}` : ""}`}
            </span>
          </Link>,
          <span>
            <MessageState message={message} />
            {/* ADR 0012: an unknown outcome is never shown as a send that did not happen. */}
            {mayHaveBeenSent(message.state, message.reason) ? " (may have been sent)" : null}
          </span>,
          <Delivery status={message.deliveryStatus} facts={message.facts} />,
          ...(withCustomer ? [<CustomerLink id={message.customerId} />] : []),
          // The workflow links the version the run pinned, and the step that version's step.
          ...(withWorkflow ? [<MessageWorkflow message={message} />] : []),
          ...(versionColumn ? [<MessageVersion message={message} />] : []),
          <MessageStep message={message} />,
        ])}
        empty={empty}
      />
      <UnrecordedWorkflowNote messages={messages} />
      <EngagementNote messages={messages} always={showEstimateNote} />
    </>
  );
}
