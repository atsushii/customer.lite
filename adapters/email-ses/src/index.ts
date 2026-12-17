// SPDX-License-Identifier: AGPL-3.0-only
import type { EmailProvider } from "@customer-lite/core";
import { assertSesSendConfig, configurationSetName, type SesSendConfig } from "./config";
export { SES_EVENTS_SECRET_HEADER, sesEventsConfigFromEnv, type SesEventsConfig } from "./events";
import {
  assertSesEventsConfig,
  normalizeSesEvent,
  verifySesEvent,
  type SesEventsConfig,
} from "./events";
import { outcomeOfResponse } from "./outcome";
import { SES_PROVIDER_NAME, SES_REQUEST_TIMEOUT_MS, sesV2Requester } from "./sesv2";

export {
  SesConfigurationError,
  sesProvisioningConfigFromEnv,
  sesRegionsFromEnv,
  sesSendConfigFromEnv,
  type SesProvisioningConfig,
  type SesSendConfig,
} from "./config";
export {
  createSesProviderProvisioning,
  SES_PROVISIONING_TIMEOUT_MS,
  type SesProviderProvisioningOptions,
} from "./provisioning";

// The Amazon SES adapter (ADR 0034): SESv2 SendEmail over `fetch`, signed with
// SigV4 by aws4fetch through WebCrypto, so it runs on Workers and Node. No AWS SDK.
// Its events come from EventBridge (./events).

export { SES_PROVIDER_NAME };
/** How long one SendEmail request may take before it is aborted and reported `unknown`. */
export const SES_SEND_TIMEOUT_MS = SES_REQUEST_TIMEOUT_MS;

export interface SesEmailProviderOptions {
  config: SesSendConfig;
  events: SesEventsConfig;
  /** The platform's `fetch` by default; tests pass a stub. */
  fetch?: typeof fetch;
}

export function createSesEmailProvider(options: SesEmailProviderOptions): EmailProvider {
  const { config } = options;
  const { defaultRegion, allowedRegions } = config.regions;
  // A Region becomes part of the endpoint's host name.
  assertSesSendConfig(config);
  assertSesEventsConfig(options.events);
  const request = sesV2Requester({
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    allowedRegions,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  return {
    name: SES_PROVIDER_NAME,
    capabilities: { idempotencyKeys: false, statusLookup: false },

    async send(email, tags, context) {
      // `request` refuses a Region this installation does not allow as `unavailable`, sending
      // nothing: a configuration problem, not this message's, which the store retries or fails.
      const region = context.providerRegion ?? defaultRegion;
      const body = {
        FromEmailAddress: email.from,
        Destination: { ToAddresses: [email.to] },
        Content: {
          Simple: {
            Subject: { Data: email.subject, Charset: "UTF-8" },
            // With an HTML part, SES sends both as multipart/alternative (ADR 0054).
            Body: {
              Text: { Data: email.text, Charset: "UTF-8" },
              ...(email.html === undefined ? {} : { Html: { Data: email.html, Charset: "UTF-8" } }),
            },
            // The RFC 8058 List-Unsubscribe pair of marketing mail (ADR 0034, ADR 0036).
            ...(email.headers === undefined || Object.keys(email.headers).length === 0
              ? {}
              : {
                  Headers: Object.entries(email.headers).map(([Name, Value]) => ({ Name, Value })),
                }),
          },
        },
        EmailTags: [
          { Name: "project_id", Value: tags.projectId },
          { Name: "message_id", Value: tags.messageId },
          { Name: "attempt_id", Value: tags.attemptId },
        ],
        ConfigurationSetName: configurationSetName(
          config.configurationSets,
          context.stream,
          region,
        ),
        ...(context.providerTenant === null ? {} : { TenantName: context.providerTenant }),
      };
      // One request, never repeated: anything after it is sent may mean SES accepted the message.
      return request(region, { method: "POST", path: "/outbound-emails", body }, outcomeOfResponse);
    },

    verifyWebhook: (request) => verifySesEvent(options.events, request),
    normalizeEvents: normalizeSesEvent,
  };
}
