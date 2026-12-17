// SPDX-License-Identifier: AGPL-3.0-only
import { BILLING_META_NAME } from "./billing-meta";

/** Whether the installation enforces billing (cloud mode), as the page says: never where it does not say so. */
export function billingOn(): boolean {
  return (
    document.querySelector(`meta[name="${BILLING_META_NAME}"]`)?.getAttribute("content") === "true"
  );
}
