// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  actions,
  apiActions,
  CREDENTIAL_PREFIXES,
  credentialIdentity,
  defineApiAction,
  hashSendConfirmationToken,
  invokeApiAction,
  redactForLog,
  sendRequestHash,
  toErrorBody,
  ActionError,
  type ActionDeps,
  type ApiAction,
} from "../src/index";
import { verifySendConfirmation } from "../src/commands/send-confirmations";
import type { CommandEnv, ProjectTx } from "../src/ports";
import type { SendConfirmationRecord } from "../src/records";
import { sendBindingHash } from "../src/send-confirmations/token";
import { scopeForTest } from "../src/testing";

// Preview-then-confirm (ADR 0050): what a token binds, and what dispatch derives
// for an action that can start sends. The commit path runs on every store in
// the ProjectExecutor contract (`testing/contracts/src/send-confirmations.ts`).

const scope = scopeForTest("wsp_1", "prj_1");
const activate = actions.find((a) => a.name === "workflows.activate") as ApiAction;

describe("the credential a token binds", () => {
  const key = (keyId: string) => ({
    principal: "project_key" as const,
    credential: "api_key" as const,
    keyId,
    scope,
    apiScopes: ["admin"] as const,
  });
  const session = (userId: string) => ({
    principal: "user" as const,
    credential: "session" as const,
    userId,
    signInMethod: null,
    selectedWorkspaceId: undefined,
    selectedProjectId: undefined,
  });

  it("is the API key's ID or the session's user ID, never the same for two credentials", () => {
    const identities = [key("key_a"), key("key_b"), session("key_a"), session("usr_b")].map(
      credentialIdentity,
    );
    expect(new Set(identities).size).toBe(4);
    expect(credentialIdentity(key("key_a"))).toBe(credentialIdentity(key("key_a")));
  });
});

describe("the call a token binds", () => {
  const hash = sendRequestHash;

  it("differs by credential, action, and input", () => {
    const base = hash("api_key:key_a", "workflows.activate", { id: "welcome" });
    expect(hash("api_key:key_b", "workflows.activate", { id: "welcome" })).not.toBe(base);
    expect(hash("api_key:key_a", "broadcasts.create", { id: "welcome" })).not.toBe(base);
    expect(hash("api_key:key_a", "workflows.activate", { id: "other" })).not.toBe(base);
  });

  it("reads the input as RFC 8785 canonical JSON, without the idempotency key", () => {
    const base = hash("c", "a.b", { id: "w", options: { x: 1, y: [1, 2] } });
    expect(hash("c", "a.b", { options: { y: [1, 2], x: 1 }, id: "w" })).toBe(base);
    expect(hash("c", "a.b", { id: "w", options: { x: 1, y: [1, 2] }, idempotencyKey: "k" })).toBe(
      base,
    );
    expect(hash("c", "a.b", { id: "w", options: { x: 1, y: [2, 1] } })).not.toBe(base);
  });

  it("stores the token as its SHA-256 hash", () => {
    const token = `cl_conf_${"a".repeat(43)}`;
    expect(hashSendConfirmationToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSendConfirmationToken(token)).not.toContain(token);
  });
});

describe("a send confirmation token in logs", () => {
  it("is a credential prefix, so log redaction masks it", () => {
    const token = `${CREDENTIAL_PREFIXES.sendConfirmation}${"Ab3_-".repeat(8)}xyz`;
    expect(CREDENTIAL_PREFIXES.sendConfirmation).toBe("cl_conf_");
    expect(redactForLog(`confirming with ${token} failed`)).toBe(
      "confirming with cl_conf_[redacted] failed",
    );
  });
});

