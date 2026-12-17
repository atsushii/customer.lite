// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { contactLink } from "../../help-links";
import { refusalOf, wasAnswered } from "../../project/project-client";
import { Refresh } from "../../project/Refresh";
import { readRefusal } from "../../project/refusals";
import { useSendingDomainsClient } from "../../sending-domains/context";
import type { DnsRecord, SendingDomainDetail } from "../../sending-domains/sending-domains-client";
import {
  useSendingDomainsRead,
  type SendingDomainsAnswer,
} from "../../sending-domains/use-sending-domains-read";
import {
  isCheckable,
  ownershipStep,
  RECORD_GROUPS,
  recordGroup,
  recordStateTone,
  recordStateWords,
  recordsOf,
  recordsStep,
  failureWords,
  removalWords,
  type StepState,
} from "../../sending-domains/words";
import { Button } from "../../ui/Button";
import { CopyButton } from "../../ui/CopyableText";
import { formatDateTime, formatTime } from "../../ui/format";
import { PageHeader, Panel, Section, SummaryItem } from "../../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { Status } from "../../ui/Status";
import { Table } from "../../ui/Table";
import { focusPageTitle, PAGE_TITLE, useFocusAfterRender } from "../../ui/use-focus-after-render";
import { useMounted } from "../../ui/use-mounted";
import { WebLink } from "../../ui/WebLink";
import { AuthorText } from "../../workflows/AuthorText";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { LastChecked, StatusWords } from "./DomainStatus";
import { SENDING_DOMAINS_PATH, sendingDomainPath, type RemovedNotice } from "./paths";
import { RefusalAlert } from "./RefusalAlert";
import { ADMINS_ONLY, rewriteText, sentence, writeRefusal, type WriteRefusal } from "./refusals";

// A sending domain's page (DESIGN.md, Sending domains): its status and each step of its setup in
// words, what to do now, the DNS records to publish with what the last check saw of each, a check
// now, and its removal. The words are the API's where it has them (ADR 0039), so a person and
// their AI read the same thing.

/** A check is asked for at most once a minute: the API answers the domain unchanged within one. */
const CHECK_INTERVAL_MS = 60_000;
/** How long after a check is asked for the page reads the domain again for its result. */
const RESULT_DELAY_MS = 5_000;

const HOST_RELATIVE = (domain: string) =>
  `Host is relative to ${domain}, as most DNS hosts ask for it; @ is the domain itself. If your DNS host manages a parent domain (example.com for mail.example.com), add the subdomain to each host (bounce.mail, and mail for @), or enter the full name.`;
const DNS_ONLY =
  "On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud); on any other DNS host that can proxy, turn proxying off. A proxied record never verifies.";

export function SendingDomainPage() {
  const { domainId = "" } = useParams();
  const { state, reload, refresh } = useSendingDomainsRead(
    `sending-domain:${domainId}`,
    (client, workspaceId) =>
      client.getSendingDomain(workspaceId, domainId).catch((error: unknown) => {
        // An ID no domain could have (hand-edited, say) names no domain: not found, not a failure.
        if (refusalOf(error)?.code !== "validation_error") throw error;
        throw Object.assign(new Error("sending domain not found"), { code: "not_found" });
      }),
  );
  if (state.status === "loading") {
    return (
      <>
        <PageHeader title="Sending domain" />
        <LoadingState label="Loading the sending domain" />
      </>
    );
  }
  if (state.status === "error") {
    if (state.code === "not_found") return <DomainNotFound domainId={domainId} />;
    return (
      <>
        <PageHeader title="Sending domain" />
        <ErrorState title="Could not read the sending domain" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      </>
    );
  }
  // Read again and gone: removed by this page, by another, or by an assistant over MCP.
  if (state.refresh.code === "not_found") return <DomainNotFound domainId={domainId} />;
  return <DomainBody answer={state} onRefresh={refresh} onReload={reload} />;
}

function DomainNotFound({ domainId }: { domainId: string }) {
  return (
    <>
      <PageHeader title="Sending domain not found" />
      <EmptyState title="No such sending domain">
        This workspace has no sending domain <AuthorText mono>{domainId}</AuthorText>. Its domains
        are listed under <Link to={SENDING_DOMAINS_PATH}>Sending domains</Link>.
      </EmptyState>
    </>
  );
}

