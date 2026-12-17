// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { writeRefusal } from "../src/pages/sending-domains/refusals";
import { SendingDomainsError } from "../src/sending-domains/fake-sending-domains-client";
import { SESSION_ENDED } from "../src/workspaces/reread";

describe("what a refused sending domain write says", () => {
  it.each([
    [
      "add",
      new TypeError("Failed to fetch"),
      "The domain may not have been added: no answer came from the server, or it failed. Try again; adding a domain the workspace has already changes nothing.",
      null,
    ],
    [
      "check",
      new SendingDomainsError("internal_error", "internal error"),
      "The check may not have been asked for: no answer came from the server, or it failed. Try again.",
      null,
    ],
    ["remove", new SendingDomainsError("unauthorized", "sign in"), SESSION_ENDED, "unauthorized"],
    [
      "remove",
      new SendingDomainsError("forbidden", "this action needs the admin role"),
      "Not removed: only admins can add, check, or remove a sending domain, and you may no longer be an admin of this workspace.",
      "forbidden",
    ],
    [
      "add",
      new SendingDomainsError("domain_limit_reached", "this workspace has 10 sending domains."),
      "Not added: this workspace has 10 sending domains.",
      "domain_limit_reached",
    ],
  ] as const)("%s, %o", (kind, error, text, code) => {
    expect(writeRefusal(kind, error)).toEqual({ text, code, byHand: false });
  });

  it("sends an installation that sets domains up by hand to its operator", () => {
    expect(
      writeRefusal("check", new SendingDomainsError("provisioning_unavailable", "by hand")),
    ).toEqual({
      text: "Not checked: this installation sets up sending domains by hand. Ask its operator to check it.",
      code: "provisioning_unavailable",
      byHand: true,
    });
  });
});
