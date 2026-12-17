// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";

/**
 * A value of the live version under the one on screen that differs from it, as "In live v4:
 * Wait 3 days" (DESIGN.md, "Workflow steps", view mode).
 */
export function InLive({ version, children }: { version: number; children: ReactNode }) {
  return (
    // A div: a body's live value is a block.
    <div className="flow-in-live">
      <span className="flow-in-live-label">In live v{version}:</span> {children}
    </div>
  );
}
