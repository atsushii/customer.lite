// SPDX-License-Identifier: AGPL-3.0-only
// A stubbed `fetch` and SESv2 responses for tests. CI never calls AWS (ADR 0034).
// The error shapes follow the SESv2 REST-JSON protocol: the error code in the
// `x-amzn-ErrorType` header and a JSON body with a `message`. They are written
// by hand from the API reference; recorded and anonymized responses from the
// manual mailbox-simulator smoke test replace them.

export interface FetchStub {
  fetch: typeof fetch;
  /** Every request the adapter made. */
  requests: Request[];
  /** The body of each request, as JSON. */
  bodies: Record<string, unknown>[];
}

export function stubFetch(respond: (request: Request) => Response | Promise<Response>): FetchStub {
  const requests: Request[] = [];
  const bodies: Record<string, unknown>[] = [];
  const stubbed = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    bodies.push((await request.clone().json()) as Record<string, unknown>);
    return respond(request);
  };
  return { fetch: stubbed as typeof fetch, requests, bodies };
}

const json = { "content-type": "application/json" };

export function sesAccepted(messageId: string): Response {
  return new Response(JSON.stringify({ MessageId: messageId }), { status: 200, headers: json });
}

export function sesError(status: number, code: string, message = "Anonymized message."): Response {
  return new Response(JSON.stringify({ message }), {
    status,
    headers: {
      ...json,
      "x-amzn-ErrorType": `${code}:http://internal.amazon.com/coral/com.amazonaws.sesv2/`,
    },
  });
}

/** SES accepted the message (200), then the connection reset while the body was read. */
export function sesAcceptedThenReset(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"MessageId":"0100'));
      controller.error(new TypeError("Network connection lost."));
    },
  });
  return new Response(body, { status: 200, headers: json });
}
