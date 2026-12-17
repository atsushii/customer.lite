// SPDX-License-Identifier: AGPL-3.0-only
import type { SendResult } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { createSesEmailProvider, sesSendConfigFromEnv } from "../src/index";

// A manual smoke test against the SES mailbox simulator in a sandbox account
// (ADR 0034). It is skipped unless SES_SMOKE_TEST=1, so CI never calls AWS.
// It checks the classification against real responses and prints each raw
// response so it can be anonymized and kept as a fixture. See README.md.

const env = process.env;
const enabled = env.SES_SMOKE_TEST === "1";
const tags = { projectId: "prj_smoke", messageId: "msg_smoke", attemptId: `att_${Date.now()}` };

function recordingFetch(): typeof fetch {
  return async (input, init) => {
    const response = await fetch(input, init);
    console.log(
      JSON.stringify({
        status: response.status,
        errorType: response.headers.get("x-amzn-errortype"),
        body: await response.clone().text(),
      }),
    );
    return response;
  };
}

async function send(
  to: string,
  overrides: { from?: string; configurationSet?: string; secretAccessKey?: string } = {},
): Promise<SendResult> {
  const config = sesSendConfigFromEnv(env);
  const provider = createSesEmailProvider({
    config: {
      ...config,
      secretAccessKey: overrides.secretAccessKey ?? config.secretAccessKey,
      configurationSets: {
        ...config.configurationSets,
        marketing: overrides.configurationSet ?? config.configurationSets.marketing,
      },
    },
    // Sending only: no event reaches this provider.
    events: { secret: "smoke-test-unused", accountId: null },
    fetch: recordingFetch(),
  });
  return provider.send(
    { to, from: overrides.from ?? env.SES_SMOKE_FROM!, subject: "Smoke test", text: "Smoke test" },
    tags,
    { stream: "marketing", providerTenant: env.SES_SMOKE_TENANT || null, providerRegion: null },
  );
}

describe.skipIf(!enabled)("SES mailbox simulator (manual)", () => {
  it("accepts a send to the success address", async () => {
    expect(await send("success@simulator.amazonses.com")).toMatchObject({ status: "accepted" });
  });

  it("accepts a send to the bounce address; the bounce arrives later as an event", async () => {
    expect(await send("bounce@simulator.amazonses.com")).toMatchObject({ status: "accepted" });
  });

  it("rejects an unverified sender permanently", async () => {
    expect(
      await send("success@simulator.amazonses.com", { from: "smoke@unverified.invalid" }),
    ).toEqual({ status: "rejected", retryable: false, providerReason: "message_rejected" });
  });

  it("reports a missing configuration set as unavailable", async () => {
    expect(
      await send("success@simulator.amazonses.com", { configurationSet: "missing-smoke-test" }),
    ).toEqual({ status: "unavailable", providerReason: "provider_configuration" });
  });

  it("reports a wrong secret key as unavailable", async () => {
    expect(
      await send("success@simulator.amazonses.com", { secretAccessKey: "not-the-secret-key" }),
    ).toEqual({ status: "unavailable", providerReason: "provider_auth" });
  });
});
