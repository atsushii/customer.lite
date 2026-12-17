// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { noAbuseScreening, type AbuseScreening } from "../src/extensions/abuse-screening";
import { screenSendingDomain } from "../src/sending-domains/screening";

// The abuse screening extension point (ADR 0039): the default allows every
// domain; the action's call fails closed, and logs by workspace ID and reason
// code only, never the domain (ADR 0032).

const WORKSPACE = "wsp_0123456789abcdef0123456789abcdef";
const DOMAIN = "lookalike-bank.example";
const REQUEST = { workspaceId: WORKSPACE, domain: DOMAIN };

let logged: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  logged = [];
});
function captureLogs() {
  vi.spyOn(console, "error").mockImplementation((...data: unknown[]) => {
    logged.push(data.map(String).join(" "));
  });
}

const screening = (screen: () => unknown): AbuseScreening => ({
  screenSendingDomain: screen as AbuseScreening["screenSendingDomain"],
});

describe("the default abuse screening", () => {
  it("allows every domain", async () => {
    await expect(noAbuseScreening.screenSendingDomain(REQUEST)).resolves.toEqual({
      decision: "allow",
    });
    await expect(screenSendingDomain(noAbuseScreening, REQUEST)).resolves.toBe("allowed");
  });
});

describe("screenSendingDomain", () => {
  it("passes the workspace and domain to the screen, and logs nothing for an allowed domain", async () => {
    captureLogs();
    const screen = vi.fn(async () => ({ decision: "allow" as const }));
    await screenSendingDomain({ screenSendingDomain: screen }, REQUEST);
    expect(screen).toHaveBeenCalledWith(REQUEST);
    expect(logged).toEqual([]);
  });

  it("refuses what the screen refuses, logging the workspace ID and reason code only", async () => {
    captureLogs();
    const result = await screenSendingDomain(
      screening(async () => ({ decision: "refuse", reason: "lookalike" })),
      REQUEST,
    );
    expect(result).toBe("refused");
    expect(logged).toEqual([
      `sending domain refused by screening: workspace ${WORKSPACE}, reason lookalike`,
    ]);
  });

  it("logs a reason that is no code as invalid_reason, so a reason naming the domain never reaches a log", async () => {
    captureLogs();
    for (const reason of [`looks like ${DOMAIN}`, undefined]) {
      await screenSendingDomain(
        screening(async () => ({ decision: "refuse", reason })),
        REQUEST,
      );
    }
    expect(logged).toEqual([
      `sending domain refused by screening: workspace ${WORKSPACE}, reason invalid_reason`,
      `sending domain refused by screening: workspace ${WORKSPACE}, reason invalid_reason`,
    ]);
  });

  it("reads a reason once, so a reason that changes after its check is never logged", async () => {
    captureLogs();
    let reads = 0;
    const answer = {
      decision: "refuse",
      get reason() {
        reads += 1;
        return reads === 1 ? "lookalike" : DOMAIN;
      },
    };
    expect(
      await screenSendingDomain(
        screening(async () => answer),
        REQUEST,
      ),
    ).toBe("refused");
    expect(logged.join("\n")).not.toContain(DOMAIN);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error(`no rules for ${DOMAIN}`))],
    [
      "throws before it returns",
      () => {
        throw new Error(`no rules for ${DOMAIN}`);
      },
    ],
    ["answers no decision", async () => ({ decision: "maybe" })],
    ["answers nothing", async () => undefined],
    [
      "answers with a decision that throws when read",
      async () => ({
        get decision(): string {
          throw new Error(`no rules for ${DOMAIN}`);
        },
      }),
    ],
  ])(
    "fails closed when the screen %s, logged by workspace ID only, without the error",
    async (_, screen) => {
      captureLogs();
      expect(await screenSendingDomain(screening(screen), REQUEST)).toBe("failed");
      expect(logged).toEqual([`sending domain screening failed: workspace ${WORKSPACE}`]);
    },
  );
});
