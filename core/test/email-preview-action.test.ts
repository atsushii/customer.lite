// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from "vitest";
import {
  apiActions,
  invokeApiAction,
  type ActionDeps,
  type ApiCaller,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

it("renders sample data with read access and no storage or delivery dependencies", async () => {
  const action = apiActions.find((a) => a.name === "emails.preview")!;
  const caller: ApiCaller = {
    principal: "project_key",
    credential: "api_key",
    keyId: "key_preview",
    scope: scopeForTest("wsp_a", "prj_a"),
    apiScopes: ["read"],
  };
  const execute = vi.fn(() => {
    throw new Error("sample preview touched the project store");
  });
  const deps = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    executor: { execute },
  } as unknown as ActionDeps;
  const input = {
    content: { subject: "", body: "{{ customer.id }}", html: "<p>{{ customer.name }}</p>" },
    sample: { attributes: { name: "A&B" } },
  };
  const output = await invokeApiAction(action, caller, deps, input);
  expect(output).toMatchObject({ subject: "", text: "", html: "<p>A&amp;B</p>", problems: [] });
  expect(await invokeApiAction(action, caller, deps, input)).toEqual(output);
  await expect(
    invokeApiAction(action, { ...caller, apiScopes: ["write"] }, deps, input),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(execute).not.toHaveBeenCalled();
});
