// SPDX-License-Identifier: AGPL-3.0-only
import {
  CLICK_PATH_PREFIX,
  classifyEngagement,
  engagementDedupeKey,
  deriveNetworkSignals,
  logError,
  newClickJob,
  newOpenJob,
  OPEN_PATH_PREFIX,
  verifyClickToken,
  verifyOpenToken,
  type ClassifierLists,
  type ClickJob,
  type ClickTokenClaims,
  type OpenJob,
  type OpenTokenClaims,
  type TrackingJob,
  type Clock,
  type EngagementDedupe,
  type IdGenerator,
  type TrackingKeyRing,
  type TrackingQueue,
} from "@customer-lite/core";

// The tracker (ADR 0020, ADR 0055): a fetch handler of its own, deployed apart
// from the API so an API deploy cannot break sent links, and the same on every
// target. It redirects `/c/<token>` to the URL inside a token this installation
// signed, and never to a destination taken from the request. It reads no
// cookie, and logs nothing about a request: a token holds a project, a message,
// and the link's own URL.
//
// It also serves the open pixel `/o/<token>` (ADR 0046): always the same
// transparent image, whatever the token, so the pixel tells nobody which
// tokens or projects exist.
//
// After the answer, a `GET` of a link it redirects, or of a pixel whose token
// it verifies, is recorded (ADR 0046): classified from its user agent and
// network, deduplicated at the edge, and handed to the `tracking` queue with
// IDs, the time, and the class only. The address is read in memory for the
// classification and goes nowhere else. `HEAD` is answered and never recorded.

export interface TrackerConfig {
  /** `TRACKING_SIGNING_KEYS`: every key verifies; a removed key's links answer 404. */
  keys: TrackingKeyRing;
  /** `TRACKER_BLOCKED_PROJECTS`: projects whose links answer 404. */
  blockedProjects: ReadonlySet<string>;
  /** How clicks and opens are recorded; without it the tracker only answers. */
  recording?: EngagementRecording;
}

/** What the tracker needs to record a click or open, from its target's composition root. */
export interface EngagementRecording {
  /** The classifier's lists, compiled once (`compileClassifierLists`). */
  lists: ClassifierLists;
  ids: IdGenerator;
  clock: Clock;
  queue: TrackingQueue;
  dedupe: EngagementDedupe;
  /** `TRACKER_DEDUPE_WINDOW`. */
  dedupeWindowSeconds: number;
  /** The request's IP address and autonomous system number (null when unknown), as the target knows them. */
  networkOf(request: Request): { ip: string; asn: number | null };
}

/** Runs work after the answer is sent, as the target allows (`waitUntil` on Workers). */
export type Defer = (work: Promise<unknown>) => void;

/** The path that lists the key IDs the tracker verifies, for the deploy check of ADR 0055. */
export const TRACKER_KEYS_PATH = "/keys";

/**
 * Every answer: never cached, so each click reaches the tracker; never indexed; no referrer; and
 * HTTPS only from then on (a browser ignores the HSTS header on an `http:` origin).
 */
const HEADERS = {
  "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
};

/**
 * One answer for every link that does not redirect, whatever the reason: a
 * forged, altered, or retired token, a blocked project, or a URL the rules
 * refuse. So the tracker tells nobody which tokens or projects exist.
 */
function notFound(): Response {
  return new Response("Not found\n", {
    status: 404,
    headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8" },
  });
}

/**
 * The pixel: a transparent 1x1 GIF, 43 bytes. The same image answers every `/o/` request, a
 * refused token's included.
 */
const PIXEL = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
]);

/**
 * The pixel's answer. `private` beside `no-store`, so no shared cache (a mail provider's image
 * proxy among them) keeps it and answers a later open in the tracker's place.
 */
function openPixelResponse(): Response {
  return new Response(PIXEL.slice(), {
    status: 200,
    headers: { ...HEADERS, "cache-control": "no-store, private", "content-type": "image/gif" },
  });
}

/**
 * The answer while the tracker cannot serve: its keys are missing or refused, so no token can be
 * verified, and a retry may succeed after the fix. A pixel still gets its image, so no mail shows
 * a broken one; nothing is recorded.
 */
export function trackerUnavailable(request: Request): Response {
  if (new URL(request.url).pathname.startsWith(OPEN_PATH_PREFIX)) return openPixelResponse();
  return new Response("Service unavailable\n", {
    status: 503,
    headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
  });
}

