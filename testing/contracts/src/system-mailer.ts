// SPDX-License-Identifier: AGPL-3.0-only
import type { SystemMail, SystemMailer, SystemMailResult } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";

// The SystemMailer contract (ADR 0009, ADR 0029), run against every system mail
// adapter: `send` makes exactly one attempt and returns exactly one outcome,
// never retries and never throws, sends from the configured address, and keeps
// the recipient and the mail's content out of its result and its logs (ADR 0032).

/** What the mail service does with the next mail, as each adapter's harness arranges it. */
const SCENARIOS = ["accepted", "rejected", "unknown"] as const;
export type ContractSystemMailScenario = (typeof SCENARIOS)[number];

/** A mail as the service received it. */
export interface ReceivedSystemMail extends SystemMail {
  from: string;
}

export interface SystemMailerHarness {
  mailer: SystemMailer;
  /** The sender address the adapter is configured with. */
  from: string;
  /**
   * Arranges the service so that the next send meets `scenario`; returns the
   * mail to send. A failure the service reports quotes the mail's recipient,
   * subject, and body in its message text, as real services may.
   */
  arrange(scenario: ContractSystemMailScenario, mail: SystemMail): SystemMail;
  /** Attempts that have reached the service so far. */
  attempts(): number;
  /** The latest mail the service received; null if none. */
  lastReceived(): ReceivedSystemMail | null;
}

// Core and the contracts have no platform types (ADR 0018); console is in every runtime we target.
declare const console: { error(...data: unknown[]): void };

const approvalLink = "https://app.example.test/approvals/prj_1/apl_1";
const linkSecret = "cl_apsec_contract";
const mail: SystemMail = {
  to: "approver@example.test",
  subject: "Approve workflow onboarding v2",
  text: `Open ${approvalLink}#${linkSecret} to decide.`,
  html: `<p><a href="${approvalLink}#${linkSecret}">Decide</a></p>`,
};

/** What must never leave the adapter except to the service. */
const sensitive = (m: SystemMail) => [
  m.to,
  m.subject,
  m.text,
  ...(m.html === undefined ? [] : [m.html]),
  approvalLink,
  linkSecret,
];

/** A logged value as a log line would show it; an Error as its name and message, which JSON drops. */
function shown(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  return typeof value === "string" ? value : JSON.stringify(value);
}

// Letters and digits only, so a value cannot hide by being reformatted (`a.b@c` as `a_b_c`).
const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const FRAGMENT = 10;

/** Fragments of a sensitive value found in `exposed`; a slice of a value leaks as much as the whole. */
function leaks(exposed: string, values: readonly string[]): string[] {
  const haystack = letters(exposed);
  return values.flatMap((value) => {
    const needle = letters(value);
    const found: string[] = [];
    for (let i = 0; i + FRAGMENT <= needle.length; i += 1) {
      const fragment = needle.slice(i, i + FRAGMENT);
      if (haystack.includes(fragment)) found.push(fragment);
    }
    return found;
  });
}

/** The result without the service's own message ID, which is the service's to choose. */
function resultShown(result: SystemMailResult): string {
  return result.status === "accepted" ? result.status : JSON.stringify(result);
}

export function describeSystemMailer(name: string, makeHarness: () => SystemMailerHarness) {
  describe(`SystemMailer contract: ${name}`, () => {
    afterEach(() => vi.restoreAllMocks());

    for (const scenario of SCENARIOS) {
      it(`returns one ${scenario} outcome after exactly one attempt, with no part of the recipient or the mail in it or in a log`, async () => {
        const h = makeHarness();
        const logged: unknown[] = [];
        vi.spyOn(console, "error").mockImplementation((...data) => logged.push(...data));
        const result = await h.mailer.send(h.arrange(scenario, mail));
        expect(result.status).toBe(scenario);
        expect(h.attempts()).toBe(1);
        if (result.status === "accepted") expect(result.providerMessageId).not.toBe("");
        // A code, never the service's message text.
        else expect(result.providerReason).toMatch(/^[a-z0-9_]+$/);
        const exposed = [resultShown(result), ...logged.map(shown)].join("\n");
        expect(leaks(exposed, sensitive(mail))).toEqual([]);
      });
    }

    it("hands the service the mail as given, from the configured sender", async () => {
      const h = makeHarness();
      await h.mailer.send(h.arrange("accepted", mail));
      expect(h.lastReceived()).toEqual({ ...mail, from: h.from });
    });

    it("sends a plain-text mail without an HTML part", async () => {
      const h = makeHarness();
      const { html: _html, ...plain } = mail;
      await h.mailer.send(h.arrange("accepted", plain));
      expect(h.lastReceived()).toEqual({ ...plain, from: h.from });
    });
  });
}
