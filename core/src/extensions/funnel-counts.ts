// SPDX-License-Identifier: AGPL-3.0-only
// The sign-up funnel counts (ADR 0080): the product analytics extension point. Core counts each
// step where the server sees it happen; a count is the step and its time, nothing else: no user,
// organization, workspace, or project ID, no address, no IP address, and no user agent. The
// default counts nothing: a self-hosted installation measures no funnel.

import { logError } from "../log";

/**
 * The funnel's steps, in order: `sign_in_page_served`, a browser's navigation to the dashboard's
 * sign-in page; `sign_in_started`, a sign-in code requested or a Google sign-in started, each as
 * sign-in answered it; `account_created`, a user created by a sign-up, once its first session is
 * written; `workspace_created`, a workspace created (never a replay); `checkout_started`, a new
 * subscription Checkout created (never the pending one answered again); `subscription_active`,
 * the first paid invoice of an organization's subscription recorded, once per organization.
 */
export const FUNNEL_STEPS = [
  "sign_in_page_served",
  "sign_in_started",
  "account_created",
  "workspace_created",
  "checkout_started",
  "subscription_active",
] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

/**
 * Counts the funnel's steps. `count` returns at once, never waiting on the network: an
 * implementation queues its write. What it throws is logged by `countFunnelStep` and changes
 * nothing its caller does.
 */
export interface FunnelCounts {
  count(step: FunnelStep, at: number): void;
}

/** The default: counts nothing. */
export const noFunnelCounts: FunnelCounts = { count() {} };

/**
 * Counts the step at `at`; a failure is logged, never thrown, so no sign-in, sign-up, or payment
 * fails for it. An implementation that returns a promise anyway has its rejection logged too.
 */
export function countFunnelStep(counts: FunnelCounts, step: FunnelStep, at: number): void {
  const notCounted = (error: unknown) => logError(`the funnel step ${step} was not counted`, error);
  try {
    const pending: unknown = counts.count(step, at);
    if (pending instanceof Promise) pending.catch(notCounted);
  } catch (error) {
    notCounted(error);
  }
}
