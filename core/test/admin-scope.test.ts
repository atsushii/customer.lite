// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { apiActions } from "../src/index";

// What the admin scope allows is written out by hand where people read it, not derived from the
// declarations. This pins the declared set, so a change to it fails here and names the texts to
// update. The workspace's part of changes.list, which ADR 0051 also lists, is not pinned: it
// follows the caller's permission (readsWorkspaceChanges), not an action's scope.
describe("the admin scope", () => {
  it("is the scope of exactly these actions", () => {
    const adminScoped = apiActions
      .filter((action) => action.scope === "admin")
      .map((action) => action.name)
      .sort();
    expect(
      adminScoped,
      "The actions that need the admin scope changed. Update the texts that say what the admin " +
        "permission allows or leaves behind: its description in apps/dashboard/src/permissions.ts, " +
        "the revoke warning in apps/dashboard/src/pages/connected-assistants/ConnectedAssistants.tsx " +
        "and its bullet in apps/dashboard/DESIGN.md, and ADR 0051 " +
        "(docs/decisions/0051-mcp-oauth-in-the-first-release.md), in a new dated amendment. " +
        "Then update this list.",
    ).toEqual([
      "projects.setTracking",
      "sending.resume",
      "sendingDomains.add",
      "sendingDomains.remove",
      "sendingDomains.verify",
      "webhookEndpoints.create",
      "webhookEndpoints.delete",
      "webhookEndpoints.get",
      "webhookEndpoints.list",
      "webhookEndpoints.rotateSecret",
      "webhookEndpoints.test",
      "webhookEndpoints.update",
      "workflows.activate",
      "workflows.resume",
      "workflows.setTracking",
    ]);
  });
});
