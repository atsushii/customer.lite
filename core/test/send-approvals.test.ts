// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  actions,
  apiActions,
  defineApiAction,
  invokeApiAction,
  outputJsonSchema,
  type ActionDeps,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// Send approval by a human (ADR 0033): only the link-authenticated view and
// decision endpoints open an approval link, and no API or MCP output carries a
// link secret.

const scope = scopeForTest("wsp_1", "prj_1");

describe.each([
  { command: "viewSendApproval", input: { linkId: "apl_1", secret: "s" } },
  {
    command: "decideSendApproval",
    input: { linkId: "apl_1", secret: "s", decision: "approve" },
  },
] as const)("the $command command", ({ command, input }) => {
  it("cannot be reached from an api action, whatever its handler does", async () => {
    const execute = vi.fn(async () => ({ status: "not_found" }));
    const probe = defineApiAction({
      kind: "api",
      name: "probes.approval",
      description: "Tries to open an approval link with an API key.",
      method: "POST",
      path: "/api/probes/approval",
      principal: "project_key",
      target: "project",
      role: "admin",
      scope: "admin",
      annotations: { readOnly: false, idempotent: false, destructive: false },
      errors: [],
      input: z.object({}),
      output: z.object({}),
      handler: async ({ scope, deps }) => {
        // @ts-expect-error api actions get an executor without the endpoint-only commands
        await deps.executor.execute(scope, command, input);
        return {};
      },
    });
    const deps = {
      apiAccess: unrestrictedApiAccess,
      clock: { now: () => 0 },
      executor: { execute },
    } as unknown as ActionDeps;
    await expect(
      invokeApiAction(
        probe,
        {
          principal: "project_key",
          credential: "api_key",
          keyId: "key_test",
          scope,
          apiScopes: ["admin"],
        },
        deps,
        {},
      ),
    ).rejects.toThrow(`the ${command} command cannot run from an api action`);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe.each([
  { name: "sendApprovals.view", body: { secret: "cl_apsec_x" }, malformed: { secret: "" } },
  {
    name: "sendApprovals.decide",
    body: { secret: "cl_apsec_x", decision: "approve" },
    malformed: { secret: "x", decision: "maybe" },
  },
])("the $name endpoint", ({ name, body, malformed }) => {
  it("is authenticated by the approval link, not an API action or MCP tool", () => {
    const endpoint = actions.find((a) => a.name === name);
    expect(endpoint).toMatchObject({ kind: "endpoint", auth: "approval_link", method: "POST" });
    expect(apiActions.map((a) => a.name)).not.toContain(name);
  });

  it("answers 404 for a project the control plane does not know or whose workspace is closed, without addressing a project store", async () => {
    const endpoint = actions.find((a) => a.name === name);
    if (endpoint?.kind !== "endpoint") throw new Error("not an endpoint");
    const execute = vi.fn();
    // The project of an open workspace only (ADR 0064): unknown and closed answer alike.
    const findOpenProject = vi.fn(async () => null);
    const deps = {
      apiAccess: unrestrictedApiAccess,
      clock: { now: () => 0 },
      executor: { execute },
      controlStore: { findOpenProject },
    } as unknown as ActionDeps;
    const result = await endpoint.handler(
      { deps, params: { projectId: "prj_unknown", linkId: "apl_1" } },
      { headers: {}, body: JSON.stringify(body) },
    );
    expect(result.status).toBe(404);
    expect(findOpenProject).toHaveBeenCalledWith("prj_unknown");
    expect(execute).not.toHaveBeenCalled();

    const refused = await endpoint.handler(
      { deps, params: { projectId: "prj_unknown", linkId: "apl_1" } },
      { headers: {}, body: JSON.stringify(malformed) },
    );
    expect(refused.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });
});

/** Every property name in a JSON Schema, at any depth. */
function propertyNames(json: unknown): string[] {
  if (typeof json !== "object" || json === null) return [];
  return Object.entries(json).flatMap(([key, value]) => [
    ...(key === "properties" && typeof value === "object" && value !== null
      ? Object.keys(value)
      : []),
    ...propertyNames(value),
  ]);
}

describe("api action outputs", () => {
  // A send confirmation token is returned only by the call that issues it (ADR 0050), and an
  // API key's plaintext only by the call that creates it (ADR 0026).
  it("have no secret or link field except workflows.activate's approvalLink, an invitation's link, the confirmation tokens, and the new API key", () => {
    const fields = apiActions.flatMap((action) =>
      propertyNames(outputJsonSchema(action))
        .filter((name) => /secret|link|token/i.test(name))
        .map((name) => `${action.name}.${name}`),
    );
    expect(fields.sort()).toEqual(
      [
        "apiKeys.create.secret",
        // An invitation's link, answered only when nothing is mailed, to the inviting admin's
        // session (ADR 0070); null otherwise.
        "invitations.create.link",
        // A recorded click's position among the message's links: a number, never the link itself.
        "messages.get.linkIndex",
        // The new webhook signing secret (ADR 0059), beside the endpoint whose view shows it
        // redacted under `signing`.
        "webhookEndpoints.create.secret",
        "webhookEndpoints.rotateSecret.secret",
        "workflows.activate.approvalLink",
        "workflows.activate.token",
        "workflows.resume.token",
        "sending.resume.token",
      ].sort(),
    );
  });
});
