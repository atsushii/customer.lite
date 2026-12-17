// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { scopeForWorkspaceProject, WORKSPACE_HEADER } from "../auth";
import { provisioningAlertOccurrence } from "../extensions/operator-alerts";
import type { ProvisionedDomain } from "../ports";
import { PROVISIONING_JOB_ID_PREFIX, SENDING_DOMAIN_ID_PREFIX } from "../records";
import { restartsOnAdd, sendingDomainAddRefusal } from "../sending-domains/limits";
import { normalizeSendingDomain, sendingDomainOfInput } from "../sending-domains/normalize";
import { DAY, OWNERSHIP_WINDOW_MS } from "../sending-domains/provisioning/schedule";
import { startSendingDomainRemoval } from "../sending-domains/provisioning/removal-start";
import { isPublicSuffix } from "../sending-domains/public-suffix";
import { screenSendingDomain } from "../sending-domains/screening";
import {
  ActionError,
  defineApiAction,
  type ApiActionContext,
  type SendingDomainDeps,
} from "./define";
import {
  sendingDomainDetailViewSchema,
  sendingDomainVerifyViewSchema,
  sendingDomainViewSchema,
  type SendingDomainCheckRequest,
  toSendingDomainDetailView,
  toSendingDomainView,
} from "./views";
import { sendingDomainFailureViewReason } from "../sending-domains/view-reasons";

// The `sendingDomains.*` actions (ADR 0039, "API actions", and its amendments): a workspace's own
// sending domains, which it proves with a TXT record before anything is claimed or created at the
// provider. Requests never call the provider: they write a job, which the Region's runner runs,
// and wake it. Reads are for any member and for project keys; writes for admins, by session or by
// an MCP connection with `admin`.

const SELECTED = `the workspace the ${WORKSPACE_HEADER} header selects (an API key or MCP connection: its own project's workspace)`;
/** As SELECTED, for a write, which a project key may not make. */
const SELECTED_FOR_WRITE = `the workspace the ${WORKSPACE_HEADER} header selects (an MCP connection: its own project's workspace)`;

/** Said wherever a record is shown, since a proxied record never verifies (ADR 0039's amendment of 2026-11-29 on the actions). */
export const DNS_ONLY =
  "On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud); on any other DNS host that can proxy, turn proxying off.";

/** How `host` is read where the DNS host manages a parent of the domain, as for a subdomain added. */
export const HOST_UNDER_PARENT =
  "host is relative to the domain added: if your DNS host manages a parent domain (you added mail.example.com and it manages example.com), add the subdomain to it (bounce.mail, and mail for @), or use the full name.";

/** A call within this long of the domain's last check returns it without asking for another. */
const VERIFY_INTERVAL_MS = 60_000;

const domainId = z
  .string()
  .min(1)
  .max(64)
  .describe("The domain's ID (sdm_…), from sendingDomains.add or sendingDomains.list.");

/** The runner the writes need, or `provisioning_unavailable` where the installation provisions by hand. */
function requireProvisioning(deps: SendingDomainDeps) {
  const provisioning = deps.provisioning();
  if (provisioning === null) {
    throw new ActionError(
      "provisioning_unavailable",
      "this installation sets up sending domains by hand: ask its operator to add, check, or remove the domain",
    );
  }
  return provisioning;
}

type Ctx = ApiActionContext<"workspace", "any">;

/** The workspace's domain of this ID, or `not_found`, also for another workspace's (never told apart). */
async function domainOf(ctx: Ctx, id: string) {
  const found = await ctx.deps.workspaces.sendingDomains.store.sendingDomainOf(
    ctx.scope.workspaceId,
    { id },
  );
  if (found === null) throw new ActionError("not_found", "sending domain not found");
  return found;
}

type Provisioning = NonNullable<ReturnType<SendingDomainDeps["provisioning"]>>;

/** Wakes the Region's runner; a failed wake is logged by the wake and only delays the job, which the cron backstop runs. */
async function wake(provisioning: Provisioning, region: string | null): Promise<void> {
  if (region !== null) await provisioning.wake(region);
}

function beingRemoved(): ActionError {
  return new ActionError(
    "conflict",
    "this domain is being removed from the workspace: add it again once sendingDomains.list no longer shows it",
  );
}

