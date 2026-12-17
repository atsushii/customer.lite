// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createApiSendingDomainsClient } from "../src/sending-domains/api-sending-domains-client";
import { PROJECT_HEADER } from "../src/project-header";
import { WORKSPACE_HEADER } from "../src/workspace-header";

/** A client whose fetch records each request and answers `answer` with 200. */
function recording(answer: unknown) {
  const sent: { method: string; path: string; headers: Record<string, string>; body: unknown }[] =
    [];
  const client = createApiSendingDomainsClient({
    fetch: async (input, init) => {
      sent.push({
        method: init?.method ?? "GET",
        path: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      return new Response(JSON.stringify(answer), { status: 200 });
    },
  });
  return { client, sent };
}

describe("the sending domain actions on the API", () => {
  it("names the workspace in the header of every call, and no project", async () => {
    const { client, sent } = recording({ sendingDomains: [] });
    await client.listSendingDomains("ws_1");
    await client.getSendingDomain("ws_1", "sdm/1");
    await client.addSendingDomain("ws_1", "jane@example.com");
    await client.verifySendingDomain("ws_1", "sdm_1");
    await client.removeSendingDomain("ws_1", "sdm_1");
    expect(sent.map(({ method, path, body }) => [method, path, body])).toEqual([
      ["GET", "/api/sending-domains", undefined],
      ["GET", "/api/sending-domains/sdm%2F1", undefined],
      ["POST", "/api/sending-domains", { domain: "jane@example.com" }],
      ["POST", "/api/sending-domains/sdm_1/verify", {}],
      ["POST", "/api/sending-domains/sdm_1/remove", {}],
    ]);
    for (const { headers } of sent) {
      expect(headers[WORKSPACE_HEADER]).toBe("ws_1");
      expect(headers[PROJECT_HEADER]).toBeUndefined();
    }
  });

  it("answers the list's domains", async () => {
    const { client } = recording({ sendingDomains: [{ id: "sdm_1" }] });
    expect(await client.listSendingDomains("ws_1")).toEqual([{ id: "sdm_1" }]);
  });
});
