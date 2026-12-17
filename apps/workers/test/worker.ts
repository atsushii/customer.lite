// SPDX-License-Identifier: AGPL-3.0-only
// The test entry of the `api` Worker: production wiring with a clock the tests
// move by hand, a record of what the fake provider was asked to send, of the
// requests the SES adapter made through a stubbed `fetch`, and of the alert
// occurrences the project stores raised. Tests run in this isolate, so they
// share `clock`, `sentEmails`, `sesRequests`, `raisedAlerts`, and `envOverrides`.
import { passingTurnstileFetch } from "./turnstile";
import type { FakeSentEmail } from "@customer-lite/adapter-email-fake";
import {
  noAbuseScreening,
  noOperatorAlerts,
  type AbuseScreening,
  type AlertOccurrence,
  type ControlPlaneAlert,
  type CreditPackSales,
  type DeliveryJob,
  type FunnelStep,
  type ProvisioningAlertOccurrence,
  type SubscriptionProcessor,
  type TermsRequirement,
} from "@customer-lite/core";
import { createWorkspaceBudgetDurableObject } from "@customer-lite/adapter-cloudflare";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import type { ProjectRef } from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import {
  ConfigurationError,
  createProjectDO,
  createProvisioningRunnerDO,
  createWorker,
  type WorkerEnv,
} from "../src/index";

export const clock = new ManualClock(Date.now());
export const sentEmails: FakeSentEmail[] = [];
export const raisedAlerts: AlertOccurrence[] = [];
/** The control plane's operator alerts the Worker raised (ADR 0068). */
export const raisedControlPlaneAlerts: ControlPlaneAlert[] = [];

/**
 * The funnel steps the Worker counted (ADR 0080), oldest first. While `throws` is set, counting
 * throws instead, as a broken implementation would; while `unresolvable` is, the option itself
 * throws, as a root whose setting is wrong would.
 */
export const funnelCounts: { steps: FunnelStep[]; throws: boolean; unresolvable: boolean } = {
  steps: [],
  throws: false,
  unresolvable: false,
};

/**
 * What the Worker sells credit packs with, when a test sets it (ADR 0063); none, the default,
 * otherwise. An error is thrown by the option, as a misconfigured root would; `calls` counts them.
 */
export const creditSales: { current: CreditPackSales | Error | null; calls: number } = {
  current: null,
  calls: 0,
};

/**
 * The processor the Worker sells subscriptions through, when a test sets it (ADR 0068); none, the
 * default, otherwise. It is used in cloud mode only.
 */
export const subscriptions: { current: SubscriptionProcessor | Error | null } = { current: null };

/** The lending window the Worker sells subscriptions with in tests: 17 days. */
export const subscriptionLendingWindow = 17 * 86_400_000;

/**
 * The Terms of Service the Worker asks for, when a test sets it (ADR 0071); none, the default,
 * otherwise. An error is thrown by the option, as a misconfigured root's setting would be.
 */
export const termsRequirement: { current: TermsRequirement | Error | null } = { current: null };

/** The abuse screen `sendingDomains.add` asks (ADR 0039); one that allows every domain, the default. */
export const abuseScreen: { current: AbuseScreening } = { current: noAbuseScreening };

/** Whether the Worker is wired to the send budget's namespace, as the cloud root wires it. */
export const budgetBound = { current: false };
/** Every project the send budget woke. */
export const budgetWakes: ProjectRef[] = [];

/** The OAuth clients' metadata documents the stubbed network serves, by URL (ADR 0051). */
export const clientDocuments = new Map<string, unknown>();

/** A webhook request the stubbed network received (ADR 0059), with its headers and body as sent. */
export interface WebhookRequest {
  url: string;
  redirect: string;
  headers: Record<string, string>;
  body: string;
}

/** Every webhook request made through `webhookFetch`. */
export const webhookRequests: WebhookRequest[] = [];

/** The statuses the stubbed receiver answers, in turn; 200 once they run out. */
export const webhookStatuses: number[] = [];

/** Receivers, by URL, that answer only once their promise settles: a slow receiver. */
export const webhookHolds = new Map<string, Promise<void>>();

/** Metadata documents the stubbed network serves only after this many milliseconds, by URL. */
export const slowClientDocuments = new Map<string, number>();
/** The URL of every metadata document the stubbed network was asked for, in order. */
export const fetchedClientDocuments: string[] = [];

/**
 * Every SendEmail request the SES adapter made, with its JSON body and the accepted `MessageId`
 * the stub answered, which the API no longer shows (ADR 0077).
 */
