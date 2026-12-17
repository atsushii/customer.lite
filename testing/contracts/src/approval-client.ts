// SPDX-License-Identifier: AGPL-3.0-only
import {
  actions,
  API_SCOPES,
  callerRecipients,
  emailApprovalDelivery,
  pairSendApproval,
  invokeApiAction,
  noOrganizationBilling,
  noFunnelCounts,
  unrestrictedApiAccess,
  responseApprovalDelivery,
  type ActionDeps,
  type ApiAction,
  type ApiCaller,
  type ApprovalDelivery,
  type ApprovalDeliveryRequest,
  type ApprovalRecipient,
  type ApprovalRecipients,
  type Approver,
  type IdGenerator,
  type ProjectScope,
  type SendApprovalDeps,
  type SystemMail,
  type SystemMailer,
  type WebhookDeps,
  type WorkflowDefinition,
} from "@customer-lite/core";
import { approvalDecision, approvalView, confirmSends } from "@customer-lite/core/testing";

/** Whom a contract call is made as: a key of the project, a signed-in user's session, or a user's MCP grant. */
export type CallAs = { keyId: string } | { userId: string } | { grantId: string; userId: string };

/** Where links of the contract's `response` delivery point. */
export const CONTRACT_APP_ORIGIN = "https://app.contract.test";

/** `workflows.activate` output as the contract reads it. */
export interface ActivateOutput {
  status: string;
  latestVersion: number;
  liveVersion: number | null;
  activationEpoch: number;
  sendApproval: { id: string; status: string; version: number } & Record<string, unknown>;
  approvalLink?: string;
}

function action(name: string) {
  const found = actions.find((a) => a.name === name);
  if (found === undefined) throw new Error(`no action ${name}`);
  return found;
}

/** The approval link in a mail of the contract's `email` delivery; fails if there is none. */
export function linkInMail(mail: SystemMail): string {
  const found = mail.text.match(/https:\/\/app\.contract\.test\/approvals\/\S+/);
  if (found === null) throw new Error("the mail holds no approval link");
  return found[0];
}

/**
 * Runs the send approval actions of the registry against the executor under
 * test, as REST and MCP do: activation through `invokeApiAction`, and
 * decisions through the decision endpoint's handler, so the handler order and
 * checks of ADR 0033 run on every target. Links come back with `response`
 * delivery, unless `approvers` is given: then they are mailed to those
 * approvers with `email` delivery, through a mailer that records each mail.
 */
