// SPDX-License-Identifier: AGPL-3.0-only
import { contactLink } from "../../help-links";
import { WebLink } from "../../ui/WebLink";
import type { WriteRefusal } from "./refusals";

/** A refused write, said in place: what the page says, the API's code, and the contact where it helps. */
export function RefusalAlert({ refusal }: { refusal: WriteRefusal }) {
  const contact = refusal.byHand ? contactLink() : null;
  return (
    <div className="form-error" role="alert">
      <p>{refusal.text}</p>
      {refusal.code === null ? null : (
        <p className="muted">
          Error code <span className="mono">{refusal.code}</span>
        </p>
      )}
      {contact === null ? null : (
        <p>
          <WebLink href={contact.href} web={contact.web}>
            Contact support
          </WebLink>
        </p>
      )}
    </div>
  );
}
