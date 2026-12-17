// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ProviderCheckStatus,
  ProviderDkim,
  ProviderMailFrom,
  ProviderProvisioning,
  ProvisioningAnswer,
  ProvisioningFailure,
  ProvisioningOutcome,
  ProvisioningResource,
  ProvisioningTags,
} from "@customer-lite/core";
import { z } from "zod";
import {
  assertSesProvisioningConfig,
  configurationSetName,
  type SesProvisioningConfig,
} from "./config";
import {
  AUTH_FAILURES,
  parseJson,
  readError,
  SES_PROVIDER_NAME,
  SES_REQUEST_TIMEOUT_MS,
  sesV2Requester,
  type AwsError,
  type SesV2Request,
} from "./sesv2";

// Tenant and identity management for ADR 0039: one SESv2 request per call, signed
// with the provisioning credential, never repeated (./sesv2). Associations name
// their resource by ARN, built here from the Region and SES_ACCOUNT_ID; no ARN,
// account ID, or provider message text ever leaves this module, only codes.

/** How long one provisioning request may take before it is aborted and reported `unknown`. */
export const SES_PROVISIONING_TIMEOUT_MS = SES_REQUEST_TIMEOUT_MS;

export interface SesProviderProvisioningOptions {
  config: SesProvisioningConfig;
  /** The platform's `fetch` by default; tests pass a stub. */
  fetch?: typeof fetch;
}

/** One request's answer: a 2xx with its JSON body (null when empty), or what ends the call. */
type Answer =
  | { status: "response"; body: Record<string, unknown> | null }
  | { status: "already_exists" }
  | { status: "not_found" }
  | { status: "access_denied"; providerReason: string }
  | ProvisioningFailure;
type Refusal = Exclude<Answer, { status: "response" }>;

const THROTTLED = new Set(["TooManyRequestsException", "ThrottlingException"]);
const ACCESS_DENIED = new Set(["AccessDeniedException", "AccessDenied"]);

const CHECK_STATUSES = {
  PENDING: "pending",
  SUCCESS: "success",
  FAILED: "failed",
  TEMPORARY_FAILURE: "temporary_failure",
  NOT_STARTED: "not_started",
} as const satisfies Record<string, ProviderCheckStatus>;
const checkStatus = z
  .enum(Object.keys(CHECK_STATUSES) as [keyof typeof CHECK_STATUSES])
  .transform((s) => CHECK_STATUSES[s]);
const tags = z
  .array(z.object({ Key: z.string(), Value: z.string() }))
  .optional()
  .transform((list): ProvisioningTags =>
    Object.fromEntries((list ?? []).map((t) => [t.Key, t.Value])),
  );
const dkim = z
  .object({
    Status: checkStatus,
    Tokens: z.array(z.string()),
    SigningHostedZone: z.string().min(1),
  })
  .transform((d): ProviderDkim => ({
    status: d.Status,
    tokens: d.Tokens,
    signingHostedZone: d.SigningHostedZone,
  }));
/**
 * A custom MAIL FROM domain comes with its status; SES leaves both out when there is none.
 * Only `REJECT_MESSAGE` rejects: any other or a missing behaviour reads as falling back
 * to SES's own MAIL FROM, which the integrity read sets back (ADR 0039).
 */
const mailFrom = z
  .union([
    z.object({
      MailFromDomain: z.string().min(1),
      MailFromDomainStatus: checkStatus,
      BehaviorOnMxFailure: z.string().optional(),
    }),
    z.object({ MailFromDomain: z.literal("").optional() }),
  ])
  .optional()
  .transform((m): ProviderMailFrom | null =>
    m !== undefined && "MailFromDomainStatus" in m
      ? {
          domain: m.MailFromDomain,
          status: m.MailFromDomainStatus,
          rejectOnMxFailure: m.BehaviorOnMxFailure === "REJECT_MESSAGE",
        }
      : null,
  );
const createdIdentity = z.object({ VerifiedForSendingStatus: z.boolean(), DkimAttributes: dkim });
const identity = createdIdentity.extend({
  VerificationStatus: checkStatus,
  MailFromAttributes: mailFrom,
  Tags: tags,
});
const createdTenant = z.object({ TenantArn: z.string().optional() });
const tenant = z.object({ Tenant: createdTenant.extend({ Tags: tags }) });
const resourceTenants = z.object({
  ResourceTenants: z.array(z.object({ TenantName: z.string() })).optional(),
  NextToken: z.string().optional(),
});

const unparseable: ProvisioningFailure = {
  status: "unknown",
  providerReason: "unparseable_response",
};
/**
 * A wrong SES_ACCOUNT_ID would name another account's resources in every association.
 * On `createTenant` the tenant does exist by then: the outcome stops the job on the
 * setting, and the repeat after it is fixed answers `already_exists`.
 */
const otherAccount: ProvisioningFailure = {
  status: "unavailable",
  providerReason: "provider_configuration",
};

/** The ARN partition of a Region (China and ISO Regions are refused in config). */
function partitionOf(region: string): string {
  return region.startsWith("us-gov-") ? "aws-us-gov" : "aws";
}