export function approvalClient(
  target: { executor: ActionDeps["executor"]; ids: IdGenerator; clock?: ActionDeps["clock"] },
  scope: ProjectScope,
  options: {
    dailyLinkCap?: number;
    /** Runs while the links are being delivered, between their commit and the record of delivery. */
    duringDelivery?: (request: ApprovalDeliveryRequest) => Promise<void>;
    /**
     * With these approvers, links are mailed to them with `email` delivery, and only theirs decide;
     * the test may change the array between calls. Without, `response` delivery to the caller.
     */
    approvers?: Approver[];
    /** Addresses whose mail the mailer rejects; the test may change the array between calls. */
    rejectMailTo?: string[];
    /** Send confirmation tokens the project may be issued per hour (ADR 0050). */
    confirmationsPerHour?: number;
    /**
     * The workspace's `sendApprovalRequired` (ADR 0044): off by default, as in production, so a
     * sending version goes live on the confirming call. `setApprovalRequired` changes it.
     */
    approvalRequired?: boolean;
    /** What the webhookEndpoints.* actions run with (ADR 0059); without, no cipher and no own hosts. */
    webhooks?: WebhookDeps;
  } = {},
) {
  let approvalRequired = options.approvalRequired ?? false;
  const mails: SystemMail[] = [];
  const mailer: SystemMailer = {
    send: async (mail) => {
      if (options.rejectMailTo?.includes(mail.to)) {
        return { status: "rejected", providerReason: "contract_rejected" };
      }
      mails.push(mail);
      return { status: "accepted", providerMessageId: `contract-${mails.length}` };
    },
  };
  const withHook = <R extends ApprovalRecipient>(
    delivery: ApprovalDelivery<R>,
  ): ApprovalDelivery<R> => ({
    deliver: async (request) => {
      await options.duringDelivery?.(request);
      return delivery.deliver(request);
    },
  });
  const { approvers } = options;
  let recipientReads = 0;
  /** Counts the reads of the recipients, which cost a control-plane read with `email` delivery. */
  const counted =
    <R extends ApprovalRecipient>(recipients: ApprovalRecipients<R>): ApprovalRecipients<R> =>
    (scope) => {
      recipientReads += 1;
      return recipients(scope);
    };
  const email = pairSendApproval({
    recipients: counted(async () => [...(approvers ?? [])]),
    delivery: withHook(emailApprovalDelivery(CONTRACT_APP_ORIGIN, mailer)),
    dailyLinkCap: options.dailyLinkCap ?? 1_000,
  });
  const response: SendApprovalDeps = {
    recipients: counted(callerRecipients),
    delivery: withHook(responseApprovalDelivery(CONTRACT_APP_ORIGIN)),
    dailyLinkCap: options.dailyLinkCap ?? 1_000,
  };
  const deps: ActionDeps = {
    executor: target.executor,
    controlStore: {
      findApiKey: async () => null,
      recordApiKeyUse: async () => {},
      findProject: async (projectId) =>
        projectId === scope.projectId ? { projectId, workspaceId: scope.workspaceId } : null,
      // The workspace under test is open.
      findOpenProject: async (projectId) =>
        projectId === scope.projectId ? { projectId, workspaceId: scope.workspaceId } : null,
      adminAddressesOf: async () => [],
      organizationAdminAddressesOf: async () => [],
      approversOf: async () => [],
      sendApprovalRequired: async (workspaceId) =>
        workspaceId === scope.workspaceId && approvalRequired,
      findUser: async () => null,
      // Every contract user is an admin of the workspace under test, as `findProjectRole` says.
      findMembershipRole: async (workspaceId) =>
        workspaceId === scope.workspaceId ? ("admin" as const) : null,
      // No organization is reached here.
      isOrganizationAdmin: async () => false,
      adminOrganizationsOf: async () => [],
      insertGrant: async () => {
        throw new Error("no grant is written here");
      },
      findGrant: async () => null,
      findGrants: async () => [],
      endGrant: async () => {},
      listMemberGrants: async () => [],
      recordGrantUse: async () => {},
      // Every contract user is an admin of the project under test.
      findProjectRole: async (projectId) =>
        projectId === scope.projectId
          ? { project: { projectId, workspaceId: scope.workspaceId }, role: "admin" as const }
          : null,
    },
    emailProvider: undefined as never,
    ids: target.ids,
    clock: target.clock ?? (undefined as never),
    workspaces: undefined as never,
    apiKeys: undefined as never,
    invitations: undefined as never,
    authorizationServer: undefined as never,
    creditSales: null,
    creditGrants: null,
    organizationBilling: noOrganizationBilling,
    apiAccess: unrestrictedApiAccess,
    funnelCounts: noFunnelCounts,
    // No key or member is changed here: an admin's session reads an empty control plane.
    workspaceChanges: { list: async () => ({ rows: [], stoppedAt: null }) },
    webhooks: options.webhooks ?? {
      cipher: null,
      ownHosts: [],
      http: { post: async () => ({ status: null, errorClass: "network" }) },
      signer: { hmacSha256: async () => new Uint8Array(32) },
      queueBound: true,
    },
    sendApproval: approvers === undefined ? response : email,
    sendConfirmation: {
      ttlMs: 15 * 60 * 1000,
      issuedPerHour: options.confirmationsPerHour ?? 1_000,
    },
  };
  /**
   * Who the calls are made as: by default the project key `key_contract`;
   * `keyId` names another key of the same project, `userId` a signed-in
   * user's session with the project selected, and `grantId` that user's MCP grant.
   */
  const callerOf = (as: CallAs = { keyId: "key_contract" }): ApiCaller =>
    "grantId" in as
      ? {
          principal: "user",
          credential: "oauth_grant",
          grantId: as.grantId,
          userId: as.userId,
          scope,
          apiScopes: API_SCOPES,
          selectedWorkspaceId: undefined,
          selectedProjectId: undefined,
        }
      : "userId" in as
        ? {
            principal: "user",
            credential: "session",
            userId: as.userId,
            signInMethod: "email_code",
            selectedWorkspaceId: scope.workspaceId,
            selectedProjectId: scope.projectId,
          }
        : {
            principal: "project_key",
            credential: "api_key",
            keyId: as.keyId,
            scope,
            apiScopes: API_SCOPES,
          };
  const endpoint = (name: string) => {
    const found = action(name);
    if (found.kind !== "endpoint") throw new Error(`${name} is not an endpoint`);
    return found;
  };
  const endpoints = {
    decision: endpoint("sendApprovals.decide"),
    view: endpoint("sendApprovals.view"),
  };

  const callAction = (found: ApiAction, input: unknown, as?: CallAs) =>
    invokeApiAction(found, callerOf(as), deps, input);
  const call = (name: string, input: unknown, as?: CallAs) => {
    const found = action(name);
    if (found.kind !== "api") throw new Error(`${name} is not an api action`);
    return callAction(found, input, as);
  };
  const api = <T>(name: string, input: unknown) => call(name, input) as Promise<T>;
  /** Posts to `/approvals/:projectId/:linkId/decision` or `…/view` through that endpoint's handler. */
  const post = async (path: string, body: unknown) => {
    const [, , projectId, linkId, kind] = path.split("/");
    if (kind !== "decision" && kind !== "view") throw new Error(`no approval endpoint at ${path}`);
    return endpoints[kind].handler(
      { deps, params: { projectId: projectId!, linkId: linkId! } },
      { headers: {}, body: JSON.stringify(body) },
    );
  };
  return {
    /** Every mail the `email` delivery handed to the mailer and it accepted, in order. */
    mails,
    /** Turns the workspace's send approval setting on or off for the calls after it. */
    setApprovalRequired: (required: boolean) => {
      approvalRequired = required;
    },
    /** Saves a version through `workflows.upsert`, so the input schema's normalization runs. */
    save: (id: string, definition: unknown) =>
      api<{
        status: string;
        latestVersion: number;
        liveVersion: number | null;
        definition: WorkflowDefinition;
      }>("workflows.upsert", {
        id,
        name: "Welcome",
        definition,
      }),
    /** Activates through both calls of ADR 0050: the preview, then the confirmation with its token. */
    activate: (id: string) =>
      confirmSends<ActivateOutput>((confirmation) =>
        call("workflows.activate", { id, ...confirmation }),
      ),
    /** Calls an action by name, as the given key of the project; the output is not unwrapped. */
    call,
    /** Calls an action that is not in the registry, as the given key of the project. */
    callAction,
    get: (id: string) => api<Record<string, unknown>>("sendApprovals.get", { id }),
    post,
    /** Posts the decision for a link, as the approval page does. */
    decide: (approvalLink: string, decision: "approve" | "decline" = "approve") => {
      const request = approvalDecision(approvalLink, decision);
      return post(request.path, request.body);
    },
    /** How many times the recipients of approval links have been read. */
    recipientReads: () => recipientReads,
    /** Posts the link's secret to its view endpoint, as the approval page does on load. */
    view: (approvalLink: string) => {
      const request = approvalView(approvalLink);
      return post(request.path, request.body);
    },
  };
}
