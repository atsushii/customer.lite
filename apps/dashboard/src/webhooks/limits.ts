// SPDX-License-Identifier: AGPL-3.0-only
// ADR 0059's limits, the same on every plan: the dashboard says them, and the fake keeps them.
// Core enforces them (core/src/commands/webhook-endpoints.ts, core/src/webhooks/ and the
// delivery queue); the dashboard cannot import core, so change them there and here together.

/** The most endpoints a project has. */
export const MAX_ENDPOINTS = 10;

/** How long a replaced signing secret keeps signing beside the new one. */
export const SECRET_OVERLAP_HOURS = 24;

/** The largest request body an endpoint is sent; a bigger batch arrives as several requests. */
export const MAX_BODY_BYTES = 96_000;

/** A project sends at most one test in this time, whatever the endpoint. */
export const TEST_INTERVAL_SECONDS = 10;

/** How long a receiver has to answer a request, a test's included. */
export const ANSWER_TIMEOUT_SECONDS = 10;

/** How long after its last delivery an endpoint is active. */
export const RECENT_DELIVERY_DAYS = 7;

/** How often a delivery records lastDeliveredAt: at most once in this time. */
export const DELIVERY_RECORD_MINUTES = 5;
