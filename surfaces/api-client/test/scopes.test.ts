// SPDX-License-Identifier: AGPL-3.0-only
import * as core from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { API_SCOPES, GRANT_SCOPES_OF_ROLE, SCOPE_PERMISSION_NAMES } from "../src/index";

describe("the scopes the consent page offers", () => {
  it("are core's: the API scopes, and what each role may give a grant", () => {
    expect(API_SCOPES).toEqual(core.API_SCOPES);
    expect(GRANT_SCOPES_OF_ROLE).toEqual(core.GRANT_SCOPES_OF_ROLE);
    expect(SCOPE_PERMISSION_NAMES).toEqual(core.SCOPE_PERMISSION_NAMES);
  });
});