/** The class of this request, from its user agent and network. */
function classify(recording: EngagementRecording, kind: TrackingJob["kind"], request: Request) {
  const { ip, asn } = recording.networkOf(request);
  return classifyEngagement(
    {
      kind,
      userAgent: request.headers.get("user-agent") ?? "",
      network: deriveNetworkSignals(ip, asn, recording.lists),
      // The decoy link is G14's; no token carries it yet.
      decoy: false,
    },
    recording.lists,
  );
}

/** The click as the queue carries it, classified from this request. */
function clickJob(
  recording: EngagementRecording,
  claims: ClickTokenClaims,
  request: Request,
): ClickJob {
  return newClickJob({
    eventId: recording.ids.next("evt"),
    link: claims,
    at: recording.clock.now(),
    classification: classify(recording, "click", request),
    classifierVersion: recording.lists.version,
  });
}

/** The open as the queue carries it, classified from this request. */
function openJob(
  recording: EngagementRecording,
  claims: OpenTokenClaims,
  request: Request,
): OpenJob {
  return newOpenJob({
    eventId: recording.ids.next("evt"),
    message: claims,
    at: recording.clock.now(),
    classification: classify(recording, "open", request),
    classifierVersion: recording.lists.version,
  });
}

const RECORDING = { click: "a click", open: "an open" } as const;

async function record(recording: EngagementRecording, job: TrackingJob): Promise<void> {
  try {
    // Claimed before the send, so two repeats at once send once; a failed send then drops the
    // repeats within the window too, which best effort allows (ADR 0046).
    const key = engagementDedupeKey(job);
    if (!(await recording.dedupe.claim(key, recording.dedupeWindowSeconds))) return;
    await recording.queue.send(job);
  } catch (error) {
    // Best effort: the reader already has the answer. The job holds no address or user agent.
    logError(`recording ${RECORDING[job.kind]} failed (message ${job.messageId})`, error);
  }
}

/**
 * Records a `GET` after the answer, when the tracker records. Recording never stands between a
 * reader and the answer, so building the job may throw here and is only logged.
 */
function recordAfter(
  config: TrackerConfig,
  request: Request,
  defer: Defer,
  claims: { kind: TrackingJob["kind"]; messageId: string },
  job: (recording: EngagementRecording) => TrackingJob,
): void {
  if (request.method !== "GET" || config.recording === undefined) return;
  try {
    defer(record(config.recording, job(config.recording)));
  } catch (error) {
    logError(`recording ${RECORDING[claims.kind]} failed (message ${claims.messageId})`, error);
  }
}

/**
 * The tracker's handler. `defer` is required, so a target cannot wire recording
 * and then record nothing because it forgot to say how work outlives the answer.
 */
export function createTracker(config: TrackerConfig): (request: Request, defer: Defer) => Response {
  const kids = JSON.stringify({ kids: [...config.keys.byKid.keys()] });
  return (request, defer) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { ...HEADERS, allow: "GET, HEAD" } });
    }
    const { pathname } = new URL(request.url);
    // Key IDs only, which every token shows anyway: never a key.
    if (pathname === TRACKER_KEYS_PATH) {
      return new Response(kids, {
        headers: { ...HEADERS, "content-type": "application/json" },
      });
    }
    if (pathname.startsWith(OPEN_PATH_PREFIX)) {
      const opened = verifyOpenToken(config.keys, pathname.slice(OPEN_PATH_PREFIX.length));
      if (opened !== null && !config.blockedProjects.has(opened.projectId)) {
        recordAfter(config, request, defer, { kind: "open", ...opened }, (recording) =>
          openJob(recording, opened, request),
        );
      }
      return openPixelResponse();
    }
    if (!pathname.startsWith(CLICK_PATH_PREFIX)) return notFound();
    const claims = verifyClickToken(config.keys, pathname.slice(CLICK_PATH_PREFIX.length));
    if (claims === null || config.blockedProjects.has(claims.projectId)) return notFound();
    recordAfter(config, request, defer, { kind: "click", ...claims }, (recording) =>
      clickJob(recording, claims, request),
    );
    // The URL was checked against the link rules when the token was verified.
    return new Response(null, { status: 302, headers: { ...HEADERS, location: claims.url } });
  };
}
