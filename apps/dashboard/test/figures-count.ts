// SPDX-License-Identifier: AGPL-3.0-only
import { within } from "@testing-library/react";
import { expect } from "vitest";

// "How delivery and engagement are counted" (DESIGN.md, "Figures and the chart"): one disclosure that Workflows
// and a workflow's Delivery section share, so both explain Sent and Delivered in the same words.

export const FIGURES_COUNT_WORDS = [
  "Sent: the messages sent, of all messages the period counts, including those skipped, failed or still in progress.",
  "Delivered: the sent messages the email provider reported delivered, of the messages sent. One delivered and then complained about still counts.",
  "Opened and clicked each count a message once, even after repeated activity. Their denominators are sent messages with open tracking or a tracked link, respectively. Human opens and clicks are estimates.",
  "The period follows the first send attempt, or creation for a message never attempted. Later opens and clicks count in that original period.",
  "A percentage is shown only when the count after “of” is 20 or more; below that, the two counts alone.",
];

/** Checks `within` holds the disclosure, closed, a native one, with those words. */
export function expectFiguresCount(container: HTMLElement) {
  const summary = within(container).getByText("How delivery and engagement are counted");
  expect(summary.tagName).toBe("SUMMARY");
  const details = summary.closest("details")!;
  expect(details).not.toHaveAttribute("open");
  expect([...details.querySelectorAll("p")].map((p) => p.textContent)).toEqual(FIGURES_COUNT_WORDS);
}
