// SPDX-License-Identifier: AGPL-3.0-only
// The tracker's fetch (ADR 0020, ADR 0046, ADR 0055; ADR 0079, decision 1): `createTracker` with
// its settings, over what the root hands it. It verifies a token with its keys, redirects or serves
// the open pixel, and then records the click or open through the tracking queue, which the `api`
// side consumes. Its own entry point, so a tracker bundles none of the API's adapters.

import {
  blockedProjectsFromConfig,
  compileClassifierLists,
  DEFAULT_TRACKER_DEDUPE_WINDOW_SECONDS,
  logError,
  trackingKeysFromConfig,
  type ClassifierListData,
  type ClassifierLists,
  type Clock,
  type EngagementDedupe,
  type TrackingQueue,
} from "@customer-lite/core";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  createTracker,
  trackerUnavailable,
  type Defer,
  type EngagementRecording,
} from "@customer-lite/surface-http";
import { positiveIntegerSetting, type Settings } from "./settings";

export type { Defer } from "@customer-lite/surface-http";

/** The classifier's lists once compiled, or why they could not be. */
export type CompiledLists = { lists: ClassifierLists } | { error: string };

/** Compiles the lists; a failure is kept, not thrown, so links still redirect. */
export function compileAtStart(data: ClassifierListData): CompiledLists {
  try {
    return { lists: compileClassifierLists(data) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** What the tracker is built with once: the root's clock, the compiled lists, and its view of a client. */
export interface TrackerOptions {
  clock: Clock;
  /** The classifier's lists, compiled when the root starts (`compileAtStart`). */
  lists: CompiledLists;
  /** The request's address and network as the platform gives them; the address stays in memory. */
  networkOf(request: Request): { ip: string; asn: number | null };
}

/**
 * What a root hands the tracker with each request: its settings, and the platform's parts they
 * select. The tracker is rebuilt only when these change (`createTrackerFetch`).
 */
export interface TrackerPorts {
  /** `TRACKING_SIGNING_KEYS`, `TRACKER_BLOCKED_PROJECTS`, and `TRACKER_DEDUPE_WINDOW`. */
  settings: Settings;
  /** The `tracking` queue the `api` side consumes (ADR 0046); null where unbound, and nothing is recorded. */
  trackingQueue: TrackingQueue | null;
  /** Where this location drops a repeat of a click or open (ADR 0046). */
  engagementDedupe: EngagementDedupe;
}

type Answer = (request: Request, defer: Defer) => Response;

/** Clicks and opens recorded with `ports`, or undefined, logged, where none can be. */
function recordingOf(
  options: TrackerOptions,
  ports: TrackerPorts,
  dedupeWindow: string,
): EngagementRecording | undefined {
  if (ports.trackingQueue === null) {
    logError("recording no clicks or opens: the TRACKING queue is not bound");
    return undefined;
  }
  // Recording never stands between a reader and the link: links still redirect.
  if ("error" in options.lists) {
    logError(`recording no clicks or opens: ${options.lists.error}`);
    return undefined;
  }
  try {
    return {
      lists: options.lists.lists,
      ids: randomIdGenerator,
      clock: options.clock,
      queue: ports.trackingQueue,
      dedupe: ports.engagementDedupe,
      dedupeWindowSeconds: positiveIntegerSetting(
        "TRACKER_DEDUPE_WINDOW",
        dedupeWindow,
        DEFAULT_TRACKER_DEDUPE_WINDOW_SECONDS,
      ),
      networkOf: (request) => options.networkOf(request),
    };
  } catch (error) {
    // The message names the setting, never its value.
    logError(`recording no clicks or opens: ${(error as Error).message}`);
    return undefined;
  }
}

function build(
  options: TrackerOptions,
  ports: TrackerPorts,
  keys: string,
  blocked: string,
  dedupe: string,
): Answer {
  if (keys === "") {
    logError("refusing to serve: TRACKING_SIGNING_KEYS is not set");
    return trackerUnavailable;
  }
  try {
    return createTracker({
      keys: trackingKeysFromConfig(keys),
      blockedProjects: blockedProjectsFromConfig(blocked),
      recording: recordingOf(options, ports, dedupe),
    });
  } catch (error) {
    // Each message names the setting and a key's position, never a value.
    logError(`refusing to serve: ${(error as Error).message}`);
    return trackerUnavailable;
  }
}

/**
 * The tracker's fetch. It builds the tracker once per configuration it sees, keyed by the raw
 * settings and whether the queue is bound, so a refused or partly unreadable setting is reported
 * once rather than on every click; the queue and dedupe of the request that built it serve the
 * requests after it, until the configuration changes.
 */
export function createTrackerFetch(
  options: TrackerOptions,
): (request: Request, ports: TrackerPorts, defer: Defer) => Response {
  let built: { config: string; answer: Answer } | null = null;
  return (request, ports, defer) => {
    const keys = ports.settings.TRACKING_SIGNING_KEYS ?? "";
    const blocked = ports.settings.TRACKER_BLOCKED_PROJECTS ?? "";
    const dedupe = ports.settings.TRACKER_DEDUPE_WINDOW ?? "";
    const config = JSON.stringify([keys, blocked, dedupe, ports.trackingQueue !== null]);
    if (built === null || built.config !== config) {
      built = { config, answer: build(options, ports, keys, blocked, dedupe) };
    }
    return built.answer(request, defer);
  };
}
