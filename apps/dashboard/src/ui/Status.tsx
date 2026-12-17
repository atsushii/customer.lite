// SPDX-License-Identifier: AGPL-3.0-only
/** How a status's dot reads; the word beside it carries the meaning, never the colour alone. */
export type StatusTone = "filled" | "hollow" | "success" | "danger";

/** A status as a dot and its word. Green (`success`) is for Delivered and a verified sending domain only (DESIGN.md). */
export function Status({ tone, children }: { tone: StatusTone; children: string }) {
  return (
    <span className="status" data-tone={tone}>
      <span className="status-dot" aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}
