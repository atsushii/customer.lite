// SPDX-License-Identifier: AGPL-3.0-only
import {
  CHECK as DUPLICATE_PROVIDER_WEBHOOKS,
  describeDuplicateProviderWebhooks,
} from "./duplicate-provider-webhooks";
import type { AcceptanceHarness } from "./harness";
import { CHECK as ISOLATION, describeIsolation } from "./isolation";
import { CHECK as PARITY, describeParity } from "./parity";
import { CHECK as REPLAY, describeReplay } from "./replay";
import {
  CHECK as UNSUBSCRIBE_DURING_DELAY,
  describeUnsubscribeDuringDelay,
} from "./unsubscribe-during-delay";

export type {
  AcceptanceCapability,
  AcceptanceHarness,
  ControlPlaneRows,
  OutboundRequest,
  SentMail,
  SystemMail,
} from "./harness";
export {
  checkRegistrar,
  listFileOf,
  type ExpectedFailures,
  type Registration,
} from "./expected-failures";
export { acceptanceFixture, type TestProject } from "./fixture";
export { grantFixture, type GrantHolder } from "./grants";
export { sessionFixture, type SessionUser } from "./sessions";
export { notApplicableCases } from "./isolation";

/** The suite's checks by title, as a root's expected-failure list names them. */
export const ACCEPTANCE_CHECKS = [
  REPLAY,
  UNSUBSCRIBE_DURING_DELAY,
  ISOLATION,
  DUPLICATE_PROVIDER_WEBHOOKS,
  PARITY,
] as const;

export type AcceptanceCheck = (typeof ACCEPTANCE_CHECKS)[number];

export interface AcceptanceOptions {
  /**
   * The checks this root cannot pass yet (ADR 0079, decision 27), each with the row that makes it
   * pass, and the absolute directory (ending in `/`) of their checked lists of failing cases. They
   * still run every test; the run fails where a case's outcome differs from its list.
   */
  expectedToFail?: { checks: readonly AcceptanceCheck[]; listDirectory: string };
}

/**
 * The acceptance suite (ADR 0079, decision 27): the first validation milestone's
 * four checks, the isolation fixture's every-action run among them, and the REST
 * and MCP parity runs, run by each composition root against its own harness.
 */
export function describeAcceptance(
  harness: AcceptanceHarness,
  options: AcceptanceOptions = {},
): void {
  const expected =
    options.expectedToFail === undefined
      ? null
      : {
          checks: new Set<string>(options.expectedToFail.checks),
          listDirectory: options.expectedToFail.listDirectory,
        };
  describeReplay(harness, expected);
  describeUnsubscribeDuringDelay(harness, expected);
  describeIsolation(harness, expected);
  describeDuplicateProviderWebhooks(harness, expected);
  describeParity(harness, expected);
}
