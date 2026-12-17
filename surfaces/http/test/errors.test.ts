// SPDX-License-Identifier: AGPL-3.0-only
import {
  actions,
  defineEndpointAction,
  callerRecipients,
  responseApprovalDelivery,
  type ActionDeps,
  type ApprovalDeliveryRequest,
  type IdGenerator,
  StoreBusyError,
  unrestrictedApiAccess,
} from "@customer-lite/core";
import { probeApiAction } from "@customer-lite/core/testing";
import { describe, expect, it, vi } from "vitest";
import { createHttpApp } from "../src/index";

describe("unexpected errors", () => {
  it("answer internal_error without the cause, and are logged with secrets and personal data redacted", async () => {
    const failing = defineEndpointAction({
      kind: "endpoint",
      name: "probes.fail",
      description: "An endpoint that fails.",
      method: "POST",
      path: "/probes/fail",
      auth: "provider_signature",
      handler: () =>
        Promise.reject(new Error("refused cl_rk_live1 with Bearer abc.def for ann@example.com")),
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await createHttpApp({} as ActionDeps, { actions: [failing] }).request(
      "/probes/fail",
      {
        method: "POST",
      },
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "internal error" },
    });
    expect(log).toHaveBeenCalledWith(
      "unhandled error",
      "Error: refused cl_rk_[redacted] with Bearer [redacted] for [email]",
    );
  });
});

// ADR 0079, decision 15: a control-plane write whose tries all failed under contention.
describe("a busy store", () => {
  const busyBody = {
    error: {
      code: "temporarily_unavailable",
      message: "the service is busy; try again shortly",
    },
  };

  it("answers an API action temporarily_unavailable with 503 and Retry-After, logged by its name only", async () => {
    const probe = probeApiAction({
      result: () => Promise.reject(new StoreBusyError()),
    });
    const deps = {
      controlStore: {
        findApiKey: async () => ({
          keyId: "key_1",
          project: { workspaceId: "wsp_1", projectId: "prj_1" },
          lastUsedAt: 0,
        }),
        recordApiKeyUse: async () => {},
      },
      clock: { now: () => 0 },
      apiAccess: unrestrictedApiAccess,
    } as unknown as ActionDeps;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await createHttpApp(deps, { actions: [probe.action] }).request("/api/probes", {
      method: "POST",
      headers: {
        authorization: "Bearer cl_sk_0123456789abcdefghij",
        "content-type": "application/json",
      },
      body: JSON.stringify({ n: 1 }),
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    // The body is the constant one; the runner's test shows the error carries nothing of the database's.
    expect(await response.json()).toEqual(busyBody);
    expect(log).toHaveBeenCalledWith("answered temporarily_unavailable: StoreBusyError");
    log.mockRestore();
  });

  it("answers the same way when the store is busy while the API key is looked up, and runs nothing", async () => {
    const probe = probeApiAction();
    const deps = {
      controlStore: { findApiKey: () => Promise.reject(new StoreBusyError()) },
      clock: { now: () => 0 },
      apiAccess: unrestrictedApiAccess,
    } as unknown as ActionDeps;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await createHttpApp(deps, { actions: [probe.action] }).request("/api/probes", {
      method: "POST",
      headers: {
        authorization: "Bearer cl_sk_0123456789abcdefghij",
        "content-type": "application/json",
      },
      body: JSON.stringify({ n: 1 }),
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual(busyBody);
    expect(probe.calls).toEqual([]);
    log.mockRestore();
  });

  it("answers an endpoint action the same way", async () => {
    const busy = defineEndpointAction({
      kind: "endpoint",
      name: "probes.busy",
      description: "An endpoint whose store is busy.",
      method: "POST",
      path: "/probes/busy",
      auth: "provider_signature",
      handler: () => Promise.reject(new StoreBusyError()),
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await createHttpApp({} as ActionDeps, { actions: [busy] }).request(
      "/probes/busy",
      { method: "POST" },
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual(busyBody);
    log.mockRestore();
  });
});

/** Random enough for one test: surfaces may not import the WebCrypto adapter. */
const ids: IdGenerator = {
  next: (prefix) => `${prefix}_1`,
  secret: () =>
    Array.from({ length: 43 }, (_, i) => "abcdefghijklmnopqrstuvwxyz"[(i * 7) % 26]).join(""),
};

describe("a failing approval delivery", () => {
  it("is logged without the approval link's secret or the confirmation token", async () => {
    const workflowsActivate = actions.find((a) => a.name === "workflows.activate")!;
    const workflow = {
      id: "welcome",
      name: "Welcome",
      status: "draft",
      latestVersion: 1,
      liveVersion: null,
      activationEpoch: 0,
      reentryPolicy: "no-while-active",
      definition: { trigger: { type: "event", event: "signup" }, steps: [] },
      createdAt: 1,
      updatedAt: 1,
    };
    const approval = { id: "apr_1", workflowId: "welcome", version: 1 };
    const links = [{ id: "apl_1", approverId: "caller", secretHash: "h" }];
    const response = responseApprovalDelivery("https://app.test");
    let secret = "";
    const deps = {
      controlStore: {
        findApiKey: async () => ({
          keyId: "key_1",
          project: { projectId: "prj_1", workspaceId: "wsp_1" },
          lastUsedAt: null,
        }),
        sendApprovalRequired: async () => true,
        recordApiKeyUse: async () => {},
      },
      clock: { now: () => 1 },
      apiAccess: unrestrictedApiAccess,
      executor: {
        execute: async (_scope: unknown, command: string) => {
          switch (command) {
            case "previewWorkflowActivation":
              return {
                content: {
                  recipients: { exact: false },
                  sends: [],
                  approvalRequired: true,
                  warnings: [],
                },
                bound: {},
              };
            case "issueSendConfirmation":
              return { status: "issued", expiresAt: 2 };
            case "findSendConfirmationReplay":
              return null;
            default:
              return { status: "approval_pending", workflow, approval, links };
          }
        },
      },
      sendConfirmation: { ttlMs: 1, issuedPerHour: 10 },
      ids,
      sendApproval: {
        dailyLinkCap: 10,
        recipients: callerRecipients,
        delivery: {
          // A broken adapter that puts the link into its error.
          deliver: async (request: ApprovalDeliveryRequest) => {
            const { approvalLink } = await response.deliver(request);
            secret = approvalLink!.split("#")[1]!;
            throw new Error(`could not mail ${approvalLink}`);
          },
        },
      },
    } as unknown as ActionDeps;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createHttpApp(deps, { actions: [workflowsActivate] });
    const activate = (body: unknown) =>
      app.request("/api/workflows/welcome/activate", {
        method: "POST",
        headers: {
          authorization: `Bearer cl_sk_${"k".repeat(20)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const preview = await activate({});
    const { token } = ((await preview.json()) as { confirmation: { token: string } }).confirmation;
    const answer = await activate({ confirmation: token });
    expect(answer.status).toBe(500);
    expect(secret).toMatch(/^cl_apsec_/);
    expect(token).toMatch(/^cl_conf_/);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret.slice("cl_apsec_".length));
    expect(JSON.stringify(log.mock.calls)).not.toContain(token.slice("cl_conf_".length));
    expect(JSON.stringify(await answer.json())).not.toContain(secret);
  });
});