function limitError(
  refusal: "domain_limit_reached" | "rate_limited",
  limits: SendingDomainDeps["limits"],
): ActionError {
  return refusal === "rate_limited"
    ? new ActionError(
        "rate_limited",
        `the workspace has added ${limits.maxAddsPerDay} sending domains today, the most allowed in one day: add more after midnight UTC`,
      )
    : new ActionError(
        "domain_limit_reached",
        `the workspace has reached a sending-domain limit: at most ${limits.maxClaimHolding} domains being set up or verified, and at most ${limits.maxUnverified} of them not verified yet. ` +
          "Remove one with sendingDomains.remove, or wait until one is verified",
      );
}

function refused(message: string): ActionError {
  return new ActionError("sending_domain_refused", message);
}

export const sendingDomainsAdd = defineApiAction({
  kind: "api",
  name: "sendingDomains.add",
  description:
    `Add a domain to send email from, to ${SELECTED_FOR_WRITE}, and get the DNS record that proves the workspace controls it. ` +
    "The domain may be written as example.com, an address (jane@example.com), or a URL (https://example.com/pricing); a subdomain such as mail.example.com is a domain of its own. " +
    "The answer is the domain in pending_ownership with one TXT record in records: publish it at the DNS host. " +
    "Once our check sees it (every 15 minutes, or at once with sendingDomains.verify), the domain is claimed for this workspace and set up, " +
    "and sendingDomains.get then shows the DKIM, MAIL FROM, and DMARC records to publish; it is verified when the provider sees them, often within an hour, and expires if that has not happened 72 hours after it was claimed. " +
    `${DNS_ONLY} ` +
    "Adding a domain the workspace already has returns it unchanged; one that expired or failed starts over with new records. " +
    "Whether another workspace holds the domain is never told here: that shows as failed with domain_in_use once the TXT record is seen. " +
    "Refusals: sending_domain_refused (a public suffix such as co.uk, the bounce domain of one of the workspace's domains, or refused by screening), " +
    "domain_limit_reached (the workspace has its most domains, or its most not yet verified), rate_limited (too many adds today, UTC), " +
    "conflict (the domain is being removed: wait until it is gone), provisioning_unavailable (this installation adds domains by hand).",
  method: "POST",
  path: "/api/sending-domains",
  principal: "any",
  target: "workspace",
  role: "admin",
  scope: "admin",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "sending_domain_refused",
    "domain_limit_reached",
    "rate_limited",
    "provisioning_unavailable",
  ],
  input: z.strictObject({
    domain: z
      .string()
      .max(2048)
      .describe(
        "The domain to send from, such as example.com; an address or a URL is reduced to its domain.",
      ),
  }),
  example: { domain: "example.com" },
  output: sendingDomainDetailViewSchema,
  handler: async (ctx, input) => {
    const { scope, deps } = ctx;
    const domains = deps.workspaces.sendingDomains;
    const provisioning = requireProvisioning(domains);
    const domain = sendingDomainOfInput(input.domain);
    if (domain === null) {
      throw new ActionError("validation_error", "invalid input", [
        {
          path: "domain",
          message:
            "must be a domain name such as example.com (an address or a URL is accepted and reduced to its domain)",
        },
      ]);
    }
    const mailFromDomain = normalizeSendingDomain(`${provisioning.mailFromLabel}.${domain}`);
    if (mailFromDomain === null) {
      throw new ActionError("validation_error", "invalid input", [
        { path: "domain", message: "is too long to have a bounce (MAIL FROM) domain under it" },
      ]);
    }
    if (isPublicSuffix(domain)) {
      throw refused(
        `${domain} is a public suffix, under which anyone can register a domain: add a domain you registered under it, such as yourcompany.${domain}`,
      );
    }
    const existing = await domains.store.sendingDomainOf(scope.workspaceId, { domain });
    if (existing?.domain.status === "removing") throw beingRemoved();
    if (existing !== null && !restartsOnAdd(existing.domain.status)) {
      return toSendingDomainDetailView(existing.domain, existing.region);
    }
    const at = deps.clock.now();
    const day = Math.floor(at / DAY);
    // The limits before the screen, so a workspace past them cannot ask it about names; the write
    // checks them again.
    const counts = await domains.store.sendingDomainCounts(scope.workspaceId, day);
    if (counts === null) throw new ActionError("not_found", "workspace not found");
    const refusal = sendingDomainAddRefusal(counts, domains.limits);
    if (refusal !== null) throw limitError(refusal, domains.limits);
    const defaultRegion = deps.workspaces.providerRegions?.defaultRegion ?? null;
    const screening = await screenSendingDomain(domains.screening, {
      workspaceId: scope.workspaceId,
      domain,
    });
    if (screening !== "allowed") {
      // A refusal counts as one of the day's adds, so the screen's answers cannot be probed at will.
      if (screening === "failed") {
        // Fails closed with an operator alert (ADR 0039), raised by the runner from the outbox.
        const region = await domains.store.recordAlert(
          provisioningAlertOccurrence({
            provider: null,
            condition: "provisioning:screening:failed",
            providerReason: null,
            workspaceId: scope.workspaceId,
            domainId: null,
            at,
          }),
          { defaultRegion, replicateJobId: deps.ids.next(PROVISIONING_JOB_ID_PREFIX) },
        );
        await wake(provisioning, region);
      }
      await domains.store.countRefusedAdd(scope.workspaceId, day);
      throw refused(
        "this domain cannot be added; if it is yours and this looks wrong, contact the installation's operator",
      );
    }
    const added = await domains.store.addSendingDomain(scope.workspaceId, {
      domain,
      mailFromDomain,
      id: deps.ids.next(SENDING_DOMAIN_ID_PREFIX),
      ownershipToken: deps.ids.next("dv"),
      jobId: deps.ids.next(PROVISIONING_JOB_ID_PREFIX),
      replicateJobId: deps.ids.next(PROVISIONING_JOB_ID_PREFIX),
      at,
      expiresAt: at + OWNERSHIP_WINDOW_MS,
      day,
      limits: domains.limits,
      defaultRegion,
    });
    switch (added.outcome) {
      case "added":
        await wake(provisioning, added.region);
        return toSendingDomainDetailView(added.domain, added.region);
      case "unchanged":
        return toSendingDomainDetailView(added.domain, added.region);
      case "removing":
        throw beingRemoved();
      case "mail_from_conflict":
        throw refused(
          `this domain clashes with a bounce (MAIL FROM) domain: either it is the ${provisioning.mailFromLabel} subdomain one of the workspace's domains uses for bounces, or its own bounce domain, ${mailFromDomain}, is one of the workspace's domains. Add a different domain, or remove the one it clashes with first`,
        );
      case "domain_limit_reached":
      case "rate_limited":
        throw limitError(added.outcome, domains.limits);
      case "not_found":
        throw new ActionError("not_found", "workspace not found");
    }
  },
});

