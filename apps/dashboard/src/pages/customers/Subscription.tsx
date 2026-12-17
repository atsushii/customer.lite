// SPDX-License-Identifier: AGPL-3.0-only
import type { Customer } from "../../project/project-client";
import { formatDateTime } from "../../ui/format";
import { Status } from "../../ui/Status";

/** Subscribed, or Unsubscribed with when, if `withTime`. */
export function Subscription({
  customer,
  withTime = false,
}: {
  customer: Customer;
  withTime?: boolean;
}) {
  if (!customer.unsubscribed) return <Status tone="filled">Subscribed</Status>;
  return (
    <>
      <Status tone="hollow">Unsubscribed</Status>
      {withTime && customer.unsubscribedAt !== null ? (
        <span className="muted numeric">on {formatDateTime(customer.unsubscribedAt)}</span>
      ) : null}
    </>
  );
}