function DomainBody({
  answer,
  onRefresh,
  onReload,
}: {
  answer: SendingDomainsAnswer<SendingDomainDetail>;
  onRefresh: () => void;
  onReload: () => void;
}) {
  const domain = answer.data;
  const isAdmin = useCurrentWorkspace().role === "admin";
  const runtime = domain.managedBy === "runtime";
  const checkable = isCheckable(domain);
  const ownership = ownershipStep(domain);
  const [dkim, bounce] = [recordGroup("dkim"), recordGroup("mail_from")].map((group) =>
    runtime ? recordsStep(domain, group) : null,
  );
  // A change of status can unmount the control that has the focus (Add again, Check now): the
  // focus goes to the title then, rather than to nowhere.
  const status = useRef(domain.status);
  const focusInControls = useRef(false);
  useEffect(() => {
    if (status.current === domain.status) return;
    status.current = domain.status;
    const lost = document.activeElement === document.body || document.activeElement === null;
    if (focusInControls.current && lost) focusPageTitle();
  }, [domain.status]);
  return (
    <>
      <PageHeader
        title={domain.domain}
        heading={<AuthorText mono>{domain.domain}</AuthorText>}
        description={
          <>
            A sending domain of this workspace.{" "}
            <Link to={SENDING_DOMAINS_PATH}>All sending domains</Link>
          </>
        }
      />
      {isAdmin ? null : <p className="muted">{ADMINS_ONLY}</p>}
      <ul className="summary-list" aria-label="Summary">
        <SummaryItem label="Status">
          <StatusWords domain={domain} />
        </SummaryItem>
        {runtime && ownership !== null ? (
          <SummaryItem label="Ownership">
            <Step step={ownership} />
          </SummaryItem>
        ) : null}
        {dkim ? (
          <SummaryItem label="DKIM">
            <Step step={dkim} />
          </SummaryItem>
        ) : null}
        {bounce ? (
          <SummaryItem label="Bounce domain (MAIL FROM)">
            <Step step={bounce} />
          </SummaryItem>
        ) : null}
        <SummaryItem label="Last checked">
          <LastChecked at={domain.lastCheckedAt} />
        </SummaryItem>
      </ul>
      {/* Where the focus was, so a status change that takes its control away moves it on. */}
      <div
        className="domain-controls"
        onFocus={() => (focusInControls.current = true)}
        onBlur={(event) => {
          if (event.relatedTarget !== null) focusInControls.current = false;
        }}
      >
        <div className="domain-actions">
          {isAdmin && checkable ? (
            <CheckNow domain={domain} readAt={answer.readAt} onChecked={onRefresh} />
          ) : null}
          <Refresh answer={answer} onRefresh={onRefresh} what="sending domain" />
        </div>
        <NextStep domain={domain} isAdmin={isAdmin} onAddedAgain={onReload} />
        {domain.records.length > 0 ? <Records domain={domain} /> : null}
        <Details domain={domain} />
        {/* Kept while the domain is being removed, so what the removal said stays, with the focus. */}
        {isAdmin && runtime ? <Remove domain={domain} onRemoving={onRefresh} /> : null}
      </div>
    </>
  );
}

function Step({ step }: { step: StepState }) {
  return <Status tone={step.tone}>{step.words}</Status>;
}