export const sendingDomainsList = defineApiAction({
  kind: "api",
  name: "sendingDomains.list",
  description:
    `List the sending domains of ${SELECTED}, with their status, by name; sendingDomains.get shows one with its DNS records. ` +
    "Mail may be sent only from a verified domain, matched exactly: a subdomain is another domain.",
  method: "GET",
  path: "/api/sending-domains",
  principal: "any",
  target: "workspace",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["unauthorized", "forbidden", "not_found"],
  input: z.object({}),
  output: z.object({ sendingDomains: z.array(sendingDomainViewSchema) }),
  handler: async ({ scope, deps }) => ({
    sendingDomains: (
      await deps.workspaces.sendingDomains.store.sendingDomainsOf(scope.workspaceId)
    ).map(toSendingDomainView),
  }),
});

export const sendingDomainsGet = defineApiAction({
  kind: "api",
  name: "sendingDomains.get",
  description:
    `Get a sending domain of ${SELECTED} with the DNS records to publish now and what our last check saw of each: ` +
    "each record has its full name and its host relative to the domain (as most DNS hosts ask for it), its value, its state, and advice. " +
    `${HOST_UNDER_PARENT} ${DNS_ONLY} ` +
    "An unknown ID, and another workspace's, answer not_found.",
  method: "GET",
  path: "/api/sending-domains/:domainId",
  principal: "any",
  target: "workspace",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ domainId }),
  output: sendingDomainDetailViewSchema,
  handler: async (ctx, input) => {
    const { domain, region } = await domainOf(ctx, input.domainId);
    return toSendingDomainDetailView(domain, region);
  },
});

/**
 * What `sendingDomains.verify` does about a new check (ADR 0039's amendment of 2026-12-07): first
 * whether the domain has a DNS check to bring forward at all, then the one-minute limit, before
 * anything is queued or the runner woken. The reads and the move are not one statement: a runner
 * taking the job between them still runs it, so the answer stays queued; one finishing a check
 * between them can let a second check run within the minute, which costs one DNS lookup.
 */
