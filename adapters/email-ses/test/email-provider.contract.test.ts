// SPDX-License-Identifier: AGPL-3.0-only
import { describeEmailProvider, type ContractSendScenario } from "@customer-lite/testing-contracts";
import { createSesEmailProvider } from "../src/index";
import { sesAccepted, sesAcceptedThenReset, sesError, stubFetch } from "./ses-fetch-stub";

const responses = {
  accepted: () => sesAccepted("0100018f-contract"),
  rejected_retryable: () => sesError(429, "TooManyRequestsException"),
  rejected_permanent: () => sesError(400, "MessageRejected"),
  unavailable: () => sesError(400, "SendingPausedException"),
  lost_response: sesAcceptedThenReset,
} satisfies Record<ContractSendScenario, () => Response>;

const credentials = { accessKeyId: "AKIACONTRACTEXAMPLE", secretAccessKey: "contract/secret+key" };

describeEmailProvider("Amazon SES (stubbed fetch)", () => {
  let next: () => Response = responses.accepted;
  const stub = stubFetch(() => next());
  return {
    provider: createSesEmailProvider({
      config: {
        regions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
        ...credentials,
        configurationSets: { transactional: "cl-transactional", marketing: "cl-marketing" },
      },
      events: { secret: "contract-events-secret", accountId: null },
      fetch: stub.fetch,
    }),
    arrange: (scenario) => {
      next = responses[scenario];
      return { to: "ada@example.test", from: "team@example.test", subject: "Hi", text: "Hello" };
    },
    providerCalls: () => stub.requests.length,
    lastTags: () => {
      const body = stub.bodies.at(-1);
      if (body === undefined) return null;
      const tags = new Map(
        (body.EmailTags as { Name: string; Value: string }[]).map((t) => [t.Name, t.Value]),
      );
      return {
        projectId: tags.get("project_id")!,
        messageId: tags.get("message_id")!,
        attemptId: tags.get("attempt_id")!,
      };
    },
    lastHeaders: () => {
      const body = stub.bodies.at(-1);
      if (body === undefined) return null;
      const simple = (body.Content as { Simple: { Headers?: { Name: string; Value: string }[] } })
        .Simple;
      return Object.fromEntries((simple.Headers ?? []).map((h) => [h.Name, h.Value]));
    },
    lastParts: () => {
      const body = stub.bodies.at(-1);
      if (body === undefined) return null;
      const parts = (
        body.Content as { Simple: { Body: { Text: { Data: string }; Html?: { Data: string } } } }
      ).Simple.Body;
      return { text: parts.Text.Data, html: parts.Html?.Data ?? null };
    },
    secrets: Object.values(credentials),
  };
});
