// SPDX-License-Identifier: AGPL-3.0-only
// The acceptance suite (ADR 0079, decision 27) on workerd.
import { describeAcceptance, notApplicableCases } from "@customer-lite/testing-acceptance";
import { expect, it } from "vitest";
import { workerdHarness } from "./acceptance-harness";

describeAcceptance(workerdHarness);

it("runs every acceptance case on workerd: none is not applicable", () => {
  expect(notApplicableCases(workerdHarness.capabilities)).toEqual([]);
});
