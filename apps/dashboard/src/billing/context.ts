// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext } from "react";
import type { BillingClient } from "./billing-client";

export const BillingClientContext = createContext<BillingClient | null>(null);

export function useBillingClient(): BillingClient {
  const client = useContext(BillingClientContext);
  if (client === null) throw new Error("useBillingClient is used outside BillingClientContext");
  return client;
}
