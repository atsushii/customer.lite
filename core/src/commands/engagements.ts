// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectCommand } from "../ports";
import type { EngagementRecord } from "../records";
import { produceMessageEvent } from "../messages/events";
import { isWorkspaceClosed } from "./sender-replica";
import { updateMessage, type MessageChange } from "../messages/transitions";
import {
  classifyRecordedEngagement,
  type EngagementWindows,
  type TrackingJob,
} from "../tracking/engagement";

export interface RecordEngagementsResult {
  applied: number;
  duplicates: number;
  /** Clicks and opens whose project or message the store does not hold; dropped, never written. */
  unmatched: number;
  /** Clicks or opens of a message that already holds the most of that kind it keeps, and that write no fact, redeliveries included: not stored. */
  capped: number;
  /** Clicks and opens that reached a closed workspace's store (ADR 0064): dropped, never written. */
  closed: number;
}

/** The facts each kind writes (ADR 0047), and the flag that marks the message tracked for it. */
const FACTS = {
  click: { first: "firstClickAt", human: "firstHumanClickAt", tracked: "trackedClicks" },
  open: { first: "firstOpenAt", human: "firstHumanOpenAt", tracked: "trackedOpens" },
} as const;

/**
 * Applies the clicks and opens the tracker recorded for one project (ADR 0046,
 * ADR 0047). Each is confirmed against the stored message of this project
 * before any write, classified once by the store's rules with what it holds
 * then, and applied once per event ID, so a redelivered queue message changes
 * nothing. The jobs are applied in the order they happened, as far as one
 * batch shows it. The first click applied sets `firstClickAt`, the first that
 * is not a machine's sets `firstHumanClickAt`, each at the click's time by the
 * tracker's clock and never moved; an open sets `firstOpenAt` and
 * `firstHumanOpenAt` the same way. A click marks the message tracked for
 * clicks, an open for opens: its link was rewritten, or its pixel added, even
 * when the attempt's outcome was never recorded (ADR 0055). A message keeps at
 * most `maxRecordsPerMessage` recorded clicks, and apart from them as many
 * opens, so a link or image replayed without end adds no rows; past it, one
 * that writes a fact not yet written is still stored and applied, so machines
 * cannot crowd out a person, and the records show the one behind each fact.
 */
export const recordEngagements: ProjectCommand<
  { jobs: TrackingJob[]; windows: EngagementWindows; maxRecordsPerMessage: number },
  RecordEngagementsResult
> = async (tx, input, env) => {
  const result: RecordEngagementsResult = {
    applied: 0,
    duplicates: 0,
    unmatched: 0,
    capped: 0,
    closed: 0,
  };
  // A closed store records nothing of them; the click's redirect does not depend on it.
  if (await isWorkspaceClosed(tx)) return { ...result, closed: input.jobs.length };
  const jobs = [...input.jobs].sort(
    (a, b) => a.at - b.at || (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0),
  );
  for (const job of jobs) {
    const message =
      job.projectId === env.scope.projectId ? await tx.messages.get(job.messageId) : null;
    if (message === null) {
      result.unmatched += 1;
      continue;
    }
    const facts = FACTS[job.kind];
    const full = (await tx.engagements.count(message.id, job.kind)) >= input.maxRecordsPerMessage;
    // A full message whose facts are all written takes nothing more of this kind: no work for
    // a link or image replayed without end.
    if (full && message[facts.human] !== null && message[facts.tracked]) {
      result.capped += 1;
      continue;
    }
    const { burstMs } = input.windows;
    // The burst rule reads the clicks near a click; an open needs none.
    const nearby =
      job.kind === "click"
        ? await tx.engagements.clicksBetween(message.id, job.at - burstMs, job.at + burstMs)
        : [];
    const recorded = classifyRecordedEngagement(
      job,
      // A later complaint outranks a bounce in the delivery status; the bounce still happened.
      { acceptedAt: message.acceptedAt, bounced: message.bouncedAt !== null },
      nearby,
      input.windows,
    );
    const change: MessageChange = {};
    if (message[facts.first] === null) change[facts.first] = job.at;
    if (recorded.class !== "machine" && message[facts.human] === null) {
      change[facts.human] = job.at;
    }
    if (!message[facts.tracked]) change[facts.tracked] = true;
    const writesFact = change[facts.first] !== undefined || change[facts.human] !== undefined;
    // Past the cap, only one that writes a first-time fact is stored, so the records always show
    // the one behind each fact. A full message already has its first of the kind, so that adds at
    // most one row, the first human one's (ADR 0047).
    if (full && !writesFact) {
      result.capped += 1;
    } else {
      const fresh = await tx.engagements.insertIfAbsent({
        eventId: job.eventId,
        messageId: message.id,
        ...(job.kind === "click"
          ? { kind: "click", linkIndex: job.linkIndex }
          : { kind: "open", linkIndex: null }),
        at: job.at,
        class: recorded.class,
        reason: recorded.reason,
        classifierVersion: job.classifierVersion,
        recordedAt: env.clock.now(),
      });
      if (!fresh) {
        result.duplicates += 1;
        continue;
      }
      result.applied += 1;
      // Sent if and only if it is recorded, with its class as recorded (ADR 0059).
      await produceMessageEvent(tx, env, message, {
        type: job.kind === "click" ? "message.clicked" : "message.opened",
        at: job.at,
        first: writesFact,
        engagement: {
          class: recorded.class,
          reason: recorded.reason,
          classifierVersion: job.classifierVersion,
        },
        linkIndex: job.kind === "click" ? job.linkIndex : null,
      });
    }
    if (Object.keys(change).length > 0) await updateMessage(tx, env, message, change);
  }
  return result;
};

/** The message's recorded clicks and opens, oldest first. */
export const listEngagements: ProjectCommand<{ messageId: string }, EngagementRecord[]> = (
  tx,
  input,
) => tx.engagements.listByMessage(input.messageId);