async function requestCheck(
  ctx: Ctx,
  provisioning: Provisioning,
  domain: ProvisionedDomain,
  region: string | null,
): Promise<SendingDomainCheckRequest> {
  const { deps, scope } = ctx;
  const store = deps.workspaces.sendingDomains.store;
  if (domain.managedBy !== "runtime") return { outcome: "on_schedule", nextAllowedAt: null };
  const job = await store.dnsCheckOf(scope.workspaceId, domain.id);
  if (job === null) return { outcome: "on_schedule", nextAllowedAt: null };
  const now = deps.clock.now();
  if (domain.lastCheckedAt !== null && now - domain.lastCheckedAt < VERIFY_INTERVAL_MS) {
    return {
      outcome: "checked_recently",
      nextAllowedAt: domain.lastCheckedAt + VERIFY_INTERVAL_MS,
    };
  }
  if (job.leasedUntil !== null && job.leasedUntil > now) {
    return { outcome: "queued", nextAllowedAt: null };
  }
  if (job.dueAt > now) await store.bringCheckForward(scope.workspaceId, domain.id, now);
  // Due now, moved or already: the runner is woken, as a due job may wait for its next tick.
  await wake(provisioning, region);
  return { outcome: "queued", nextAllowedAt: null };
}

export const sendingDomainsVerify = defineApiAction({
  kind: "api",
  name: "sendingDomains.verify",
  description:
    `Check a sending domain of ${SELECTED_FOR_WRITE} again now, once its records are published, rather than at its next scheduled check: ` +
    "while pending_ownership, its TXT record; while pending_dns, its DKIM and MAIL FROM records. A verified domain's records are checked daily on their own schedule (which clears a DNS warning), not by this call. " +
    "The answer is the domain as stored when the call came, with check saying what the call did: queued (the check runs within seconds: the records are still the previous check's, so call sendingDomains.get a few seconds later and look for a newer lastCheckedAt or a new status; a TXT record that is seen moves the domain to provisioning, where lastCheckedAt is empty until its new records are checked), " +
    "checked_recently (our DNS check ran less than a minute ago, so this answer is that check's result; a call after check.nextAllowedAt queues one), " +
    "or on_schedule (nothing to bring forward, and calling again does not hurry it: the domain is being set up at the email provider (provisioning), its DNS records are seen and the provider's own checks keep their schedule (pending_dns), it is verified and checked daily, or the installation's operator manages it). " +
    "A domain being removed, expired, or failed answers conflict: add a domain that expired or failed again to start over.",
  method: "POST",
  path: "/api/sending-domains/:domainId/verify",
  principal: "any",
  target: "workspace",
  role: "admin",
  scope: "admin",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "provisioning_unavailable",
  ],
  input: z.strictObject({ domainId }),
  output: sendingDomainVerifyViewSchema,
  handler: async (ctx, input) => {
    const { deps } = ctx;
    const provisioning = requireProvisioning(deps.workspaces.sendingDomains);
    const { domain, region } = await domainOf(ctx, input.domainId);
    if (domain.status === "removing") {
      throw new ActionError(
        "conflict",
        "this domain is being removed, so it is not checked: add it again with sendingDomains.add once sendingDomains.list no longer shows it",
      );
    }
    if (domain.status === "expired") {
      throw new ActionError(
        "conflict",
        "this domain expired before it was verified: add it again with sendingDomains.add to start over with new records",
      );
    }
    if (domain.status === "failed") {
      throw new ActionError(
        "conflict",
        domain.failureReason === "domain_in_use"
          ? "this domain failed because another workspace, or a parent domain of it, is set up already: if it is yours, contact the installation's operator"
          : `this domain failed (${domain.failureReason === null ? "no reason recorded" : sendingDomainFailureViewReason(domain.failureReason)}): add it again with sendingDomains.add to start over with new records`,
      );
    }
    const view = toSendingDomainDetailView(domain, region);
    return { ...view, check: await requestCheck(ctx, provisioning, domain, region) };
  },
});

/** At most this many workflows are named in a `domain_in_use_by_sends` message. */
const NAMED_WORKFLOWS = 5;

/** What of the workspace's projects still sends from `domain` (ADR 0039's amendment of 2026-11-29 on the actions). */
async function usesOf(ctx: Ctx, domain: ProvisionedDomain) {
  const { deps, scope } = ctx;
  const projects = await deps.workspaces.senderSetup.listProjects(scope.workspaceId);
  const uses = await Promise.all(
    projects.map(async (project) => ({
      projectId: project.projectId,
      ...(await deps.executor.execute(scopeForWorkspaceProject(project), "sendingDomainUse", {
        domain: domain.domain,
      })),
    })),
  );
  const workflows = uses.flatMap((u) =>
    u.workflowIds.map((id) => `${id} (project ${u.projectId})`),
  );
  const unsent = uses.reduce((sum, u) => sum + u.unsentMessages, 0);
  return { workflows, unsent };
}

