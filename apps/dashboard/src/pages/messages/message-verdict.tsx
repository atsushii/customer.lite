// SPDX-License-Identifier: AGPL-3.0-only
import type { Message, MessageWithRunLog } from "../../project/project-client";
import { Status, type StatusTone } from "../../ui/Status";
import {
  deliveryWords,
  isKnownDelivery,
  LATE_CONFIRMATION,
  mayHaveBeenSent,
  NOT_SENT_FAILURES,
  REASON_WORDS,
  stateTone,
  wasConfirmedLate,
} from "./message-codes";

// What a message's page leads with: whether the customer got the message, in a few words,
// and why not (DESIGN.md, "Message").

/**
 * The verdict's words, the dot beside them, and what follows the colon. `raw` marks a code
 * this build does not know, shown as the API gives it.
 */
export interface Verdict {
  words: string;
  tone: StatusTone;
  detail: { text: string; raw: boolean } | null;
}

/** What each delivery result means for the customer getting the message. */
const DELIVERY_VERDICTS: Record<
  NonNullable<MessageWithRunLog["deliveryStatus"]>,
  [words: string, detail: string | null]
> = {
  delayed: ["Sent", "delivery delayed"],
  soft_bounced: ["Sent", "soft bounce"],
  delivered: ["Delivered", null],
  content_rejected: ["Not delivered", "content rejected"],
  bounced: ["Not delivered", "bounced"],
  // A complaint comes from someone who got the mail.
  complained: ["Delivered", "marked as spam"],
};

function inWords(text: string): Verdict["detail"] {
  return { text, raw: false };
}

/** A reason in words, or as the API gives it when this build does not know it. */
function reasonDetail(reason: string | null): Verdict["detail"] {
  if (reason === null) return null;
  return Object.hasOwn(REASON_WORDS, reason)
    ? { text: REASON_WORDS[reason]!, raw: false }
    : { text: reason, raw: true };
}

/**
 * Whether the customer got the message, from the strongest evidence first: the delivery
 * result the provider reported, which it reports whatever the state is; a send it confirmed
 * late; then the state and its reason. An outcome that is unknown, or stayed unknown, is
 * never called not sent, and nor is a failure or a state this build does not know: the
 * provider may have sent it (ADR 0012).
 */
export function messageVerdict(message: MessageWithRunLog): Verdict {
  return verdictOf(message, wasConfirmedLate(message));
}

/**
 * The verdict of a message listed without its step log, as in a customer's activity. Only the
 * log records a send the provider confirmed late, so such a message is judged on the rest: a
 * late confirmation still reads "May have been sent", never "Not sent".
 */
export function listedMessageVerdict(message: Message): Verdict {
  return verdictOf(message, false);
}

function verdictOf(message: Message, confirmedLate: boolean): Verdict {
  const { state, reason, deliveryStatus } = message;
  const why = reasonDetail(reason);

  if (deliveryStatus !== null) {
    if (!isKnownDelivery(deliveryStatus)) {
      return {
        words: "Delivery result",
        tone: "hollow",
        detail: { text: deliveryStatus, raw: true },
      };
    }
    const [verdict, detail] = DELIVERY_VERDICTS[deliveryStatus];
    return {
      words: verdict,
      tone: deliveryWords(deliveryStatus)[1],
      detail: detail === null ? null : inWords(detail),
    };
  }
  if (confirmedLate) {
    return { words: "Sent", tone: "hollow", detail: inWords(LATE_CONFIRMATION) };
  }
  switch (state) {
    case "accepted":
      return { words: "Sent", tone: "hollow", detail: inWords("no delivery result yet") };
    case "unknown":
      return { words: "May have been sent", tone: stateTone(state), detail: why };
    case "failed":
      if (mayHaveBeenSent(state, reason)) {
        return { words: "May have been sent", tone: stateTone(state), detail: why };
      }
      if (reason !== null && NOT_SENT_FAILURES.includes(reason)) {
        return { words: "Not sent", tone: stateTone(state), detail: why };
      }
      return { words: "Failed", tone: stateTone(state), detail: why };
    case "skipped":
      return { words: "Not sent", tone: stateTone(state), detail: why };
    case "sending":
      return { words: "Sending now", tone: stateTone(state), detail: null };
    case "queued":
    case "waiting":
      return { words: "Not sent yet", tone: stateTone(state), detail: why };
    default: {
      // Every state the API's type has is handled above; one it gains later still gets a truthful line.
      const unhandled: never = state;
      return { words: "Unknown state", tone: "hollow", detail: { text: unhandled, raw: true } };
    }
  }
}

/** The verdict as one line: a dot, the words, and the detail after a colon. */
export function MessageVerdict({ message }: { message: MessageWithRunLog }) {
  return (
    <p className="message-verdict">
      <VerdictWords verdict={messageVerdict(message)} />
    </p>
  );
}

/** The verdict's dot, words and detail, to set in a line of their own or in a sentence. */
export function VerdictWords({ verdict }: { verdict: Verdict }) {
  const { words, tone, detail } = verdict;
  return (
    <>
      <Status tone={tone}>{detail === null ? words : `${words}:`}</Status>
      {detail === null ? null : (
        <>
          {" "}
          <span className={detail.raw ? "mono" : undefined}>{detail.text}</span>
        </>
      )}
    </>
  );
}
