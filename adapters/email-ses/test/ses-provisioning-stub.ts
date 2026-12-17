// SPDX-License-Identifier: AGPL-3.0-only
import type { ProvisioningOperation } from "@customer-lite/core";
import type { ContractProvisioningFault } from "@customer-lite/testing-contracts";
import createEmailIdentity from "./fixtures/provisioning/create-email-identity.json" with { type: "json" };
import createTenant from "./fixtures/provisioning/create-tenant.json" with { type: "json" };
import getEmailIdentity from "./fixtures/provisioning/get-email-identity.json" with { type: "json" };
import getTenant from "./fixtures/provisioning/get-tenant.json" with { type: "json" };
import { sesError } from "./ses-fetch-stub";

// An in-memory SESv2 for the provisioning adapter's tests: tenants, identities,
// and associations per Region, answering each request in the shapes of the API
// reference (./fixtures/provisioning) or with an error in the REST-JSON protocol.
// It reads only what a request carries (host, method, path, body), so the adapter
// is tested through its real requests. CI never calls AWS.

export interface SeenProvisioningRequest {
  operation: ProvisioningOperation;
  region: string;
  method: string;
  path: string;
  body: Record<string, unknown> | null;
  authorization: string;
}

interface StubIdentity {
  tags: { Key: string; Value: string }[];
  status: "PENDING" | "SUCCESS";
  readable: boolean;
  mailFrom?: { domain: string; status: "PENDING" | "SUCCESS"; behavior: string };
}

interface StubRegion {
  tenants: Map<string, { tags: StubIdentity["tags"]; resources: Set<string> }>;
  identities: Map<string, StubIdentity>;
}

export interface SesProvisioningStub {
  fetch: typeof fetch;
  requests: SeenProvisioningRequest[];
  /** The next request of `operation` meets `fault`. */
  inject(operation: ProvisioningOperation, fault: ContractProvisioningFault): void;
  verify(region: string, domain: string): void;
  addUnreadable(region: string, domain: string): void;
}

export interface SesProvisioningStubOptions {
  accountId: string;
  /** The access key every request must be signed with. */
  accessKeyId: string;
  /** Configuration set names that exist, per Region. */
  configurationSets: (region: string) => readonly string[];
  /** How many tenants ListResourceTenants answers per page. */
  pageSize: number;
}

const json = { "content-type": "application/json" };
const ok = (body?: unknown) =>
  body === undefined
    ? new Response(null, { status: 200 })
    : new Response(JSON.stringify(body), { status: 200, headers: json });
const notFound = () => sesError(404, "NotFoundException");

