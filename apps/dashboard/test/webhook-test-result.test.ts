// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { WebhookTestResult } from "../src/project/project-client";
import type { WebhookErrorClass } from "../src/webhooks/outcome";
import { testResultInWords } from "../src/webhooks/test-result";
import { endpoint } from "./webhook-fixtures";

// A test's answer in words (ADR 0059): the outcome, and what to do, in the meaning
// webhookEndpoints.test's description gives each status and error class.

const result = (
  status: number | null,
  errorClass: WebhookErrorClass | null = null,
): WebhookTestResult => ({ eventId: "mev_1", status, errorClass });

describe("a webhook test's answer in words", () => {
  it.each([
    [200, "HTTP 200", /accepted it/],
    [204, "HTTP 204", /accepted it/],
    [301, "HTTP 301", /redirects are not followed.*Edit the endpoint/],
    [401, "HTTP 401", /signing secret, ending in wXyZ.*rotate it only if it was lost or leaked/],
    [403, "HTTP 403", /signing secret, ending in wXyZ/],
    [404, "HTTP 404", /path is wrong, or does not take POST/],
    [405, "HTTP 405", /path is wrong, or does not take POST/],
    [413, "HTTP 413: too large", /bodies of up to 96,000 bytes/],
    [429, "HTTP 429", /busy or failed.*logs/],
    [503, "HTTP 503", /busy or failed.*logs/],
    [400, "HTTP 400", /refused it.*logs/],
  ])("says what HTTP %i means", (status, outcome, whatToDo) => {
    const words = testResultInWords(result(status), endpoint());
    expect(words.outcome).toBe(outcome);
    expect(words.accepted).toBe(status >= 200 && status < 300);
    expect(words.whatToDo).toMatch(whatToDo);
  });

  it.each([
    ["timeout", "timed out", /within 10 seconds.*2xx first/, "maybe"],
    ["network", "network error", /DNS.*certificate.*public/, "maybe"],
    ["url_refused", "URL refused", /URL rules refuse.*change its URL/, "no"],
    ["secret_unavailable", "secret unavailable", /cannot decrypt.*operator.*encryption key/, "no"],
  ] as const)("says what the error class %s means", (errorClass, outcome, whatToDo, reached) => {
    const words = testResultInWords(result(null, errorClass), endpoint());
    expect(words.outcome).toBe(outcome);
    expect(words.accepted).toBe(false);
    expect(words.whatToDo).toMatch(whatToDo);
    expect(words.reached).toBe(reached);
  });

  it("says the receiver got the event for any status, and may have got it for an unknown failure", () => {
    expect(testResultInWords(result(503), endpoint()).reached).toBe("yes");
    expect(testResultInWords(result(null), endpoint()).reached).toBe("maybe");
    const unknown = result(null, "dns_blocked" as WebhookErrorClass);
    expect(testResultInWords(unknown, endpoint()).reached).toBe("maybe");
  });

  it("claims no cause when the answer has neither a status nor an error class", () => {
    const words = testResultInWords(result(null), endpoint());
    expect(words.accepted).toBe(false);
    expect(words.outcome).toBe("no answer");
    expect(words.whatToDo).not.toMatch(/DNS|certificate/);
  });

  it("names an error class it does not know by the API's own value", () => {
    // A tab opened before an update can get a class this build has no words for.
    const words = testResultInWords(result(null, "dns_blocked" as WebhookErrorClass), endpoint());
    expect(words.outcome).toBe("dns_blocked");
    expect(words.whatToDo).toMatch(/Look at the receiver's logs/);
  });

  it("says a failing endpoint stays failing after a 2xx until a batch reaches it", () => {
    const failing = endpoint({
      lastFailure: { at: 0, status: 401, errorClass: null, givenUp: false },
      status: "failing",
    });
    expect(testResultInWords(result(204), failing).afterwards).toMatch(
      /works now.*stays Failing until the next batch of events reaches it/,
    );
    expect(testResultInWords(result(204), { ...failing, enabled: false }).afterwards).toMatch(
      /disabled, so it gets no batch/,
    );
    expect(testResultInWords(result(401), failing).afterwards).toBeNull();
    expect(testResultInWords(result(204), endpoint()).afterwards).toBeNull();
  });
});
