// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { toMetricsView, toWorkflowMetricsView } from "../src/actions/views";
import type { DeliveryMetrics } from "../src/commands";
import { MESSAGE_REASONS } from "../src/messages/states";
import type { DeliveryFigures } from "../src/reports/delivery-figures";
import type { WorkflowReport } from "../src/reports/workflow-report";
import {
  MESSAGE_VIEW_REASONS,
  messageViewReason,
  storedReasonsOf,
  viewReasonCounts,
  viewStepOutcome,
} from "../src/messages/view-reasons";

// ADR 0077: the reasons users see name no part of the installation's sending.

describe("message view reasons", () => {
  it("shows every stored reason as a view reason that names no provider, adapter, or lease", () => {
    for (const reason of MESSAGE_REASONS) {
      const shown = messageViewReason(reason);
      expect(MESSAGE_VIEW_REASONS).toContain(shown);
      expect(shown).not.toMatch(/provider|adapter|lease/);
    }
  });

  it("selects, for each view reason, exactly the stored reasons shown as it", () => {
    for (const shown of MESSAGE_VIEW_REASONS) {
      const stored = storedReasonsOf(shown);
      expect(stored.length).toBeGreaterThan(0);
      for (const reason of stored) expect(messageViewReason(reason)).toBe(shown);
    }
    expect(MESSAGE_VIEW_REASONS.flatMap(storedReasonsOf).sort()).toEqual(
      [...MESSAGE_REASONS].sort(),
    );
  });

  it("shows a message's step-log outcome with its view reason, and any other as written", () => {
    expect(viewStepOutcome("queued:provider_unavailable")).toBe("queued:unavailable");
    expect(viewStepOutcome("unknown:lease_expired")).toBe("unknown:unconfirmed");
    expect(viewStepOutcome("failed:provider_rejected")).toBe("failed:rejected");
    expect(viewStepOutcome("skipped:no_address")).toBe("skipped:no_address");
    for (const asWritten of [
      "accepted",
      "accepted:late",
      "started",
      "completed:branch_yes",
      "exited:condition_not_met",
      "failed:step_missing",
      "skipped:already_active",
    ]) {
      expect(viewStepOutcome(asWritten)).toBe(asWritten);
    }
  });

  it("counts by view reason, adding up the stored reasons shown as one", () => {
    expect(
      viewReasonCounts({
        provider_unavailable: 2,
        provider_retryable: 1,
        provider_rejected: 1,
        retries_exhausted: 1,
      }),
    ).toEqual({ unavailable: 3, rejected: 1, retries_exhausted: 1 });
  });

  // metrics.get and metrics.workflow count by the reason messages show, at every depth.
  it("shows every figures' skipped and failed counts by view reason, in metrics.get and metrics.workflow", () => {
    const figures = {
      skipped: { no_address: 1 },
      failed: { provider_unavailable: 1, provider_rejected: 2 },
    } as unknown as DeliveryFigures;
    const shown = { skipped: { no_address: 1 }, failed: { unavailable: 1, rejected: 2 } };
    const interval = { ...figures, start: 0, end: 1 };
    const metrics = toMetricsView({
      report: {
        total: figures,
        intervals: [interval],
        groups: [{ ...figures, intervals: [interval] }],
      },
    } as unknown as DeliveryMetrics);
    expect(metrics.report).toMatchObject({
      total: shown,
      intervals: [shown],
      groups: [{ ...shown, intervals: [shown] }],
    });
    const workflow = toWorkflowMetricsView({
      versions: [{ steps: [{ stepId: "wait" }, { stepId: "mail", delivery: figures }] }],
    } as unknown as WorkflowReport);
    expect(workflow.versions[0]!.steps).toEqual([
      { stepId: "wait" },
      { stepId: "mail", delivery: shown },
    ]);
  });
});