describe("an action that can start sends", () => {
  it("takes a confirmation, and its input stays strict", () => {
    expect(activate.input.safeParse({ id: "w", confirmation: "cl_conf_x" }).success).toBe(true);
    expect(activate.input.safeParse({ id: "w" }).success).toBe(true);
    expect(activate.input.safeParse({ id: "w", status: "active" }).success).toBe(false);
  });

  it("answers in an envelope: a preview and token, or its own result", () => {
    const shape = (activate.output as z.ZodObject).shape;
    expect(Object.keys(shape)).toEqual(["status", "preview", "confirmation", "result"]);
  });

  it("may answer confirmation_invalid and rate_limited, and says how to confirm", () => {
    expect(activate.errors).toEqual(
      expect.arrayContaining(["confirmation_invalid", "rate_limited"]),
    );
    expect(activate.description).toContain("confirmation_required");
  });

  it("must be a project action, whose store holds its tokens", () => {
    expect(() =>
      defineApiAction({
        ...activate,
        name: "probes.workspace",
        principal: "user",
        target: "workspace",
        role: "admin",
        scope: null,
      } as unknown as Parameters<typeof defineApiAction>[0]),
    ).toThrow("must be a project action");
  });

  it("is only an action that declares it", () => {
    expect(apiActions.filter((a) => a.startsSends !== undefined).map((a) => a.name)).toEqual([
      "workflows.activate",
      "workflows.resume",
      "sending.resume",
    ]);
  });
});

describe("dispatch of an action that can start sends", () => {
  it("never runs it on the path without a confirmation, even past the declaration check", async () => {
    // `workspaces.list` (an actor action) whose declaration reads as not sending to the
    // declaration check, and as sending from then on: only `run`'s own guard stops it.
    const list = apiActions.find((a) => a.name === "workspaces.list") as ApiAction;
    let reads = 0;
    const forged = Object.defineProperty({ ...list }, "startsSends", {
      get: () => (reads++ === 0 ? undefined : activate.startsSends),
    }) as ApiAction;
    let ran = false;
    const deps = {
      workspaces: {
        list: async () => {
          ran = true;
          return [];
        },
      },
    } as unknown as ActionDeps;
    const caller = {
      principal: "user" as const,
      credential: "session" as const,
      userId: "usr_1",
      signInMethod: null,
      selectedWorkspaceId: undefined,
      selectedProjectId: undefined,
    };
    await expect(invokeApiAction(forged, caller, deps, {})).rejects.toThrow(
      "must run through runProjectAction",
    );
    expect(ran).toBe(false);
  });
});

describe("using a checked token", () => {
  it("fails, so the commit rolls back, when another transaction used it since the check", async () => {
    const stored: SendConfirmationRecord = {
      tokenHash: "t",
      requestHash: "r",
      bindingHash: "",
      createdAt: 0,
      expiresAt: 100,
      usedAt: null,
      resultReference: null,
    };
    const bound = { version: 1 };
    stored.bindingHash = sendBindingHash("r", bound);
    const tx = {
      sendConfirmations: {
        get: async () => stored,
        // Another transaction used it between `get` and `markUsed`.
        markUsed: async () => false,
      },
    } as unknown as ProjectTx;
    const env = { clock: { now: () => 10 } } as unknown as CommandEnv;
    const checked = await verifySendConfirmation(
      tx,
      env,
      { tokenHash: "t", requestHash: "r" },
      bound,
    );
    expect(checked).not.toBeNull();
    await expect(checked!.use()).rejects.toThrow("used concurrently");
  });
});

describe("the confirmation_invalid body", () => {
  it("carries a fresh preview and its token", () => {
    const preview = {
      action: "workflows.activate",
      recipients: { exact: false },
      sends: [],
      approvalRequired: true,
      warnings: [],
    };
    const confirmation = { token: "cl_conf_x", expiresAt: 1 };
    expect(
      toErrorBody(
        new ActionError("confirmation_invalid", "stale", undefined, undefined, {
          preview,
          confirmation,
        }),
      ),
    ).toEqual({ error: { code: "confirmation_invalid", message: "stale", preview, confirmation } });
    expect(toErrorBody(new ActionError("confirmation_invalid", "stale"))).toEqual({
      error: { code: "confirmation_invalid", message: "stale" },
    });
  });
});