export const sesRequests: Array<{ url: string; body: unknown; messageId: string }> = [];

/**
 * Settings layered over the test bindings for every request and delivery job
 * (`EMAIL_PROVIDER=ses`, cloud mode).
 */
export const envOverrides: Partial<WorkerEnv> = {};

/**
 * Whether requests share one environment object, as on the platform, which passes
 * one per isolate, so what the Worker builds once per environment (sign-in) serves
 * several requests. Off, each request gets its own, and sign-in is rebuilt for every
 * request. Set `envOverrides` before turning it on: the shared object keeps the
 * overrides of the first request.
 */
export const isolateEnv = { shared: false };

let sharedEnv: WorkerEnv | null = null;

/**
 * Clears `envOverrides`, `isolateEnv`, and the slow and fetched metadata documents; the
 * shared setup file calls it after every test.
 */
export function resetEnvOverrides(): void {
  for (const key of Object.keys(envOverrides)) delete envOverrides[key as keyof WorkerEnv];
  webhookRequests.length = 0;
  webhookStatuses.length = 0;
  webhookHolds.clear();
  isolateEnv.shared = false;
  sharedEnv = null;
  slowClientDocuments.clear();
  fetchedClientDocuments.length = 0;
  creditSales.current = null;
  creditSales.calls = 0;
  subscriptions.current = null;
  budgetBound.current = false;
  termsRequirement.current = null;
  abuseScreen.current = noAbuseScreening;
  raisedProvisioningAlerts.length = 0;
  dohRecords.clear();
  dohLookups.length = 0;
  sesProvisioningRequests.length = 0;
}

/** The bindings with `envOverrides` over them: a new object per call unless `isolateEnv.shared`. */
function requestEnv(env: WorkerEnv): WorkerEnv {
  if (!isolateEnv.shared) return { ...env, ...envOverrides };
  return (sharedEnv ??= { ...env, ...envOverrides });
}

const runningDeliveries = new Set<Promise<unknown>>();

function track(work: Promise<unknown>): void {
  runningDeliveries.add(work);
  const untrack = () => void runningDeliveries.delete(work);
  work.then(untrack, untrack);
}

/**
 * Waits for the delivery batches the queue consumer has already started, and for
 * the provider webhooks they hand to `waitUntil`. A send reads the clock when it
 * is claimed, when its outcome is recorded, and when its events arrive, so the
 * clock must not move in between. Messages enqueued or delayed that have not
 * reached the consumer yet are not waited for: they read the clock only later.
 */
export async function waitForRunningDeliveries(): Promise<void> {
  while (runningDeliveries.size > 0) await Promise.allSettled(runningDeliveries);
}

export const ProjectDO = createProjectDO({
  clock,
  // The same budget the test Worker's sends draw on, so the stores report their leases to it.
  budgetNamespace: (env) => workerOptions.budgetNamespace(env),
  operatorAlerts: () => ({
    ...noOperatorAlerts,
    raise: async (occurrences) => void raisedAlerts.push(...occurrences),
  }),
});

export const TestWorkspaceBudgetDO = createWorkspaceBudgetDurableObject({
  deps: () => ({
    clock,
    ids: randomIdGenerator,
    wakeWaitingProject: async (project) => void budgetWakes.push(project),
  }),
});

/** Every provisioning alert the runners raised (ADR 0039). */
export const raisedProvisioningAlerts: ProvisioningAlertOccurrence[] = [];

/** The TXT records the stubbed DoH resolver answers, by name; every other lookup is NXDOMAIN. */
export const dohRecords = new Map<string, string[]>();
/** The name and type of every DoH lookup the runners made. */
export const dohLookups: Array<{ name: string; type: string }> = [];
/**
 * Every request the SES provisioning adapter made (ADR 0039): its method, URL, and the access key
 * its signature names. Each is answered 503, so the runner retries it later.
 */
export const sesProvisioningRequests: Array<{ method: string; url: string; keyId: string }> = [];

