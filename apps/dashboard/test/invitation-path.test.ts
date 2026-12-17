// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
// Read as text: the dashboard may not import core (ADR 0018), so this test is what keeps the
// accept page's route at the path core puts in an invitation's link.
import coreInvitations from "../../../core/src/actions/invitations.ts?raw";
import coreDelivery from "../../../core/src/invitations/delivery.ts?raw";
import { CORE_ASK_AGAIN } from "../src/pages/invitations/AcceptInvitation";
import { ACCEPT_INVITATION_PATH } from "../src/pages/invitations/paths";

describe("the accept page's path", () => {
  it("is the path core builds an invitation's link with", () => {
    expect(coreDelivery).toContain(
      `export const INVITATION_ACCEPT_PATH = "${ACCEPT_INVITATION_PATH}";`,
    );
  });

  it("knows the words core's accept refusals ask for a new invitation with", () => {
    expect(coreInvitations).toContain(`const ASK_AGAIN = "${CORE_ASK_AGAIN}";`);
    // A used link's refusal does not ask, so the page adds the ask for it.
    expect(coreInvitations).toContain(
      `new ActionError("conflict", "this invitation has already been used")`,
    );
  });
});
