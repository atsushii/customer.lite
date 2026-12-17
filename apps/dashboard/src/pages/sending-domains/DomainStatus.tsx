// SPDX-License-Identifier: AGPL-3.0-only
import type { SendingDomain } from "../../sending-domains/sending-domains-client";
import { statusTone, statusWords } from "../../sending-domains/words";
import { formatDateTime } from "../../ui/format";
import { Status } from "../../ui/Status";

/** A domain's status: its mark and plain words, then the API's own word in muted mono. */
export function StatusWords({ domain }: { domain: SendingDomain }) {
  return (
    <>
      <Status tone={statusTone(domain.status)}>{statusWords(domain)}</Status>{" "}
      <span className="mono muted">{domain.status}</span>
    </>
  );
}

/** When the domain was last checked, or that it has not been yet. */
export function LastChecked({ at }: { at: number | null }) {
  return at === null ? (
    <span className="muted">Not yet</span>
  ) : (
    <span className="numeric">{formatDateTime(at)}</span>
  );
}
