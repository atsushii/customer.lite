// SPDX-License-Identifier: AGPL-3.0-only
import type { SignInClient } from "../auth/sign-in-client";
import { createApiWorkspacesClient } from "./api-workspaces-client";
import { createFakeWorkspacesClient } from "./fake-workspaces-client";
import type { WorkspacesClient } from "./workspaces-client";

// The one place that chooses how the dashboard reads workspaces, as auth/index.ts
// does for sign-in: `vite` development uses the fake, as the signed-in user of the
// fake sign-in; a production build calls the API on its own origin.

export function createWorkspacesClient(signIn: SignInClient): WorkspacesClient {
  return import.meta.env.DEV
    ? createFakeWorkspacesClient({
        currentUser: async () => (await signIn.getSession())?.user ?? null,
        // Development sends no mail, so an invitation answers its link, to follow by hand.
        delivery: "link",
      })
    : createApiWorkspacesClient();
}