/** What to do now, in the one panel while the domain waits on the person; otherwise one sentence. */
function NextStep({
  domain,
  isAdmin,
  onAddedAgain,
}: {
  domain: SendingDomainDetail;
  isAdmin: boolean;
  onAddedAgain: () => void;
}) {
  const expires = domain.expiresAt === null ? null : formatDateTime(domain.expiresAt);
  const panel = (text: ReactNode) => (
    <Panel title="What to do now">
      <p>{text}</p>
    </Panel>
  );
  if (domain.managedBy === "operator") {
    return (
      <p>
        Set up by your installation’s operator, who also removes it. It has no records to publish
        here.
      </p>
    );
  }
  switch (domain.status) {
    case "pending_ownership":
      if (domain.waitingReason === "no_plan") {
        return panel(
          <>
            Your TXT record was found. The domain is set up at the next check once your organization
            has a plan, under <Link to="/billing">Billing</Link>. Get one by{" "}
            {expires ?? "its deadline"}, or the domain expires.
          </>,
        );
      }
      if (domain.waitingReason === "domain_limit") {
        return panel(
          `Your TXT record was found, but this workspace is at its limit on sending domains. The domain is set up at the next check once there is room: when one of its domains being set up is verified, or, at the limit on all its domains, when one is removed, expires, or fails. That must happen by ${expires ?? "its deadline"}, or the domain expires.`,
        );
      }
      if (domain.waitingReason === "sending_held") {
        return (
          <p>
            Your TXT record was found. The domain is set up at the next check once your
            installation’s operator releases this account’s sending; if not by then, it expires on
            its deadline.
          </p>
        );
      }
      return panel(
        `Publish the TXT record below at your DNS host. We check for it about every 15 minutes, or now with Check now. It must be seen by ${expires ?? "its deadline"}, or the domain expires.`,
      );
    case "provisioning":
      return (
        <p>
          Ownership is proven. The email provider is setting the domain up; its DKIM and bounce
          domain records show here within minutes.
        </p>
      );
    case "pending_dns":
      return panel(
        `Publish the DKIM and bounce domain records below. The email provider verifies them, often within an hour. It must verify them by ${expires ?? "its deadline"}, or the domain expires. DMARC is recommended, not required.`,
      );
    case "verified":
      return domain.dnsWarningSince === null ? (
        <p>
          Verified: workflows can send from any address at{" "}
          <AuthorText mono>{domain.domain}</AuthorText>.
        </p>
      ) : (
        panel(
          `Since ${formatDateTime(domain.dnsWarningSince)}, our daily check finds a record below missing, changed, or proxied. Sending from this domain continues. Fix the records below; the next daily check clears this warning.`,
        )
      );
    case "removing": {
      const why = removalWords(domain.removalReason);
      return (
        <p>{`Being removed${why === null ? "" : ` (${why})`}. It stops sending within minutes.`}</p>
      );
    }
    case "expired":
      return (
        <AddAgain domain={domain} isAdmin={isAdmin} onAdded={onAddedAgain}>
          Not verified in time. Add it again to start over with new records.
        </AddAgain>
      );
    case "failed":
      if (domain.failureReason === "domain_in_use") {
        const contact = contactLink();
        return (
          <p>
            Another workspace, or a parent domain of it, is set up already. If the domain is yours,
            contact your installation’s operator.
            {contact === null ? null : (
              <>
                {" "}
                <WebLink href={contact.href} web={contact.web}>
                  Contact support
                </WebLink>
              </>
            )}
          </p>
        );
      }
      return (
        <AddAgain domain={domain} isAdmin={isAdmin} onAdded={onAddedAgain}>
          {`Failed (${failureWords(domain.failureReason)}). Add it again to start over with new records.`}
        </AddAgain>
      );
  }
}

/** A sentence, and for an admin Add again, which starts the domain over with new records. */
function AddAgain({
  domain,
  isAdmin,
  onAdded,
  children,
}: {
  domain: SendingDomainDetail;
  isAdmin: boolean;
  onAdded: () => void;
  children: ReactNode;
}) {
  const workspace = useCurrentWorkspace();
  const client = useSendingDomainsClient();
  const navigate = useNavigate();
  const reread = useRereadAfterRefusal();
  const mounted = useMounted();
  const { focusAfterRender } = useFocusAfterRender();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<WriteRefusal | null>(null);

  async function addAgain() {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      const added = await client.addSendingDomain(workspace.id, domain.domain);
      if (!mounted()) return;
      if (added.id === domain.id) {
        // The domain starts over in place: this button goes, so the focus goes to the title.
        focusAfterRender(PAGE_TITLE);
        onAdded();
      } else void navigate(sendingDomainPath(added.id));
    } catch (error) {
      setRefusal(writeRefusal("add", error));
      reread(error, rewriteText(setRefusal));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-tight">
      <p>{children}</p>
      {isAdmin ? (
        <p>
          <Button aria-disabled={busy} onClick={() => void addAgain()}>
            {busy ? "Adding…" : "Add again"}
          </Button>
        </p>
      ) : null}
      {refusal === null ? null : <RefusalAlert refusal={refusal} />}
    </div>
  );
}

