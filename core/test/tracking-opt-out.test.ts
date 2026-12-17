// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  actions,
  invokeApiAction,
  type ActionDeps,
  type ApiAction,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// trackingOptOut is a reserved customer attribute (ADR 0046): only `true` opts a
// customer out, so customers.upsert refuses any other kind of value rather than
// keep tracking a customer whose opt-out was written as "yes" or 1.

const upsert = actions.find((a) => a.name === "customers.upsert") as ApiAction;
const caller = {
  principal: "project_key" as const,
  credential: "api_key" as const,
  keyId: "key_test",
  scope: scopeForTest("wsp_1", "prj_1"),
  apiScopes: ["write"] as const,
};

function deps() {
  const writes: unknown[] = [];
  const value = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    executor: {
      execute: async (_scope: unknown, _command: string, input: { id: string }) => {
        writes.push(input);
        return {
          id: input.id,
          email: null,
          attributes: {},
          unsubscribedAt: null,
          createdAt: 0,
          updatedAt: 0,
        };
      },
    },
  } as unknown as ActionDeps;
  return { deps: value, writes };
}

describe("the trackingOptOut attribute", () => {
  it.each([[true], [false], [null]])("accepts %s", async (value) => {
    const { deps: d, writes } = deps();
    await invokeApiAction(upsert, caller, d, { id: "ada", attributes: { trackingOptOut: value } });
    expect(writes).toEqual([{ id: "ada", attributes: { trackingOptOut: value } }]);
  });

  it.each([
    ["a string", "true"],
    ["a number", 1],
  ])("refuses %s, pointing at the attribute, before the store", async (_case, value) => {
    const { deps: d, writes } = deps();
    await expect(
      invokeApiAction(upsert, caller, d, { id: "ada", attributes: { trackingOptOut: value } }),
    ).rejects.toMatchObject({
      code: "validation_error",
      issues: [{ path: "attributes.trackingOptOut" }],
    });
    expect(writes).toEqual([]);
  });
});
