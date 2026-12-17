// SPDX-License-Identifier: AGPL-3.0-only
import { AwsClient } from "aws4fetch";

// One SESv2 request, as both the send path (ADR 0034) and provisioning (ADR 0039)
// make it: signed with SigV4 by aws4fetch for an allowed Region only, sent once
// with no redirect followed, and aborted after a timeout. Whatever happens after
// the request may have left is `unknown`, never a reason to send it again
// (ADR 0012). Also the REST-JSON error reading both classify from.

export const SES_PROVIDER_NAME = "ses";
/** How long one SESv2 request, its response body included, may take before it is aborted. */
export const SES_REQUEST_TIMEOUT_MS = 10_000;

export interface SesV2Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface SesV2Request {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** The path under `/v2/email`, already encoded. */
  path: string;
  /** Sent as JSON. */
  body?: unknown;
}

/** What ends a request without a response to classify. Both ports' outcomes have these shapes. */
export type SesV2Failure =
  | { status: "unavailable"; providerReason: "provider_configuration" }
  | { status: "unknown"; providerReason: "timeout" | "network" };

/**
 * Makes requests for the Regions in `allowedRegions`, with one signer per Region
 * made on its first request (ADR 0037). `read` runs under the same timeout, so a
 * body that stops arriving is `unknown:timeout` too.
 */
export function sesV2Requester(options: {
  credentials: SesV2Credentials;
  allowedRegions: readonly string[];
  fetch?: typeof fetch;
}) {
  const fetchOnce = options.fetch ?? ((input, init) => fetch(input, init));
  const signers = new Map<string, AwsClient>();
  const signerFor = (region: string) => {
    let signer = signers.get(region);
    if (signer === undefined) {
      // Only `sign` is used, never aws4fetch's own `fetch`; `retries: 0` keeps that true if it ever is.
      signer = new AwsClient({
        accessKeyId: options.credentials.accessKeyId,
        secretAccessKey: options.credentials.secretAccessKey,
        service: "ses",
        region,
        retries: 0,
      });
      signers.set(region, signer);
    }
    return signer;
  };

  return async function request<T>(
    region: string,
    sesRequest: SesV2Request,
    read: (response: Response) => Promise<T>,
  ): Promise<T | SesV2Failure> {
    // A Region this installation does not allow is a configuration problem: no request.
    if (!options.allowedRegions.includes(region)) {
      return { status: "unavailable", providerReason: "provider_configuration" };
    }
    let signed: Request;
    try {
      signed = await signerFor(region).sign(
        `https://email.${region}.amazonaws.com/v2/email${sesRequest.path}`,
        {
          method: sesRequest.method,
          ...(sesRequest.body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(sesRequest.body),
              }),
        },
      );
    } catch {
      // Nothing was sent: the credential or the platform's crypto cannot sign.
      return { status: "unavailable", providerReason: "provider_configuration" };
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new DOMException("SES request timed out", "TimeoutError")),
      SES_REQUEST_TIMEOUT_MS,
    );
    try {
      // A redirect is not followed, so no request is sent twice; the caller reads a 3xx as `unknown`.
      const response = await fetchOnce(signed, { signal: controller.signal, redirect: "manual" });
      return await read(response);
    } catch (error) {
      return failureOf(error);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The outcome of an error thrown by `fetch` or while reading the body. */
export function failureOf(error: unknown): Extract<SesV2Failure, { status: "unknown" }> {
  const name = error instanceof Error ? error.name : "";
  // On Workers a connection error before the request was sent cannot be told apart from one after it.
  return {
    status: "unknown",
    providerReason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network",
  };
}

/**
 * AWS's request-signing and credential errors (SESv2 Common Error Types, and the
 * names other AWS services use for the same conditions); 401 and 403 too. An
 * environment condition, never a permanent answer about the request.
 */
export const AUTH_FAILURES = new Set([
  "AccessDeniedException",
  "ExpiredTokenException",
  "IncompleteSignature",
  "IncompleteSignatureException",
  "InvalidAccessKeyId",
  "InvalidClientTokenId",
  "InvalidSignatureException",
  "MissingAuthenticationToken",
  "MissingAuthenticationTokenException",
  "NotAuthorized",
  "OptInRequired",
  "RequestExpired",
  "SignatureDoesNotMatch",
  "UnrecognizedClientException",
]);

/** An AWS error response as far as classification needs it; the message never leaves the adapter. */
export interface AwsError {
  code: string | null;
  message: string | null;
  /** The body could not be read (a lost connection or the timeout); `code` is then only the header's. */
  bodyLost: boolean;
}

/**
 * The AWS error code of a REST-JSON error response, from the `x-amzn-ErrorType`
 * header, else the body's `__type` or `code`, without namespace or URI; and the
 * body's `message` (the SESv2 model's name), else `Message` (the name AWS's
 * front end may use; the AWS SDK accepts both). An unreadable body leaves only
 * the status, which is still a definite answer.
 */
export async function readError(response: Response): Promise<AwsError> {
  let body: Record<string, unknown> | null = null;
  let bodyLost = false;
  try {
    body = parseJson(await response.text());
  } catch {
    bodyLost = true;
  }
  const header = response.headers.get("x-amzn-errortype");
  const rawCode = header ?? body?.__type ?? body?.code;
  const rawMessage = body?.message ?? body?.Message;
  return {
    code: typeof rawCode === "string" ? sanitize(rawCode) : null,
    message: typeof rawMessage === "string" ? rawMessage : null,
    bodyLost,
  };
}

function sanitize(code: string): string {
  return code.split(":")[0]!.split("#").at(-1)!.trim();
}

export function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