const runnerOptions = {
  clock,
  operatorAlerts: () => ({
    ...noOperatorAlerts,
    raiseProvisioning: async (occurrences: readonly ProvisioningAlertOccurrence[]) =>
      void raisedProvisioningAlerts.push(...occurrences),
  }),
  sesProvisioningFetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const keyId =
      /Credential=([^/]+)\//.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    sesProvisioningRequests.push({ method: request.method, url: request.url, keyId });
    return new Response("{}", { status: 503 });
  },
  // Cloudflare's JSON shape: TXT strings quoted, names without the root dot.
  dohFetch: async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const name = url.searchParams.get("name") ?? "";
    const type = url.searchParams.get("type") ?? "";
    dohLookups.push({ name, type });
    const values = type === "TXT" ? dohRecords.get(name) : undefined;
    return Response.json({
      Status: values === undefined ? 3 : 0,
      Question: [{ name, type: 16 }],
      ...(values === undefined
        ? {}
        : { Answer: values.map((v) => ({ name, type: 16, TTL: 300, data: `"${v}"` })) }),
    });
  },
};

/**
 * The provisioning runner of each Region (ADR 0039), reading `envOverrides` over its bindings
 * when it builds its runner, at its first wake: a test that sets them uses Regions of its own.
 */
const ProvisioningRunnerBase = createProvisioningRunnerDO<WorkerEnv>(runnerOptions);
export class TestProvisioningRunnerDO extends ProvisioningRunnerBase {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(
      ctx,
      new Proxy(env, {
        get: (target, key) => Reflect.get(envOverrides, key) ?? Reflect.get(target, key),
      }),
    );
  }
}

export const workerOptions = {
  clock,
  abuseScreening: () => ({
    screenSendingDomain: (request) => abuseScreen.current.screenSendingDomain(request),
  }),
  budgetNamespace: (env: WorkerEnv) =>
    budgetBound.current
      ? (env as unknown as { TEST_WORKSPACE_BUDGET: DurableObjectNamespace }).TEST_WORKSPACE_BUDGET
      : null,
  creditSales: () => {
    creditSales.calls += 1;
    if (creditSales.current instanceof Error) throw creditSales.current;
    return creditSales.current;
  },
  subscriptionSales: () => {
    if (subscriptions.current instanceof Error) throw subscriptions.current;
    return subscriptions.current === null
      ? null
      : { processor: subscriptions.current, lendingWindow: subscriptionLendingWindow };
  },
  clientMetadataFetch: async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const document = clientDocuments.get(url);
    if (document === undefined) throw new TypeError("network error");
    fetchedClientDocuments.push(url);
    const delay = slowClientDocuments.get(url);
    if (delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
    return Response.json(document);
  },
  termsOfService: () => {
    if (termsRequirement.current instanceof Error) throw termsRequirement.current;
    return termsRequirement.current;
  },
  onFakeEmailSent: (sent) => sentEmails.push(sent),
  controlPlaneAlerts: () => ({
    raise: async (alert) => void raisedControlPlaneAlerts.push(alert),
  }),
  funnelCounts: () => {
    if (funnelCounts.unresolvable) {
      throw new ConfigurationError("FUNNEL_COUNTS", "is not bound in this test");
    }
    return {
      count: (step) => {
        if (funnelCounts.throws) throw new Error("the funnel counts are down");
        funnelCounts.steps.push(step);
      },
    };
  },
  webhookFetch: async (input, init) => {
    const request = new Request(input, init);
    webhookRequests.push({
      url: request.url,
      redirect: init?.redirect ?? request.redirect,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    });
    await webhookHolds.get(request.url);
    return new Response("ok", { status: webhookStatuses.shift() ?? 200 });
  },
  turnstileFetch: passingTurnstileFetch,
  sesFetch: async (input, init) => {
    // Read here: a request body cannot be read from another request's context later.
    const request = new Request(input, init);
    const messageId = `ses-message-${sesRequests.length + 1}`;
    sesRequests.push({ url: request.url, body: await request.json(), messageId });
    return Response.json({ MessageId: messageId });
  },
} satisfies Parameters<typeof createWorker>[0];

const worker = createWorker(workerOptions);

export default {
  // `waitUntil` work from `fetch` is deliberately not tracked: only queue deliveries send through
  // the fake provider, so no request hands it work that reads the clock. Track it like the queue's
  // if that ever changes.
  fetch: (request, env, ctx) => worker.fetch!(request, requestEnv(env), ctx),
  queue: (batch, env, ctx) => {
    const tracked = new Proxy(ctx, {
      get(target, key) {
        if (key === "waitUntil") {
          return (work: Promise<unknown>) => {
            track(work);
            target.waitUntil(work);
          };
        }
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const handled = Promise.resolve(worker.queue!(batch, { ...env, ...envOverrides }, tracked));
    track(handled);
    return handled;
  },
} satisfies ExportedHandler<WorkerEnv, DeliveryJob>;
