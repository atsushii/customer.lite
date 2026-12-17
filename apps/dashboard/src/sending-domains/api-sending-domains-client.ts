// SPDX-License-Identifier: AGPL-3.0-only
import { createApiClient, type ClientOptions } from "@customer-lite/api-client";
import { WORKSPACE_HEADER } from "../workspace-header";
import type { SendingDomainsClient } from "./sending-domains-client";

/**
 * The sending domain actions on the API of this origin, with the session cookie and the workspace
 * named in its header on every call. `fetch` replaces the browser's, for tests.
 */
export function createApiSendingDomainsClient({
  fetch,
}: Pick<ClientOptions, "fetch"> = {}): SendingDomainsClient {
  const inWorkspace = (workspaceId: string) =>
    createApiClient({ fetch, headers: () => ({ [WORKSPACE_HEADER]: workspaceId }) });

  return {
    async listSendingDomains(workspaceId) {
      return (await inWorkspace(workspaceId).call("sendingDomains.list")).sendingDomains;
    },
    getSendingDomain(workspaceId, domainId) {
      return inWorkspace(workspaceId).call("sendingDomains.get", { domainId });
    },
    addSendingDomain(workspaceId, domain) {
      return inWorkspace(workspaceId).call("sendingDomains.add", { domain });
    },
    verifySendingDomain(workspaceId, domainId) {
      return inWorkspace(workspaceId).call("sendingDomains.verify", { domainId });
    },
    removeSendingDomain(workspaceId, domainId) {
      return inWorkspace(workspaceId).call("sendingDomains.remove", { domainId });
    },
  };
}
