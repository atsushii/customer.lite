// SPDX-License-Identifier: AGPL-3.0-only
import { TRACKING_NEEDS_A_HOST } from "./hints";

/**
 * The tracking a new workspace or project gets, said where it is created so it is hard to miss
 * (ADR 0046, amendment of 2026-11-22): on by default, and where an admin turns it off. It asks for
 * no choice: on by default is the maintainer's decision. `id` is for the create button's
 * `aria-describedby`, so it is read with the button.
 */
export function TrackingDefaultNote({
  id,
  created,
}: {
  id: string;
  created: "workspace" | "project";
}) {
  return (
    <div className="creation-note" id={id}>
      <p>
        <strong>Open and click tracking is on by default</strong>
      </p>
      <p className="muted">
        {`It covers opens and clicks in the new ${created}'s HTML email. An admin can turn either off in Settings, under Tracking, right after it is created. ${TRACKING_NEEDS_A_HOST}`}
      </p>
    </div>
  );
}
