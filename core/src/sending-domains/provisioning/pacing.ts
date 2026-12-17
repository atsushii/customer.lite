// SPDX-License-Identifier: AGPL-3.0-only
import type { ProvisioningCallLimit, ProvisioningOperation, ProvisioningPacing } from "../../ports";
import { MAX_INTERVAL_MS } from "./schedule";

// A Region's pacing (ADR 0039): at most one provider call per interval, the interval doubled by
// throttling until a call goes through, and the installation's call limits (ADR 0039's amendment
// of 2026-11-29), which keep a backlog under the alarms on the provisioning credential's calls.

export function initialPacing(intervalMs: number): ProvisioningPacing {
  return { lastCallAt: null, intervalMs, recentCalls: [] };
}

/**
 * The earliest time a call of `operation` may start: one interval after the last call, and for
 * each limit the operation is in, once the oldest of its calls in the window falls out of it.
 */
export function nextCallAt(
  pacing: ProvisioningPacing,
  operation: ProvisioningOperation,
  limits: readonly ProvisioningCallLimit[],
  now: number,
): number {
  let at = pacing.lastCallAt === null ? now : Math.max(now, pacing.lastCallAt + pacing.intervalMs);
  for (const limit of limits) {
    if (!limit.operations.includes(operation)) continue;
    const inWindow = pacing.recentCalls.filter(
      (c) => limit.operations.includes(c.operation) && c.at > now - limit.windowMs,
    );
    if (inWindow.length >= limit.max) {
      // The calls are kept oldest first; the window opens once enough of them have left it.
      const freeing = inWindow[inWindow.length - limit.max]!;
      at = Math.max(at, freeing.at + limit.windowMs);
    }
  }
  return at;
}

/** The pacing once a call of `operation` starts at `now`: the calls no limit still counts are dropped. */
export function pacingWithCall(
  pacing: ProvisioningPacing,
  operation: ProvisioningOperation,
  limits: readonly ProvisioningCallLimit[],
  now: number,
): ProvisioningPacing {
  const longest = Math.max(0, ...limits.map((l) => l.windowMs));
  const counted = limits.some((l) => l.operations.includes(operation));
  const recentCalls = [
    ...pacing.recentCalls.filter((c) => c.at > now - longest),
    ...(counted ? [{ at: now, operation }] : []),
  ];
  return { ...pacing, lastCallAt: now, recentCalls };
}

/** The interval after a call's outcome: doubled by `throttled`, back to `baseMs` by any other. */
export function intervalAfter(pacing: ProvisioningPacing, status: string, baseMs: number): number {
  return status === "throttled" ? Math.min(MAX_INTERVAL_MS, pacing.intervalMs * 2) : baseMs;
}
