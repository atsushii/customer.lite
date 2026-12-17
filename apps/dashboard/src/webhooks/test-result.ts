// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookEndpoint, WebhookTestResult } from "../project/project-client";
import { ANSWER_TIMEOUT_SECONDS, MAX_BODY_BYTES } from "./limits";
import { isAccepted, outcomeInWords, STATUS_WORDS, type WebhookErrorClass } from "./outcome";

// What a webhook test's answer means, and what to do about it (ADR 0059, amendment of
// 2026-11-25). The meanings are those webhookEndpoints.test's description gives each HTTP status
// and error class (WHAT_A_RESULT_MEANS in core/src/actions/webhook-endpoints.ts, which the
// dashboard cannot import), so the page and the user's AI read an answer one way.

// Every class the API answers needs words: a new one fails to compile.
const WHAT_TO_DO: Readonly<Record<WebhookErrorClass, string>> = {
  timeout: `The receiver did not answer within ${ANSWER_TIMEOUT_SECONDS} seconds. Have it answer with a 2xx first, and process the events afterwards.`,
  network:
    "The request failed on the network: DNS did not resolve the receiver's host, its TLS certificate was not valid, or the connection failed, which can happen after the receiver got the request. Check that its host is public, its server or tunnel is up, and it serves a valid certificate.",
  url_refused:
    "The URL rules refuse this URL now, so nothing was sent. Edit the endpoint and change its URL.",
  secret_unavailable:
    "This installation cannot decrypt the endpoint's signing secret, so nothing was sent. Its operator must restore the encryption key.",
};

// Whether an error class means nothing was sent, so the receiver got nothing; a request that
// failed on its way may have reached it. Every class the API answers needs an entry.
const SENDS_NOTHING: Readonly<Record<WebhookErrorClass, boolean>> = {
  timeout: false,
  network: false,
  url_refused: true,
  secret_unavailable: true,
};

function whatStatusMeans(status: number, endpoint: WebhookEndpoint): string {
  if (isAccepted(status)) return "The receiver accepted it.";
  if (status >= 300 && status < 400) {
    return "The URL redirects, and redirects are not followed. Edit the endpoint and set the URL it redirects to.";
  }
  if (status === 401 || status === 403) {
    return `The receiver refused the request. Check that it verifies the signature with this endpoint's signing secret, ending in ${endpoint.signing.last4}, and asks for no other credential. A new secret does not help until the receiver uses it: rotate it only if it was lost or leaked.`;
  }
  if (status === 404 || status === 405) {
    return "The path is wrong, or does not take POST. Check the endpoint's URL.";
  }
  if (status === 413) {
    return `The body was too large for the receiver. It must accept bodies of up to ${MAX_BODY_BYTES.toLocaleString("en-US")} bytes.`;
  }
  if (status === 429 || status >= 500) {
    return "The receiver was busy or failed. Look at its logs.";
  }
  return "The receiver refused it. Look at its logs for why.";
}

/** A test's answer in words. */
export interface TestResultWords {
  /** Whether the receiver accepted it, with a 2xx. */
  accepted: boolean;
  /** The receiver's HTTP status, or the error that stopped the request, as `outcomeInWords` says it. */
  outcome: string;
  /** What the outcome means, and what to do about it. */
  whatToDo: string;
  /**
   * Whether the test event reached the receiver: yes when it answered a status, no when nothing
   * was sent, and maybe when the request failed on its way, since it may have failed after the
   * receiver got it.
   */
  reached: "yes" | "maybe" | "no";
  /**
   * For a failing endpoint that accepted it: that the status stays failing until a batch
   * reaches the endpoint, since a test changes nothing on it. Null otherwise.
   */
  afterwards: string | null;
}

export function testResultInWords(
  result: WebhookTestResult,
  endpoint: WebhookEndpoint,
): TestResultWords {
  const accepted = isAccepted(result.status);
  const failing = STATUS_WORDS.failing;
  return {
    accepted,
    outcome: outcomeInWords(result.status, result.errorClass),
    reached:
      result.status !== null
        ? "yes"
        : result.errorClass !== null && SENDS_NOTHING[result.errorClass]
          ? "no"
          : "maybe",
    whatToDo:
      result.status !== null
        ? whatStatusMeans(result.status, endpoint)
        : result.errorClass !== null
          ? (WHAT_TO_DO[result.errorClass] ??
            "The request failed before the receiver answered. Look at the receiver's logs, then send another test.")
          : "The answer named no outcome. Send another test.",
    afterwards:
      accepted && endpoint.status === "failing"
        ? endpoint.enabled
          ? `The receiver works now. The endpoint stays ${failing} until the next batch of events reaches it: a retry of the failed batch, or the batch of the next event.`
          : `The receiver works now. The endpoint stays ${failing} until the next batch of events reaches it, and it is disabled, so it gets no batch until it is enabled.`
        : null,
  };
}
