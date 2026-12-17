// SPDX-License-Identifier: AGPL-3.0-only
import type { EngagementClassification, MachineReason } from "./classify";

// Recorded clicks and opens (ADR 0020, ADR 0046): what the tracker hands to the
// `tracking` queue after it redirects or serves the pixel, and the rules the
// project store adds when it applies one. The queue carries IDs, the time, and
// the tracker's class only: never an IP address, a user agent, or a URL.

/** The class a recorded click or open ends with: the tracker's, or the store's own `machine` reason. */
export type EngagementClass = EngagementClassification["class"];

/** Why the store takes a click or open for a machine, beside the tracker's reasons (ADR 0046). */
export type StoreMachineReason = "prefetch" | "burst" | "bounced";

/** One click as the `tracking` queue carries it. */
export interface ClickJob {
  v: 1;
  kind: "click";
  /** Minted by the tracker for this request; the store applies a job once per ID. */
  eventId: string;
  projectId: string;
  messageId: string;
  linkIndex: number;
  /** When the tracker answered the click, by its clock. */
  at: number;
  class: EngagementClass;
  /** The tracker's reason: a machine reason, a proxy's name, or null for `direct`. */
  reason: string | null;
  /** The `version` of the classifier lists that classified it. */
  classifierVersion: string;
}

/** One open as the `tracking` queue carries it: a click's fields without a link. */
export interface OpenJob {
  v: 1;
  kind: "open";
  eventId: string;
  projectId: string;
  messageId: string;
  /** When the tracker served the pixel, by its clock. */
  at: number;
  class: EngagementClass;
  reason: string | null;
  classifierVersion: string;
}

/** What the `tracking` queue carries. */
export type TrackingJob = ClickJob | OpenJob;

/** The kinds a `tracking` queue message names, for a consumer that tells queue messages apart by kind. */
export const TRACKING_JOB_KINDS: readonly string[] = [
  "click",
  "open",
] satisfies TrackingJob["kind"][];

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CLASSES: readonly string[] = ["machine", "proxied", "direct"];
const MACHINE_REASONS: readonly string[] = [
  "decoy",
  "scanner",
  "apple_mpp",
] satisfies readonly MachineReason[];
const OPEN_JOB_KEYS = [
  "v",
  "kind",
  "eventId",
  "projectId",
  "messageId",
  "at",
  "class",
  "reason",
  "classifierVersion",
].sort();
const CLICK_JOB_KEYS = [...OPEN_JOB_KEYS, "linkIndex"].sort();

/** The link a click token names. */
export interface ClickedLink {
  projectId: string;
  messageId: string;
  linkIndex: number;
}

/** The click the tracker hands to the queue, with nothing about the request but its class. */
export function newClickJob(input: {
  eventId: string;
  link: ClickedLink;
  at: number;
  classification: EngagementClassification;
  classifierVersion: string;
}): ClickJob {
  return {
    v: 1,
    kind: "click",
    eventId: input.eventId,
    projectId: input.link.projectId,
    messageId: input.link.messageId,
    linkIndex: input.link.linkIndex,
    at: input.at,
    class: input.classification.class,
    reason: input.classification.reason,
    classifierVersion: input.classifierVersion,
  };
}

/** The message an open token names. */
export interface OpenedMessage {
  projectId: string;
  messageId: string;
}

/** The open the tracker hands to the queue, with nothing about the request but its class. */
export function newOpenJob(input: {
  eventId: string;
  message: OpenedMessage;
  at: number;
  classification: EngagementClassification;
  classifierVersion: string;
}): OpenJob {
  return {
    v: 1,
    kind: "open",
    eventId: input.eventId,
    projectId: input.message.projectId,
    messageId: input.message.messageId,
    at: input.at,
    class: input.classification.class,
    reason: input.classification.reason,
    classifierVersion: input.classifierVersion,
  };
}

/** Whether the class and reason are a classification the tracker gives. */
function isClassification(cls: unknown, reason: unknown): boolean {
  if (cls === "direct") return reason === null;
  if (cls === "machine") return typeof reason === "string" && MACHINE_REASONS.includes(reason);
  return (
    cls === "proxied" && typeof reason === "string" && reason.length > 0 && reason.length <= 64
  );
}

/**
 * Reads a `tracking` queue body. Anything but exactly a version-1 click or open
 * job is null, so a consumer never guesses at a payload it does not know.
 */
