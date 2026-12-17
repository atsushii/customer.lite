// SPDX-License-Identifier: AGPL-3.0-only
import type { Message } from "../../project/project-client";
import { ENGAGEMENT_ESTIMATE_NOTE } from "../../tracking/hints";
import { Status } from "../../ui/Status";
import {
  deliveryWords,
  ENGAGEMENT_ROW_WORDS,
  isKnownDelivery,
  REASON_WORDS,
  stateTone,
  stateWords,
  strongestEngagement,
} from "./message-codes";

// A message's state and delivery result as a dot and a word, on Messages and on
// the message's page: a failure, bounce or complaint has the danger dot, Delivered the green one,
// and the rest a neutral one. A code this build does not know is shown as the API gives it, in
// mono.

/**
 * `code` in the words `words` has for it, then `after`. A code the dashboard does not know
 * yet is shown as the API gives it: the server's code, in mono.
 */
export function CodeInWords({
  code,
  words,
  after = "",
}: {
  code: string;
  words: Readonly<Record<string, string>>;
  after?: string;
}) {
  return Object.hasOwn(words, code) ? (
    <span>{`${words[code]}${after}`}</span>
  ) : (
    <span className="mono">{`${code}${after}`}</span>
  );
}

/** A message's state, with its reason: a skipped message always says why. */
export function MessageState({ message }: { message: Message }) {
  const word = stateWords(message.state);
  const reason = message.reason;
  const after = reason === null ? "" : ": ";
  return (
    <span className="message-state">
      {word === null ? (
        <span className="mono">{`${message.state}${after}`}</span>
      ) : (
        <Status tone={stateTone(message.state)}>{`${word}${after}`}</Status>
      )}
      {reason === null ? null : <CodeInWords code={reason} words={REASON_WORDS} />}
    </span>
  );
}

/**
 * What the provider reported after accepting the message, or None, then the message's strongest
 * engagement in a muted line under it: "opened (human, est.)". A screen reader hears "Delivered,
 * opened (human, estimate)". With no engagement recorded, nothing follows: that is no evidence
 * that no one read it.
 */
export function Delivery({
  status,
  facts,
}: {
  status: Message["deliveryStatus"];
  facts: Message["facts"];
}) {
  // One element, so the engagement's own line also breaks inside a summary's flex row.
  return (
    <span>
      <DeliveryStatus status={status} />
      <EngagementWords facts={facts} className="engagement" />
    </span>
  );
}

/**
 * A message's strongest engagement in muted words, "opened (human, est.)", heard as ", opened
 * (human, estimate)"; nothing when it has none. The caller's class places it.
 */
export function EngagementWords({
  facts,
  className,
}: {
  facts: Message["facts"];
  className: string;
}) {
  const engagement = strongestEngagement(facts);
  if (engagement === null) return null;
  const [seen, heard] = ENGAGEMENT_ROW_WORDS[engagement];
  return (
    <span className={`${className} muted`}>
      <span aria-hidden="true">{seen}</span>
      <span className="visually-hidden">{`, ${heard}`}</span>
    </span>
  );
}

function DeliveryStatus({ status }: { status: Message["deliveryStatus"] }) {
  if (status === null) return <span className="muted">None</span>;
  if (!isKnownDelivery(status)) return <span className="mono">{status}</span>;
  const [word, tone] = deliveryWords(status);
  return <Status tone={tone}>{word}</Status>;
}

/** Why engagement is an estimate, under a list or a summary that shows one. */
export function EngagementNote({
  messages,
  always = false,
}: {
  messages: readonly Message[];
  always?: boolean;
}) {
  return always || messages.some((message) => strongestEngagement(message.facts) !== null) ? (
    <p className="muted">{ENGAGEMENT_ESTIMATE_NOTE}</p>
  ) : null;
}