export function createSesProviderProvisioning(
  options: SesProviderProvisioningOptions,
): ProviderProvisioning {
  const { config } = options;
  assertSesProvisioningConfig(config);
  const sesRequest = sesV2Requester({
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    allowedRegions: config.regions.allowedRegions,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const request = (region: string, req: SesV2Request): Promise<Answer> =>
    sesRequest(region, req, classify);

  const arnPrefix = (region: string) =>
    `arn:${partitionOf(region)}:ses:${region}:${config.accountId}:`;
  const arnOf = (region: string, resource: ProvisioningResource): string =>
    resource.kind === "domain"
      ? `${arnPrefix(region)}identity/${resource.domain}`
      : `${arnPrefix(region)}configuration-set/${configurationSetName(config.configurationSets, resource.stream, region)}`;
  /**
   * A tenant ARN SES returned belongs to the configured account. An absent one, which SES documents
   * in both answers, reads as another account's, since the runner takes a tenant `ok` as the
   * account confirmed (ADR 0039, amendment "Tenant calls first, and a refused identity read").
   */
  const inAccount = (region: string, tenantArn: string | undefined) =>
    tenantArn !== undefined && tenantArn.startsWith(`${arnPrefix(region)}tenant/`);

  /** A call whose 2xx carries nothing the port needs. */
  async function done<A extends ProvisioningAnswer>(
    answer: Promise<Answer>,
    allowed: readonly A[],
  ): Promise<ProvisioningOutcome<null, A>> {
    const settled = await answer;
    return settled.status === "response"
      ? { status: "ok", value: null }
      : outcomeForOperation(settled, allowed);
  }

  return {
    name: SES_PROVIDER_NAME,

    async createTenant(region, tenantName, tenantTags) {
      const answer = await request(region, {
        method: "POST",
        path: "/tenants",
        body: {
          TenantName: tenantName,
          Tags: toSesTags(tenantTags),
          // The tenant keeps its own suppression list (ADR 0034).
          SuppressionAttributes: {
            SuppressionScope: "TENANT",
            SuppressedReasons: ["BOUNCE", "COMPLAINT"],
          },
        },
      });
      if (answer.status !== "response") return outcomeForOperation(answer, ["already_exists"]);
      const parsed = createdTenant.safeParse(answer.body ?? {});
      if (!parsed.success) return unparseable;
      return inAccount(region, parsed.data.TenantArn)
        ? { status: "ok", value: null }
        : otherAccount;
    },

    async getTenant(region, tenantName) {
      const answer = await request(region, {
        method: "POST",
        path: "/tenants/get",
        body: { TenantName: tenantName },
      });
      if (answer.status !== "response") return outcomeForOperation(answer, ["not_found"]);
      const parsed = tenant.safeParse(answer.body);
      if (!parsed.success) return unparseable;
      if (!inAccount(region, parsed.data.Tenant.TenantArn)) return otherAccount;
      return { status: "ok", value: { tags: parsed.data.Tenant.Tags } };
    },

    associate: (region, tenantName, resource) =>
      done(
        request(region, {
          method: "POST",
          path: "/tenants/resources",
          body: { TenantName: tenantName, ResourceArn: arnOf(region, resource) },
        }),
        ["already_exists", "not_found"],
      ),

    disassociate: (region, tenantName, resource) =>
      done(
        request(region, {
          method: "POST",
          path: "/tenants/resources/delete",
          body: { TenantName: tenantName, ResourceArn: arnOf(region, resource) },
        }),
        ["not_found"],
      ),

    async listTenantsOf(region, domain) {
      // One page only (one call); `more` tells the caller that a tenant may not be listed.
      const answer = await request(region, {
        method: "POST",
        path: "/resources/tenants/list",
        body: { ResourceArn: arnOf(region, { kind: "domain", domain }) },
      });
      if (answer.status !== "response") return outcomeForOperation(answer, ["not_found"]);
      const parsed = resourceTenants.safeParse(answer.body);
      if (!parsed.success) return unparseable;
      return {
        status: "ok",
        value: {
          tenants: (parsed.data.ResourceTenants ?? []).map((t) => t.TenantName),
          more: (parsed.data.NextToken ?? "") !== "",
        },
      };
    },

    async createDomain(region, domain, domainTags) {
      const answer = await request(region, {
        method: "POST",
        path: "/identities",
        body: {
          EmailIdentity: domain,
          // Easy DKIM with a 2048-bit key and no configuration set; `setMailFrom` sets the MAIL FROM (ADR 0039).
          DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" },
          Tags: toSesTags(domainTags),
        },
      });
      if (answer.status !== "response") return outcomeForOperation(answer, ["already_exists"]);
      const parsed = createdIdentity.safeParse(answer.body);
      if (!parsed.success) return unparseable;
      return {
        status: "ok",
        value: {
          verifiedForSending: parsed.data.VerifiedForSendingStatus,
          dkim: parsed.data.DkimAttributes,
        },
      };
    },

    async getDomain(region, domain) {
      const answer = await request(region, {
        method: "GET",
        path: `/identities/${encodeURIComponent(domain)}`,
      });
      if (answer.status !== "response") {
        return outcomeForOperation(answer, ["not_found", "access_denied"]);
      }
      const parsed = identity.safeParse(answer.body);
      if (!parsed.success) return unparseable;
      return {
        status: "ok",
        value: {
          verification: parsed.data.VerificationStatus,
          verifiedForSending: parsed.data.VerifiedForSendingStatus,
          dkim: parsed.data.DkimAttributes,
          mailFrom: parsed.data.MailFromAttributes,
          tags: parsed.data.Tags,
        },
      };
    },

    // PutEmailIdentityMailFromAttributes: SES refuses a message rather than fall back to
    // its own MAIL FROM when the MX fails (ADR 0039). A repeat writes the same state.
    setMailFrom: (region, domain, mailFromDomain) =>
      done(
        request(region, {
          method: "PUT",
          path: `/identities/${encodeURIComponent(domain)}/mail-from`,
          body: { MailFromDomain: mailFromDomain, BehaviorOnMxFailure: "REJECT_MESSAGE" },
        }),
        ["not_found"],
      ),

    deleteDomain: (region, domain) =>
      done(
        request(region, { method: "DELETE", path: `/identities/${encodeURIComponent(domain)}` }),
        ["not_found"],
      ),
  };
}

function toSesTags(tagsToSend: ProvisioningTags): { Key: string; Value: string }[] {
  return Object.entries(tagsToSend).map(([Key, Value]) => ({ Key, Value }));
}

/** Classifies one SESv2 response (ADR 0039's outcome rules), reading its body under the timeout. */
async function classify(response: Response): Promise<Answer> {
  if (response.status >= 400) {
    return refusalOf(response.status, await readError(response));
  }
  // A 1xx or 3xx (a redirect is never followed) answers nothing.
  if (response.status < 200 || response.status >= 300) return unparseable;
  const text = await response.text();
  if (text.trim() === "") return { status: "response", body: null };
  const body = parseJson(text);
  return body === null ? unparseable : { status: "response", body };
}

/**
 * An error response's meaning, by its code first: SES's codes are stable, its
 * statuses less so. Only `NotFoundException` is `not_found`, which callers read as
 * done or revoked; any other 404 is a request SES did not understand.
 */
function refusalOf(status: number, { code, bodyLost }: AwsError): Refusal {
  if (code === "ConcurrentModificationException") {
    return { status: "unknown", providerReason: "concurrent_modification" };
  }
  if (status === 429 || (code !== null && THROTTLED.has(code))) {
    return { status: "throttled", providerReason: "throttled" };
  }
  if (code === "LimitExceededException") {
    return { status: "unavailable", providerReason: "quota_exceeded" };
  }
  if (code !== null && ACCESS_DENIED.has(code)) {
    return { status: "access_denied", providerReason: "provider_access_denied" };
  }
  if (code !== null && AUTH_FAILURES.has(code)) {
    return { status: "unavailable", providerReason: "provider_auth" };
  }
  if (code === "AlreadyExistsException") return { status: "already_exists" };
  if (code === "NotFoundException") return { status: "not_found" };
  if (status >= 500) return { status: "unknown", providerReason: "provider_5xx" };
  // No code and a body that never arrived: the answer is not known.
  if (code === null && bodyLost) return unparseable;
  if (status === 401 || status === 403) {
    return { status: "unavailable", providerReason: "provider_auth" };
  }
  if (status === 404) return { status: "unknown", providerReason: "unexpected_response" };
  return { status: "rejected", providerReason: "bad_request" };
}

/** The answers and failures an operation with answers `A` may return. */
type AnswerOf<A extends ProvisioningAnswer> = Exclude<
  ProvisioningOutcome<never, A>,
  { status: "ok" }
>;

/**
 * What a refusal means for an operation that has the answers `allowed`. An answer
 * it does not have is read for this call: `already_exists` is a refusal, a NotFound
 * the call should never meet is a setting, and a permission refusal is the
 * credential's (`access_denied` is `getDomain`'s only).
 */
function outcomeForOperation<A extends ProvisioningAnswer>(
  refusal: Refusal,
  allowed: readonly A[],
): AnswerOf<A> {
  switch (refusal.status) {
    case "already_exists":
    case "not_found":
    case "access_denied":
      break;
    default:
      return refusal;
  }
  if ((allowed as readonly ProvisioningAnswer[]).includes(refusal.status)) {
    // `refusal.status` is one of `A`, carrying what `ProvisioningAnswers` gives it.
    return refusal as AnswerOf<A>;
  }
  switch (refusal.status) {
    case "already_exists":
      return { status: "rejected", providerReason: "already_exists" };
    case "not_found":
      return { status: "unavailable", providerReason: "provider_configuration" };
    case "access_denied":
      return { status: "unavailable", providerReason: "provider_auth" };
  }
}
