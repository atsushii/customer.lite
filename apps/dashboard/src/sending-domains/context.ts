// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext } from "react";
import type { SendingDomainsClient } from "./sending-domains-client";

export const SendingDomainsClientContext = createContext<SendingDomainsClient | null>(null);

export function useSendingDomainsClient(): SendingDomainsClient {
  const client = useContext(SendingDomainsClientContext);
  if (client === null) {
    throw new Error("useSendingDomainsClient is used outside SendingDomainsClientContext");
  }
  return client;
}
