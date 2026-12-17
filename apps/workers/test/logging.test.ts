// SPDX-License-Identifier: AGPL-3.0-only
import type { DeliveryJob } from "@customer-lite/core";
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorker, logWakeItemFailure } from "../src/worker";
import { clock } from "./worker";

// The Worker's own log lines carry no secrets or personal data (ADR 0032): each
// goes through logError, so only a redacted error summary is logged.

afterEach(() => {
  vi.restoreAllMocks();
});

function message(body: unknown) {
  return { body, ack: vi.fn(), retry: vi.fn() };
}

async function runQueue(workerEnv: Cloudflare.Env, body: unknown) {
  const msg = message(body);
  const batch = { messages: [msg] } as unknown as MessageBatch<DeliveryJob>;
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
  await createWorker({ clock }).queue!(batch, workerEnv, ctx);
  return msg;
}

describe("worker logs", () => {
  it("logs a failed wake item by kind with the redacted error", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    logWakeItemFailure({
      item: { kind: "message", id: "msg_1" },
      error: new Error("refused ann@example.com with cl_sk_secret"),
      quarantined: true,
    });
    expect(log.mock.calls).toEqual([
      [
        "wake item message failed and was quarantined",
        "Error: refused [email] with cl_sk_[redacted]",
      ],
    ]);
  });

  it("logs a dropped delivery job without its payload", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const msg = await runQueue(env, { v: 99, email: "ann@example.com" });
    expect(msg.ack).toHaveBeenCalled();
    expect(log.mock.calls).toEqual([["dropping a queue message with an unknown payload"]]);
  });

  it("logs a failed delivery job with the redacted error, not the error object", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = () => {
      throw new Error("store down for ann@example.com at 203.0.113.7");
    };
    const brokenEnv = { ...env, PROJECTS: { idFromName: down, get: down } } as never;
    const job: DeliveryJob = {
      v: 1,
      kind: "deliver",
      workspaceId: "wsp_log",
      projectId: "prj_log",
      messageId: "msg_log",
    };
    const msg = await runQueue(brokenEnv, job);
    expect(msg.retry).toHaveBeenCalled();
    expect(log.mock.calls).toEqual([
      ["delivery job failed", "Error: store down for [email] at [ip]"],
    ]);
  });

  const click = {
    v: 1,
    kind: "click",
    eventId: "evt_log",
    projectId: "prj_click_log",
    messageId: "msg_log",
    linkIndex: 0,
    at: 0,
    class: "direct",
    reason: null,
    classifierVersion: "test-1",
  };

  it("drops recorded clicks of a project the control plane does not know, logged by its ID", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const msg = await runQueue(env, click);
    expect(msg.ack).toHaveBeenCalled();
    expect(log.mock.calls).toEqual([
      ["dropping 1 recorded clicks and opens of unknown project prj_click_log"],
    ]);
  });

  it("retries recorded clicks when the control plane fails, and logs only the redacted error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = () => {
      throw new Error("control plane down at 203.0.113.7");
    };
    const msg = await runQueue({ ...env, CONTROL_DB: { prepare: down } } as never, click);
    expect(msg.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(msg.ack).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([
      [
        "recording clicks and opens of project prj_click_log failed",
        "Error: control plane down at [ip]",
      ],
    ]);
  });

  it.each([
    ["another kind", { ...click, kind: "view" }],
    ["another version", { ...click, v: 2 }],
  ])(
    "keeps a queue message of %s on the queue, for the release that reads it",
    async (_case, body) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const msg = await runQueue(env, body);
      expect(msg.retry).toHaveBeenCalledWith({ delaySeconds: 300 });
      expect(msg.ack).not.toHaveBeenCalled();
      expect(log.mock.calls).toEqual([["retrying a queue message newer than this release reads"]]);
    },
  );

  it("reads a recorded open as it reads a click", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { linkIndex: _link, ...rest } = click;
    const msg = await runQueue(env, { ...rest, kind: "open" });
    expect(msg.ack).toHaveBeenCalled();
    expect(log.mock.calls).toEqual([
      ["dropping 1 recorded clicks and opens of unknown project prj_click_log"],
    ]);
  });

  it("drops a version-1 click it cannot read, without its payload", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const msg = await runQueue(env, { ...click, ip: "203.0.113.7" });
    expect(msg.ack).toHaveBeenCalled();
    expect(log.mock.calls).toEqual([["dropping a queue message with an unknown payload"]]);
  });
});