export function stubSesProvisioning(options: SesProvisioningStubOptions): SesProvisioningStub {
  const regions = new Map<string, StubRegion>();
  const requests: SeenProvisioningRequest[] = [];
  const faults = new Map<ProvisioningOperation, ContractProvisioningFault[]>();
  const stateOf = (region: string) => {
    let state = regions.get(region);
    if (state === undefined) {
      state = { tenants: new Map(), identities: new Map() };
      regions.set(region, state);
    }
    return state;
  };

  const arnPrefix = (region: string) =>
    `arn:${region.startsWith("us-gov-") ? "aws-us-gov" : "aws"}:ses:${region}:${options.accountId}:`;

  /** The resource an ARN names in `region`, or null when the ARN is not this account's in this Region. */
  const resourceOf = (
    region: string,
    arn: unknown,
  ): { identity: string } | { set: string } | null => {
    if (typeof arn !== "string") return null;
    const prefix = arnPrefix(region);
    if (!arn.startsWith(prefix)) return null;
    const rest = arn.slice(prefix.length);
    if (rest.startsWith("identity/")) return { identity: rest.slice("identity/".length) };
    if (rest.startsWith("configuration-set/"))
      return { set: rest.slice("configuration-set/".length) };
    return null;
  };

  const route = (method: string, path: string): ProvisioningOperation | null => {
    if (method === "POST" && path === "/v2/email/tenants") return "createTenant";
    if (method === "POST" && path === "/v2/email/tenants/get") return "getTenant";
    if (method === "POST" && path === "/v2/email/tenants/resources") return "associate";
    if (method === "POST" && path === "/v2/email/tenants/resources/delete") return "disassociate";
    if (method === "POST" && path === "/v2/email/resources/tenants/list") return "listTenantsOf";
    if (method === "POST" && path === "/v2/email/identities") return "createDomain";
    if (method === "PUT" && /^\/v2\/email\/identities\/[^/]+\/mail-from$/.test(path)) {
      return "setMailFrom";
    }
    if (method === "GET" && path.startsWith("/v2/email/identities/")) return "getDomain";
    if (method === "DELETE" && path.startsWith("/v2/email/identities/")) return "deleteDomain";
    return null;
  };

  // SES names a tenant's ARN in the Region and account it lives in.
  const tenantArn = (region: string, tenant: string) =>
    `${arnPrefix(region)}tenant/${tenant}/tn-0000000000000000000000000`;

  function apply(
    operation: ProvisioningOperation,
    region: string,
    path: string,
    body: Record<string, unknown>,
  ): Response {
    const state = stateOf(region);
    const tenantName = body.TenantName as string;
    const tenantOf = () => state.tenants.get(tenantName);
    const resource = () => resourceOf(region, body.ResourceArn);
    const unreachable = (domain: string) => state.identities.get(domain)?.readable === false;
    switch (operation) {
      case "createTenant": {
        if (state.tenants.has(tenantName)) return sesError(400, "AlreadyExistsException");
        state.tenants.set(tenantName, {
          tags: (body.Tags ?? []) as StubIdentity["tags"],
          resources: new Set(),
        });
        return ok({
          ...createTenant,
          TenantName: tenantName,
          TenantArn: tenantArn(region, tenantName),
          Tags: body.Tags ?? [],
        });
      }
      case "getTenant": {
        const found = tenantOf();
        if (found === undefined) return notFound();
        return ok({
          Tenant: {
            ...getTenant.Tenant,
            TenantName: tenantName,
            TenantArn: tenantArn(region, tenantName),
            Tags: found.tags,
          },
        });
      }
      case "associate":
      case "disassociate": {
        const named = resource();
        if (named !== null && "identity" in named && unreachable(named.identity)) {
          return sesError(403, "AccessDeniedException");
        }
        const found = tenantOf();
        const exists =
          named !== null &&
          ("identity" in named
            ? state.identities.has(named.identity)
            : options.configurationSets(region).includes(named.set));
        if (found === undefined || !exists) return notFound();
        const key = body.ResourceArn as string;
        if (operation === "associate") {
          if (found.resources.has(key)) return sesError(400, "AlreadyExistsException");
          found.resources.add(key);
        } else if (!found.resources.delete(key)) {
          return notFound();
        }
        return ok();
      }
      case "listTenantsOf": {
        const named = resource();
        if (named === null || !("identity" in named)) return notFound();
        if (unreachable(named.identity)) return sesError(403, "AccessDeniedException");
        if (!state.identities.has(named.identity)) return notFound();
        const names = [...state.tenants]
          .filter(([, t]) => t.resources.has(body.ResourceArn as string))
          .map(([name]) => name);
        return ok({
          ResourceTenants: names.slice(0, options.pageSize).map((TenantName) => ({
            TenantName,
            TenantId: "tn-0000000000000000000000000",
            ResourceArn: body.ResourceArn,
            AssociatedTimestamp: 1795000100,
          })),
          ...(names.length > options.pageSize ? { NextToken: "AAAAAAAAAAAAAAAAAAAAAA==" } : {}),
        });
      }
      case "createDomain": {
        const domain = body.EmailIdentity as string;
        if (state.identities.has(domain)) return sesError(400, "AlreadyExistsException");
        state.identities.set(domain, {
          tags: (body.Tags ?? []) as StubIdentity["tags"],
          status: "PENDING",
          readable: true,
        });
        return ok(createEmailIdentity);
      }
      case "getDomain": {
        const domain = decodeURIComponent(path.slice("/v2/email/identities/".length));
        const found = state.identities.get(domain);
        if (found === undefined) return notFound();
        if (!found.readable) return sesError(403, "AccessDeniedException");
        return ok({
          ...getEmailIdentity,
          VerificationStatus: found.status,
          VerifiedForSendingStatus: found.status === "SUCCESS",
          DkimAttributes: { ...getEmailIdentity.DkimAttributes, Status: found.status },
          ...(found.mailFrom === undefined
            ? {}
            : {
                MailFromAttributes: {
                  MailFromDomain: found.mailFrom.domain,
                  MailFromDomainStatus: found.mailFrom.status,
                  BehaviorOnMxFailure: found.mailFrom.behavior,
                },
              }),
          Tags: found.tags,
        });
      }
      case "setMailFrom": {
        const domain = decodeURIComponent(
          path.slice("/v2/email/identities/".length, -"/mail-from".length),
        );
        if (unreachable(domain)) return sesError(403, "AccessDeniedException");
        const found = state.identities.get(domain);
        if (found === undefined) return notFound();
        const name = body.MailFromDomain as string;
        // A new name is checked anew; the same name keeps its status. The stub has no
        // failed MAIL FROM, so the port's restart of a failed check does not arise here.
        const status = found.mailFrom?.domain === name ? found.mailFrom.status : "PENDING";
        found.mailFrom = { domain: name, status, behavior: body.BehaviorOnMxFailure as string };
        return ok();
      }
      case "deleteDomain": {
        const domain = decodeURIComponent(path.slice("/v2/email/identities/".length));
        if (unreachable(domain)) return sesError(403, "AccessDeniedException");
        if (!state.identities.has(domain)) return notFound();
        const arn = `${arnPrefix(region)}identity/${domain}`;
        // An identity a tenant still uses cannot be deleted (SES developer guide, tenants).
        if ([...state.tenants.values()].some((t) => t.resources.has(arn))) {
          return sesError(400, "BadRequestException");
        }
        state.identities.delete(domain);
        return ok();
      }
    }
  }

  const stubbed = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const region = /^email\.([a-z0-9-]+)\.amazonaws\.com$/.exec(url.hostname)?.[1];
    const operation = route(request.method, url.pathname);
    // A request SESv2 has no route for is the adapter's bug: fail the test, never answer it.
    if (region === undefined || operation === null) {
      throw new Error(`stub SESv2 has no route for ${request.method} ${url.pathname}`);
    }
    // SigV4 names the key and the Region it signed for; SES refuses any other.
    const authorization = request.headers.get("authorization") ?? "";
    if (
      !authorization.includes(`Credential=${options.accessKeyId}/`) ||
      !authorization.includes(`/${region}/ses/aws4_request`)
    ) {
      return sesError(403, "InvalidSignatureException");
    }
    const text = await request.text();
    const body = text === "" ? null : (JSON.parse(text) as Record<string, unknown>);
    requests.push({
      operation,
      region,
      method: request.method,
      path: url.pathname,
      body,
      authorization,
    });
    const fault = faults.get(operation)?.shift();
    switch (fault) {
      case "throttled":
        return sesError(429, "TooManyRequestsException");
      case "unavailable":
        return sesError(403, "UnrecognizedClientException");
      case "rejected":
        return sesError(400, "BadRequestException");
      case "unknown":
        throw new TypeError("Network connection lost.");
      case "unknown_after_effect":
        apply(operation, region, url.pathname, body ?? {});
        throw new TypeError("Network connection lost.");
      case undefined:
        return apply(operation, region, url.pathname, body ?? {});
    }
  };

  return {
    fetch: stubbed as typeof fetch,
    requests,
    inject(operation, fault) {
      faults.set(operation, [...(faults.get(operation) ?? []), fault]);
    },
    verify(region, domain) {
      const found = stateOf(region).identities.get(domain);
      if (found === undefined) throw new Error("no such stub identity");
      found.status = "SUCCESS";
      if (found.mailFrom !== undefined) found.mailFrom.status = "SUCCESS";
    },
    addUnreadable(region, domain) {
      stateOf(region).identities.set(domain, { tags: [], status: "SUCCESS", readable: false });
    },
  };
}
