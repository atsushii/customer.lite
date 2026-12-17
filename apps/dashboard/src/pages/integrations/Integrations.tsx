// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { Link } from "react-router";
import { mcpOAuthOn } from "../../mcp-oauth";
import { mcpUrl } from "../../mcp-url";
import { latestEventAt } from "../../project/latest-event";
import { NoProject } from "../../project/NoProject";
import type { ProjectClient, WebhookEndpoint } from "../../project/project-client";
import { useProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import type { SendingDomain } from "../../sending-domains/sending-domains-client";
import { useSendingDomainsRead } from "../../sending-domains/use-sending-domains-read";
import { hasDnsWarning, statusWords } from "../../sending-domains/words";
import { Button } from "../../ui/Button";
import { formatDateTime } from "../../ui/format";
import { PageHeader, Section } from "../../ui/layout";
import { useCurrentWorkspace, useWorkspacesClient } from "../../workspaces/current-workspace";
import {
  isActiveKey,
  type ApiKey,
  type WorkspacesClient,
} from "../../workspaces/workspaces-client";
import { useGrants } from "../connected-assistants/use-grants";
import { sendingDomainPath, SENDING_DOMAINS_PATH } from "../sending-domains/paths";
import { WEBHOOKS_PATH } from "./paths";

// What the project is connected to (ADR 0059, "The dashboard"): the channel it sends on, where
// its events go, and how data comes in. It is not a directory: each row is a page of this
// dashboard. A row a member's role cannot open is not shown to them.

const TITLE = "Integrations";

interface Connected {
  endpoints: WebhookEndpoint[];
  keys: ApiKey[];
}

function readConnected(workspaces: WorkspacesClient) {
  return async (client: ProjectClient, projectId: string): Promise<Connected> => {
    const [endpoints, keys] = await Promise.all([
      client.listWebhookEndpoints(projectId),
      workspaces.listApiKeys(projectId),
    ]);
    return { endpoints, keys };
  };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The endpoints in words: how many, how many are disabled, how many are failing, and how many lost events. */
export function endpointsInWords(endpoints: readonly WebhookEndpoint[]): string[] {
  if (endpoints.length === 0) return ["None yet"];
  const disabled = endpoints.filter((endpoint) => !endpoint.enabled).length;
  // The API's own word for an endpoint whose last batch failed, as the Webhooks page shows it.
  const failing = endpoints.filter((endpoint) => endpoint.status === "failing").length;
  // Lost events stay lost after a later success clears the failure, so they are counted apart.
  const lost = endpoints.filter((endpoint) => endpoint.lastGivenUpAt !== null).length;
  const count = plural(endpoints.length, "endpoint", "endpoints");
  const state =
    disabled === 0
      ? endpoints.length === 1
        ? "enabled"
        : "all enabled"
      : disabled === endpoints.length
        ? endpoints.length === 1
          ? "disabled"
          : "all disabled"
        : `${disabled} disabled`;
  return [
    `${count}, ${state}`,
    ...(failing === 0 ? [] : [`${failing} failing`]),
    ...(lost === 0 ? [] : [`${lost} with lost events`]),
  ];
}

/**
 * The workspace's sending domains in words: how many, how many are verified (what mail may be
 * sent from), how many of those the daily check warns on, as the list does, and how many will
 * not send again: being removed, expired or failed.
 */
export function domainsInWords(domains: readonly SendingDomain[]): string[] {
  if (domains.length === 0) return ["None yet"];
  const count = (status: SendingDomain["status"]) =>
    domains.filter((domain) => domain.status === status).length;
  const verified = count("verified");
  const attention = domains.filter(hasDnsWarning).length;
  return [
    `${plural(domains.length, "domain", "domains")}, ${verifiedInWords(verified, domains.length)}`,
    ...(attention === 0 ? [] : [`${plural(attention, "needs", "need")} attention`]),
    // The list's own words for each, as "1 being removed".
    ...WILL_NOT_SEND.flatMap((status) => {
      const n = count(status);
      return n === 0 ? [] : [`${n} ${statusWords({ status, waitingReason: null }).toLowerCase()}`];
    }),
  ];
}

/** The statuses of a domain that will not send again. */
const WILL_NOT_SEND = ["removing", "expired", "failed"] as const;

function verifiedInWords(verified: number, total: number): string {
  if (total === 1) return verified === 1 ? "verified" : "not verified";
  if (verified === total) return "all verified";
  return verified === 0 ? "none verified" : `${verified} verified`;
}

function keysInWords(keys: readonly ApiKey[]): string {
  const active = keys.filter(isActiveKey).length;
  return active === 0 ? "No active key" : plural(active, "active key", "active keys");
}

export function Integrations() {
  const workspace = useCurrentWorkspace();
  return (
    <>
      {/* Outside the read's states, so the heading stays mounted as the read settles. */}
      <Header />
      {workspace.role === "admin" ? <AdminIntegrations /> : <IntegrationList admin={false} />}
    </>
  );
}

function AdminIntegrations() {
  const workspaces = useWorkspacesClient();
  const { state, reload } = useProjectRead("integrations", readConnected(workspaces));
  if (state.status === "no-project") return <NoProject />;
  const data = state.status === "ready" ? state.data : null;
  return (
    <IntegrationList
      admin
      reading={
        state.status === "loading" ? (
          <p className="muted" role="status">
            Loading what is connected…
          </p>
        ) : state.status === "error" ? (
          <div className="stack-tight">
            <p className="muted" role="status">
              {`Could not read what is connected. ${readRefusal(state.code)}`}
            </p>
            <div>
              <Button onClick={reload}>Try again</Button>
            </div>
          </div>
        ) : null
      }
      endpoints={data === null ? null : endpointsInWords(data.endpoints)}
      keys={data === null ? null : keysInWords(data.keys)}
    />
  );
}

function Header() {
  return (
    <PageHeader
      title={TITLE}
      description="What this project is connected to: the channel it sends on, where its events go, and how data comes in."
    />
  );
}

function IntegrationList({
  admin,
  reading = null,
  endpoints = null,
  keys = null,
}: {
  admin: boolean;
  /** What the read of the admins' rows is doing, while it is not done. */
  reading?: ReactNode;
  endpoints?: string[] | null;
  keys?: string | null;
}) {
  return (
    <>
      {reading}
      <Section title="Channels">
        <ul className="ruled-list integration-list">
          <EmailRow />
        </ul>
      </Section>
      {admin ? (
        <Section title="Data out">
          <ul className="ruled-list integration-list">
            <IntegrationRow
              name="Webhooks"
              to={WEBHOOKS_PATH}
              about="Your message events, such as sent, delivered, bounced, opened and clicked, posted to your own HTTPS endpoints."
              status={endpoints ?? []}
            />
          </ul>
        </Section>
      ) : null}
      <Section title="Data in">
        <ul className="ruled-list integration-list">
          {admin ? (
            <IntegrationRow
              name="API keys"
              to="/settings/api-keys"
              about={
                mcpOAuthOn()
                  ? "Your backend sends customers and events with a project API key."
                  : "Your backend sends customers and events with a project API key, and Claude Code can connect with one."
              }
              status={keys === null ? [] : [keys]}
            />
          ) : null}
          <EventActivity />
          <McpRow />
        </ul>
      </Section>
    </>
  );
}

/** Verified independently from the configuration of any individual key. */
function EventActivity() {
  const { state } = useProjectRead("integrations-latest-event", latestEventAt);
  if (state.status === "no-project") return null;
  const activity =
    state.status === "ready"
      ? state.data === null
        ? "No received events on record."
        : `Last event received ${formatDateTime(state.data)}.`
      : state.status === "error"
        ? "Event activity is unknown. Check Events for details."
        : "Checking event activity…";
  return (
    <IntegrationRow name="Events" to="/events" about="Events received by this project." status={[]}>
      <span role="status">{activity}</span>
    </IntegrationRow>
  );
}

/**
 * Email is the workspace's sending domains, which any member may read, so the row reads them
 * itself, for a member too. Nothing while they are read, and a muted line if they cannot be, so
 * the rest of the page never waits on them; Sending domains has the retry.
 */
function EmailRow() {
  const { state } = useSendingDomainsRead("integrations-email", (client, workspaceId) =>
    client.listSendingDomains(workspaceId),
  );
  return (
    <IntegrationRow
      name="Email"
      to={SENDING_DOMAINS_PATH}
      about="Your workflows send email from your sending domains."
      status={[]}
    >
      {/* Mounted while they are read, so the count or the failure is announced when it comes. */}
      <span role="status" className="integration-status-lines">
        {state.status === "error" ? (
          <span className="muted">
            Could not read the sending domains. Try again from Sending domains.
          </span>
        ) : state.status === "ready" ? (
          domainsInWords(state.data).map((line) => <span key={line}>{line}</span>)
        ) : null}
      </span>
      {state.status === "ready"
        ? state.data.map((domain) => {
            const readiness = hasDnsWarning(domain)
              ? "Verified · Check DNS warning"
              : domain.status === "verified"
                ? "Ready to send"
                : statusWords(domain);
            return (
              <Link key={domain.id} to={sendingDomainPath(domain.id)}>
                {domain.domain} · {readiness}
              </Link>
            );
          })
        : null}
    </IntegrationRow>
  );
}

/**
 * MCP follows how an assistant connects, as API keys and the Overview do. Signing in, it links
 * to Connected assistants, with how many the user connected here; with a project API key, to
 * the Overview's setup, and claims no count, since the dashboard does not see such an assistant.
 */
function McpRow() {
  const signIn = mcpOAuthOn();
  return (
    <IntegrationRow
      name="MCP"
      to={signIn ? "/settings/connected-assistants" : "/"}
      about={
        signIn
          ? "Your AI assistant signs in as you and creates and runs workflows over MCP. The ones you connected are under Connected assistants, where you can revoke them."
          : "Your AI assistant creates and runs workflows over MCP, with a project API key. Its command is under Your assistant on the Overview."
      }
      status={[]}
    >
      {signIn ? <ConnectionsByYou /> : null}
      <span className="mono">{mcpUrl()}</span>
    </IntegrationRow>
  );
}

/**
 * How many assistant connections the signed-in user has in this workspace now: the grants that
 * can still be used, from the read Connected assistants makes, so the number is its rows for
 * this workspace (it lists every workspace's). A reconnect is a new grant (ADR 0051), so the
 * count is of connections, not of distinct assistants. Only the user's own: grants are private to the user who gave them. Nothing while
 * it is read, and a muted line if it cannot be, so the rest of the page never waits on it;
 * Connected assistants has the retry.
 */
function ConnectionsByYou() {
  const workspace = useCurrentWorkspace();
  const { state } = useGrants();
  // A grant is on a project; a workspace has one project, so its workspace is the page's project.
  const count =
    state.status === "ready"
      ? state.grants.filter((grant) => grant.workspaceId === workspace.id).length
      : null;
  return (
    <>
      {/* Mounted while it is read, so the count or the failure is announced when it comes. */}
      <span role="status" className={state.status === "error" ? "muted" : undefined}>
        {state.status === "error"
          ? "Could not read your connected assistants. Try again from Connected assistants."
          : count === null
            ? null
            : `${count === 0 ? "No connection" : plural(count, "connection", "connections")} by you`}
      </span>
      {/* MCP takes a project API key with sign-in on as well, and the dashboard sees no such assistant. */}
      {count === null ? null : (
        <span className="muted">An assistant on an API key is not counted</span>
      )}
    </>
  );
}

function IntegrationRow({
  name,
  to,
  about,
  status,
  children,
}: {
  name: string;
  to: string;
  about: string;
  /** The status in words, a line each; empty while it is read. */
  status: readonly string[];
  /** More of the status, after its words. */
  children?: ReactNode;
}) {
  return (
    <li className="integration-row">
      <div className="integration-text">
        <Link className="integration-name" to={to}>
          {name}
        </Link>
        <p className="muted">{about}</p>
      </div>
      <p className="integration-status">
        {status.map((line) => (
          <span key={line}>{line}</span>
        ))}
        {children}
      </p>
    </li>
  );
}