/** What Check now says when the answer is that there is no DNS check to bring forward. */
const NOTHING_TO_CHECK: Partial<Record<SendingDomainDetail["status"], string>> = {
  provisioning:
    "Nothing to check now: the domain is being set up with the email provider, and its records are checked once that is done.",
  pending_dns:
    "Nothing to check now: the email provider checks this domain's records on its own schedule.",
  verified: "Nothing to check now: a verified domain's records are checked daily.",
};
/** For a status the answer and the read disagree on: the domain changed in between. */
const NOTHING_TO_CHECK_NOW = "Nothing to check now: this domain's checks keep their schedule.";

/**
 * Asks for a check now, then reads the domain again for its result; at most once a minute. Says
 * so when the answer is that there was no DNS check to bring forward.
 */
function CheckNow({
  domain,
  readAt,
  onChecked,
}: {
  domain: SendingDomainDetail;
  /** When the domain on screen was read, to tell a read after the check from the one before. */
  readAt: number;
  onChecked: () => void;
}) {
  const workspace = useCurrentWorkspace();
  const client = useSendingDomainsClient();
  const reread = useRereadAfterRefusal();
  const [asking, setAsking] = useState(false);
  const [checking, setChecking] = useState(false);
  // The domain's status when the answer said no DNS check could be brought forward: the line holds
  // while the domain on screen is still in it.
  const [onSchedule, setOnSchedule] = useState<SendingDomainDetail["status"] | null>(null);
  // When the answer was that the last check ran within the minute: from when Check now queues one.
  const [recentUntil, setRecentUntil] = useState<number | null>(null);
  const [refusal, setRefusal] = useState<WriteRefusal | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // The last check when Check now was pressed, and the read on screen when the page read again.
  const [reading, setReading] = useState<{
    last: number | null;
    status: SendingDomainDetail["status"];
    readAt: number;
  } | null>(null);
  const before = useRef<{ last: number | null; status: SendingDomainDetail["status"] } | null>(
    null,
  );
  const latestReadAt = useRef(readAt);
  latestReadAt.current = readAt;
  const last = domain.lastCheckedAt;
  const again = last === null ? null : last + CHECK_INTERVAL_MS;
  // The server's clock sets the last check and the browser's the time now: a hold longer than a
  // minute is the clocks', not the API's, so the button is not held for it.
  const held = again !== null && now < again && again - now <= CHECK_INTERVAL_MS;

  // Renders again when the minute is up, so Check now works again then.
  useEffect(() => {
    setNow(Date.now());
    if (again === null) return;
    const wait = again - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [again]);

  // The check runs after the answer: the domain is read again once it has had time to.
  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(() => {
      setChecking(false);
      if (before.current !== null) setReading({ ...before.current, readAt: latestReadAt.current });
      onChecked();
    }, RESULT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [checking, onChecked]);
  // The API takes a check and runs it soon after: a read again that still shows the last check
  // before it came too early.
  const unfinished =
    reading !== null &&
    readAt > reading.readAt &&
    domain.lastCheckedAt === reading.last &&
    // A claim clears lastCheckedAt: a new status says the check ran.
    domain.status === reading.status;

  async function check() {
    if (asking || checking || held) return;
    setAsking(true);
    setRefusal(null);
    setReading(null);
    setOnSchedule(null);
    setRecentUntil(null);
    before.current = { last: domain.lastCheckedAt, status: domain.status };
    try {
      const { check } = await client.verifySendingDomain(workspace.id, domain.id);
      if (check.outcome === "queued") setChecking(true);
      else {
        // Nothing runs after the answer: the domain on screen may still be older than it.
        setOnSchedule(check.outcome === "on_schedule" ? domain.status : null);
        setRecentUntil(check.outcome === "checked_recently" ? check.nextAllowedAt : null);
        onChecked();
      }
    } catch (error) {
      setRefusal(writeRefusal("check", error));
      reread(error, rewriteText(setRefusal));
      // Refused for what the domain is now (being removed in another tab, say): show it as it is.
      if (wasAnswered(error)) onChecked();
    } finally {
      setAsking(false);
    }
  }

  let line = "";
  if (asking || checking) {
    line = `Checking ${domain.domain}. The result shows here in a few seconds.`;
  } else if (onSchedule !== null && onSchedule === domain.status) {
    line = NOTHING_TO_CHECK[domain.status] ?? NOTHING_TO_CHECK_NOW;
  } else if (unfinished) {
    line = "The check has not finished yet. Refresh in a minute for its result.";
  } else if (held && last !== null && again !== null) {
    line = `Checked at ${formatTime(last)}. A check runs at most once a minute: Check now works again at ${formatTime(again)}.`;
  } else if (recentUntil !== null) {
    // The browser's clock keeps the button free; the API's answer says why nothing was queued.
    line = `A check ran less than a minute ago, so its result is the one shown. A check runs at most once a minute: Check now works again at ${formatTime(recentUntil)}.`;
  }
  return (
    <>
      <Button
        // Not `disabled`: a disabled button would drop the focus while it waits.
        aria-disabled={asking || checking || held}
        onClick={() => void check()}
      >
        Check now
      </Button>
      <p className="muted check-line" role="status">
        {line}
      </p>
      {refusal === null ? null : <RefusalAlert refusal={refusal} />}
    </>
  );
}

function Records({ domain }: { domain: SendingDomainDetail }) {
  return (
    <Section title="DNS records">
      <p className="prose-width">{HOST_RELATIVE(domain.domain)}</p>
      <p className="prose-width">{DNS_ONLY}</p>
      {RECORD_GROUPS.map((group) => {
        const records = recordsOf(domain, group);
        if (records.length === 0) return null;
        const mx = records.some((r) => r.type === "MX");
        return (
          <div className="record-group" key={group.key}>
            <h3>{group.title}</h3>
            <Table
              caption={group.title}
              columns={
                mx
                  ? ["Type", "Host", "Value", "Priority", "State"]
                  : ["Type", "Host", "Value", "State"]
              }
              rowKeys={records.map((r) => `${r.purpose} ${r.name} ${r.value}`)}
              stackWhenNarrow
              empty={null}
              rows={records.map((r) => recordRow(r, mx))}
            />
          </div>
        );
      })}
    </Section>
  );
}

function recordRow(record: DnsRecord, mx: boolean): ReactNode[] {
  const cells: ReactNode[] = [
    <span className="mono">{record.type}</span>,
    <span className="cell-lines record-host">
      <span className="record-copy">
        <code className="record-value">{record.host}</code>
        <CopyButton text={record.host} name={`Copy host ${record.host}`} />
      </span>
      <span className="muted record-full-name">
        Full name <code className="record-value">{record.name}</code>
      </span>
    </span>,
    <span className="record-copy">
      <code className="record-value">{record.value}</code>
      <CopyButton text={record.value} name={`Copy value of ${record.type} ${record.host}`} />
    </span>,
  ];
  if (mx) {
    cells.push(
      record.priority === null ? (
        <span className="muted">None</span>
      ) : (
        <span className="numeric">{record.priority}</span>
      ),
    );
  }
  cells.push(
    <span className="cell-lines record-state">
      <Status tone={recordStateTone(record.state)}>{recordStateWords(record.state)}</Status>
      {record.advice === null ? null : <span className="muted">{record.advice}</span>}
    </span>,
  );
  return cells;
}

function Details({ domain }: { domain: SendingDomainDetail }) {
  return (
    <Section title="Details">
      <ul className="summary-list" aria-label="Details">
        {domain.mailFromDomain === null ? null : (
          <SummaryItem label="Bounce domain">
            <span className="mono">{domain.mailFromDomain}</span>
          </SummaryItem>
        )}
        {domain.verifiedAt === null ? null : (
          <SummaryItem label="Verified">
            <span className="numeric">{formatDateTime(domain.verifiedAt)}</span>
          </SummaryItem>
        )}
        {domain.expiresAt === null ? null : (
          <SummaryItem label="Expires">
            <span className="numeric">{formatDateTime(domain.expiresAt)}</span>
          </SummaryItem>
        )}
        <SummaryItem label="Set up by">
          {domain.managedBy === "runtime" ? "This workspace" : "The installation’s operator"}
        </SummaryItem>
        <SummaryItem label="ID">
          <span className="mono">{domain.id}</span>
        </SummaryItem>
      </ul>
    </Section>
  );
}

function Remove({ domain, onRemoving }: { domain: SendingDomainDetail; onRemoving: () => void }) {
  const workspace = useCurrentWorkspace();
  const client = useSendingDomainsClient();
  const navigate = useNavigate();
  const reread = useRereadAfterRefusal();
  const mounted = useMounted();
  const { control, focusAfterRender } = useFocusAfterRender();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<WriteRefusal | null>(null);
  const [inUse, setInUse] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  /**
   * Whether the workspace's list no longer has the domain. A not_found from remove is the domain's
   * own only if the workspace still answers: it is also the answer when the user left it.
   */
  async function goneFromList(): Promise<boolean> {
    try {
      const listed = await client.listSendingDomains(workspace.id);
      return !listed.some((d) => d.id === domain.id);
    } catch {
      return false;
    }
  }

  function gone() {
    const state: RemovedNotice = { removed: domain.domain };
    void navigate(SENDING_DOMAINS_PATH, { state });
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    setInUse(null);
    try {
      const removal = await client.removeSendingDomain(workspace.id, domain.id);
      if (!mounted()) return;
      if (removal.outcome === "deleted") {
        gone();
        return;
      }
      setConfirming(false);
      focusAfterRender("notice");
      setNotice(
        `Removing ${domain.domain}. It stops sending within minutes, and is gone once the email provider has deleted it.`,
      );
      onRemoving();
    } catch (error) {
      if (!mounted()) return;
      const answered = wasAnswered(error) ? refusalOf(error) : null;
      if (answered?.code === "domain_in_use_by_sends") {
        setInUse(answered.message);
      } else if (answered?.code === "not_found" && (await goneFromList())) {
        // Removed already, by another page or an assistant: what the user asked for is done.
        if (mounted()) gone();
      } else {
        setRefusal(writeRefusal("remove", error));
        reread(error, rewriteText(setRefusal));
        // The outcome is unknown: the domain as it is now says whether it went. A busy server
        // rolled back only the step it was on, which may follow the removal's first.
        if (answered === null || answered.code === "temporarily_unavailable") onRemoving();
      }
    } finally {
      setBusy(false);
    }
  }

  // A domain already being removed has nothing to remove, unless this removal just said so.
  if (domain.status === "removing" && notice === "") return null;
  return (
    <Section title="Remove domain">
      <p className="muted">Removing a domain stops every workflow sending from it.</p>
      {domain.status === "removing" ? null : confirming ? (
        <div className="stack-tight">
          <p>
            Remove <AuthorText mono>{domain.domain}</AuthorText>? Workflows can no longer send from
            it: a verified domain stops being verified at once. This cannot be undone.
          </p>
          <div className="form-actions">
            <Button
              variant="danger"
              ref={control("confirm")}
              aria-disabled={busy}
              onClick={() => void remove()}
            >
              {busy ? "Removing…" : "Confirm remove"}
            </Button>
            <Button
              onClick={() => {
                setConfirming(false);
                focusAfterRender("remove");
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <p>
          <Button
            variant="danger"
            ref={control("remove")}
            onClick={() => {
              setConfirming(true);
              setInUse(null);
              setRefusal(null);
              focusAfterRender("confirm");
            }}
          >
            Remove domain
          </Button>
        </p>
      )}
      {inUse === null ? null : <InUseAlert message={inUse} />}
      {refusal === null ? null : <RefusalAlert refusal={refusal} />}
      <p className="notice" role="status" tabIndex={-1} ref={control("notice")}>
        {notice}
      </p>
    </Section>
  );
}

/** A removal refused while the domain still sends: what to do, then the API's own details. */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function InUseAlert({ message }: { message: string }) {
  return (
    <div className="form-error" role="alert">
      {/* The API's message starts lower case, to follow a colon: here it starts a sentence. */}
      <p>{`Not removed. ${capitalized(sentence(message))}.`}</p>
      <p>
        The dashboard has no pause button yet: ask your AI assistant, or use the API, to pause those
        workflows or the project&apos;s sending, or make a new version live that sends from another
        verified domain. Then remove the domain again.
      </p>
      <p className="muted">
        Error code <span className="mono">domain_in_use_by_sends</span>
      </p>
    </div>
  );
}
