// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  actions,
  apiActions,
  CREDENTIAL_PREFIXES,
  defineApiAction,
  invokeApiAction,
  type ActionDeps,
  listUnsubscribeHeaders,
  mintUnsubscribeToken,
  oneClickUnsubscribeUrl,
  redactForLog,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// One-click unsubscribe (RFC 8058, ADR 0024, ADR 0036): only marketing mail gets
// a token, the headers have RFC 8058's exact form, and the URL holds IDs and the
// token only, which log redaction masks.

const ids = { next: (prefix: string) => `${prefix}_1`, secret: () => "A".repeat(43) };

describe("one-click unsubscribe", () => {
  it("mints a prefixed token for marketing mail and none for transactional mail", () => {
    expect(mintUnsubscribeToken("marketing", ids)).toBe(`cl_unsub_${"A".repeat(43)}`);
    expect(mintUnsubscribeToken("transactional", ids)).toBeNull();
  });

  it("builds the HTTPS link from the origin, the project, the message, and the token only", () => {
    const url = oneClickUnsubscribeUrl(
      "https://app.example.test",
      "prj_1",
      "msg_abc",
      "cl_unsub_t",
    );
    expect(url).toBe("https://app.example.test/u/prj_1/msg_abc/cl_unsub_t");
  });

  it("gives both RFC 8058 headers", () => {
    expect(listUnsubscribeHeaders("https://app.example.test/u/prj_1/msg_abc/cl_unsub_t")).toEqual({
      "List-Unsubscribe": "<https://app.example.test/u/prj_1/msg_abc/cl_unsub_t>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("is masked in logs like any other credential", () => {
    const token = mintUnsubscribeToken("marketing", ids)!;
    expect(CREDENTIAL_PREFIXES.unsubscribeToken).toBe("cl_unsub_");
    const line = redactForLog(`POST /u/prj_1/msg_abc/${token} failed`);
    expect(line).toBe("POST /u/prj_1/msg_abc/cl_unsub_[redacted] failed");
    expect(line).not.toContain(token);
  });
});

describe("the unsubscribe endpoint", () => {
  it("is an endpoint authenticated by the link, not an API action or MCP tool", () => {
    const endpoint = actions.find((a) => a.name === "customers.unsubscribeByLink");
    expect(endpoint).toMatchObject({
      kind: "endpoint",
      auth: "unsubscribe_link",
      method: "POST",
      path: "/u/:projectId/:messageId/:token",
    });
    expect(apiActions.map((a) => a.name)).not.toContain("customers.unsubscribeByLink");
  });

  it("cannot be reached from an api action, whatever its handler does", async () => {
    const execute = vi.fn();
    const probe = defineApiAction({
      kind: "api",
      name: "probes.unsubscribe",
      description: "Tries to unsubscribe through a link with an API key.",
      method: "POST",
      path: "/api/probes/unsubscribe",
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
        await deps.executor.execute(scope, "unsubscribeByLink", { messageId: "m", token: "t" });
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
          scope: scopeForTest("wsp_1", "prj_1"),
          apiScopes: ["admin"],
        },
        deps,
        {},
      ),
    ).rejects.toThrow("the unsubscribeByLink command cannot run from an api action");
    expect(execute).not.toHaveBeenCalled();
  });

  it("answers 404 for a project the control plane does not know, without addressing a project store", async () => {
    const endpoint = actions.find((a) => a.name === "customers.unsubscribeByLink");
    if (endpoint?.kind !== "endpoint") throw new Error("not an endpoint");
    const execute = vi.fn();
    const findProject = vi.fn(async () => null);
    const deps = {
      apiAccess: unrestrictedApiAccess,
      clock: { now: () => 0 },
      executor: { execute },
      controlStore: { findProject },
    } as unknown as ActionDeps;
    const result = await endpoint.handler(
      { deps, params: { projectId: "prj_unknown", messageId: "msg_1", token: "cl_unsub_x" } },
      { headers: {}, body: "List-Unsubscribe=One-Click" },
    );
    expect(result.status).toBe(404);
    expect(findProject).toHaveBeenCalledWith("prj_unknown");
    expect(execute).not.toHaveBeenCalled();
  });
});