function inUseBySends(workflows: string[], unsent: number): ActionError {
  const parts: string[] = [];
  if (workflows.length > 0) {
    const named = workflows.slice(0, NAMED_WORKFLOWS).join(", ");
    const more =
      workflows.length > NAMED_WORKFLOWS ? ` and ${workflows.length - NAMED_WORKFLOWS} more` : "";
    parts.push(`active workflows send from it: ${named}${more}`);
  }
  if (unsent > 0) parts.push(`${unsent} messages from it are not sent yet`);
  return new ActionError(
    "domain_in_use_by_sends",
    `this domain is still used to send: ${parts.join("; ")}. ` +
      "Pause those workflows (workflows.pause) or the project's sending (sending.pause), or move their send steps to another verified domain and activate the new version; " +
      "messages already queued are sent first, or held by a pause and then skipped once the domain is gone. Then remove the domain",
  );
}

export const sendingDomainsRemove = defineApiAction({
  kind: "api",
  name: "sendingDomains.remove",
  description:
    `Remove a sending domain from ${SELECTED_FOR_WRITE}. ` +
    "A verified domain stops being verified at once: its mail is skipped from the moment the project stores take the change, within minutes, and it is then deleted at the provider. One that was never verified is deleted. " +
    "It answers removing with the domain, or deleted with no domain for one that held nothing yet (pending_ownership, expired, failed), which is deleted at once. " +
    "While a verified domain is still used to send, it answers domain_in_use_by_sends and removes nothing: an active workflow that is not paused has a send step from it in its live version, " +
    "or messages from it are still to be sent. The message names the workflows: pause them (workflows.pause) or the project's sending (sending.pause), " +
    "or move their send steps to another verified domain and activate the new version, then remove the domain. " +
    "Mail a pause holds, and runs that reach a send step from the domain later, are then skipped as skipped:sender_not_verified. " +
    "Removing a domain already removing returns it unchanged; after it is gone, not_found. " +
    "A domain the installation's operator set up (managedBy operator) answers conflict: the operator removes it.",
  method: "POST",
  path: "/api/sending-domains/:domainId/remove",
  principal: "any",
  target: "workspace",
  role: "admin",
  scope: "admin",
  annotations: { readOnly: false, idempotent: true, destructive: true },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "domain_in_use_by_sends",
    "provisioning_unavailable",
  ],
  input: z.strictObject({ domainId }),
  output: z.object({
    outcome: z
      .enum(["removing", "deleted"])
      .describe(
        "removing: it sends nothing more and is being deleted at the provider; sendingDomains.list shows it until that is done. deleted: it is gone.",
      ),
    sendingDomain: sendingDomainDetailViewSchema
      .nullable()
      .describe("The domain while removing; null once deleted."),
  }),
  handler: async (ctx, input) => {
    const { scope, deps } = ctx;
    const provisioning = requireProvisioning(deps.workspaces.sendingDomains);
    const { domain, region } = await domainOf(ctx, input.domainId);
    if (domain.managedBy !== "runtime") {
      throw new ActionError(
        "conflict",
        "this domain was set up by the installation's operator: ask them to remove it",
      );
    }
    // Only a verified domain sends: removing any other cuts off nothing.
    if (domain.status === "verified") {
      const { workflows, unsent } = await usesOf(ctx, domain);
      if (workflows.length > 0 || unsent > 0) throw inUseBySends(workflows, unsent);
    }
    const started = await startSendingDomainRemoval(
      { store: deps.workspaces.sendingDomains.store, ids: deps.ids, clock: deps.clock },
      scope.workspaceId,
      domain.id,
    );
    if (started === "not_found") throw new ActionError("not_found", "sending domain not found");
    if (started === "deleted") return { outcome: "deleted" as const, sendingDomain: null };
    await wake(provisioning, region);
    const after = await deps.workspaces.sendingDomains.store.sendingDomainOf(scope.workspaceId, {
      id: domain.id,
    });
    // The runner may have finished the removal already.
    return after === null
      ? { outcome: "deleted" as const, sendingDomain: null }
      : {
          outcome: "removing" as const,
          sendingDomain: toSendingDomainDetailView(after.domain, after.region),
        };
  },
});

export const sendingDomainActions = [
  sendingDomainsAdd,
  sendingDomainsList,
  sendingDomainsGet,
  sendingDomainsVerify,
  sendingDomainsRemove,
];