export function parseTrackingJob(body: unknown): TrackingJob | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const job = body as Record<string, unknown>;
  const expected =
    job.kind === "click" ? CLICK_JOB_KEYS : job.kind === "open" ? OPEN_JOB_KEYS : null;
  if (expected === null) return null;
  const keys = Object.keys(job).sort();
  if (keys.length !== expected.length || keys.some((key, i) => key !== expected[i])) return null;
  const ok =
    job.v === 1 &&
    typeof job.eventId === "string" &&
    ID.test(job.eventId) &&
    typeof job.projectId === "string" &&
    ID.test(job.projectId) &&
    typeof job.messageId === "string" &&
    ID.test(job.messageId) &&
    (job.kind === "open" ||
      (Number.isSafeInteger(job.linkIndex) && (job.linkIndex as number) >= 0)) &&
    Number.isSafeInteger(job.at) &&
    (job.at as number) >= 0 &&
    typeof job.class === "string" &&
    CLASSES.includes(job.class) &&
    isClassification(job.class, job.reason) &&
    typeof job.classifierVersion === "string" &&
    job.classifierVersion.length > 0 &&
    job.classifierVersion.length <= 64;
  return ok ? (job as unknown as TrackingJob) : null;
}

/**
 * The key of the tracker's edge deduplication (ADR 0046, amended 2026-11-22):
 * one click per message, link, and class, or one open per message and class,
 * within the window.
 */
export function engagementDedupeKey(job: TrackingJob): string {
  return job.kind === "click"
    ? `${job.projectId}/${job.messageId}/click/${job.linkIndex}/${job.class}`
    : `${job.projectId}/${job.messageId}/open/${job.class}`;
}

/**
 * The store's windows unless `ENGAGEMENT_PREFETCH_WINDOW` and `ENGAGEMENT_BURST_WINDOW` say
 * otherwise: a minute after acceptance, which a person rarely beats and a scanner that follows
 * links on delivery rarely misses, and two seconds, faster than a person clicks a second link.
 */
export const DEFAULT_ENGAGEMENT_WINDOW_SECONDS = { prefetch: 60, burst: 2 } as const;

/** The tracker's edge dedupe window unless `TRACKER_DEDUPE_WINDOW` says otherwise. */
export const DEFAULT_TRACKER_DEDUPE_WINDOW_SECONDS = 10;

/**
 * The recorded clicks, and apart from them the recorded opens, a message keeps unless
 * `ENGAGEMENT_MAX_COUNT_PER_MESSAGE` says otherwise (ADR 0047): the first-time facts come from the
 * first, and a replayed link or image adds no more rows.
 */
export const DEFAULT_ENGAGEMENT_MAX_COUNT_PER_MESSAGE = 100;

/** The store's timing windows (ADR 0046), in milliseconds. */
export interface EngagementWindows {
  /** `ENGAGEMENT_PREFETCH_WINDOW`: a click or open this soon after the provider accepted the message is a machine's. */
  prefetchMs: number;
  /** `ENGAGEMENT_BURST_WINDOW`: a click this close in time to a recorded click on another link is a machine's. */
  burstMs: number;
}

/** What the store knows about the message when it applies a click or open. */
export interface EngagedMessage {
  /** When the provider first accepted the message; null while it has not. */
  acceptedAt: number | null;
  /** Whether the message has bounced. */
  bounced: boolean;
}

/** A click the store already holds for the message. */
export interface RecordedClick {
  linkIndex: number;
  at: number;
}

/** The class and reason a click or open is recorded with. */
export type RecordedClassification =
  EngagementClassification | { class: "machine"; reason: StoreMachineReason };

/**
 * The store's rules (ADR 0046), applied once with the facts it holds when the
 * click or open arrives; nothing is reclassified later. The tracker's own
 * `machine` reason stands. Otherwise one on a bounced message, and one before
 * the message was accepted or within the prefetch window after, are a
 * machine's. A click within the burst window of a recorded click on another
 * link, before or after it, is also a machine's: the queue does not keep
 * order, so the second of two clicks can be applied first. The click recorded
 * first keeps its class. The burst rule is about clicks only: an open has no
 * link, and `nearby` holds clicks.
 */
export function classifyRecordedEngagement(
  job: TrackingJob,
  message: EngagedMessage,
  nearby: readonly RecordedClick[],
  windows: EngagementWindows,
): RecordedClassification {
  // parseTrackingJob checked that the class and reason are one of the tracker's.
  const tracker = { class: job.class, reason: job.reason } as EngagementClassification;
  if (tracker.class === "machine") return tracker;
  if (message.bounced) return { class: "machine", reason: "bounced" };
  if (message.acceptedAt === null || job.at < message.acceptedAt + windows.prefetchMs) {
    return { class: "machine", reason: "prefetch" };
  }
  if (job.kind === "open") return tracker;
  const burst = nearby.some(
    (click) => click.linkIndex !== job.linkIndex && Math.abs(job.at - click.at) <= windows.burstMs,
  );
  if (burst) return { class: "machine", reason: "burst" };
  return tracker;
}
