// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkspacesClient } from "../workspaces/workspaces-client";
import { createApiSendingDomainsClient } from "./api-sending-domains-client";
import { createFakeSendingDomainsClient } from "./fake-sending-domains-client";
import type { SendingDomainsClient } from "./sending-domains-client";

// The one place that chooses how the dashboard reads sending domains, as workspaces/index.ts does:
// `vite` development uses the fake, over the workspaces client's roles; a production build calls
// the API on its own origin.

export function createSendingDomainsClient(workspaces: WorkspacesClient): SendingDomainsClient {
  return import.meta.env.DEV
    ? createFakeSendingDomainsClient({
        roleOf: async (workspaceId) =>
          (await workspaces.listWorkspaces()).find((w) => w.id === workspaceId)?.role ?? null,
      })
    : createApiSendingDomainsClient();
}
