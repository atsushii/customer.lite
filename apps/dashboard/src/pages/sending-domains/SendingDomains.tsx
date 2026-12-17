// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { docsUrl } from "../../help-links";
import { refusalOf, wasAnswered } from "../../project/project-client";
import { readRefusal } from "../../project/refusals";
import { useSendingDomainsClient } from "../../sending-domains/context";
import type { SendingDomain } from "../../sending-domains/sending-domains-client";
import { useSendingDomainsRead } from "../../sending-domains/use-sending-domains-read";
import { hasDnsWarning } from "../../sending-domains/words";
import { Button } from "../../ui/Button";
import { formatDate } from "../../ui/format";
import { PageHeader } from "../../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { Table } from "../../ui/Table";
import { useFocusAfterRender } from "../../ui/use-focus-after-render";
import { useMounted } from "../../ui/use-mounted";
import { WebLink } from "../../ui/WebLink";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { IssueList } from "../../workflows/fields";
import { LastChecked, StatusWords } from "./DomainStatus";
import { sendingDomainPath, type RemovedNotice } from "./paths";
import { RefusalAlert } from "./RefusalAlert";
import { ADMINS_ONLY, rewriteText, writeRefusal, type WriteRefusal } from "./refusals";

// Sending domains (DESIGN.md): the workspace's own domains to send from (ADR 0039), which any
// member reads and an admin adds. A domain's records, its check and its removal are on its page.

const WHY =
  "A workflow sends email only from a verified domain of this workspace: until the domain of its From address is verified, making the workflow live is refused with sender_not_verified.";

export function SendingDomains() {
  const workspace = useCurrentWorkspace();
  const isAdmin = workspace.role === "admin";
  const { state, reload } = useSendingDomainsRead("sending-domains", (client, id) =>
    client.listSendingDomains(id),
  );
  const [adding, setAdding] = useState(false);
  const { control, focusAfterRender } = useFocusAfterRender();
  const location = useLocation();
  const navigate = useNavigate();
  // Said once: the history entry forgets it, so a reload or Back does not say it again.
  const [notice] = useState(() => (location.state as RemovedNotice | null)?.removed ?? null);
  useEffect(() => {
    if (location.state !== null) void navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);
  const docs = docsUrl("concepts/sending/#verified-sending-domains");

  function close() {
    setAdding(false);
    focusAfterRender("add");
  }

  const addButton = (primary: boolean) => (
    <Button
      ref={control("add")}
      variant={primary ? "primary" : "default"}
      onClick={() => setAdding(true)}
    >
      Add domain
    </Button>
  );

  let body;
  if (state.status === "loading") {
    body = <LoadingState label="Loading the sending domains" />;
  } else if (state.status === "error") {
    body = (
      <ErrorState title="Could not read the sending domains" onRetry={reload}>
        {readRefusal(state.code)}
      </ErrorState>
    );
  } else if (state.data.length === 0) {
    body =
      isAdmin && adding ? null : (
        <EmptyState title="No sending domains yet" action={isAdmin ? addButton(true) : undefined}>
          {WHY}{" "}
          {isAdmin
            ? "Add the domain you send from, then publish the DNS records it shows."
            : "Ask an admin of this workspace to add one."}
        </EmptyState>
      );
  } else {
    body = <DomainTable domains={state.data} />;
  }
  const listed = state.status === "ready" && state.data.length > 0;

  return (
    <>
      <PageHeader
        title="Sending domains"
        description={
          <>
            The domains your workflows send email from. A workflow sends only from a verified domain
            of this workspace.
            {docs === null ? null : (
              <>
                {" "}
                <WebLink href={docs}>How sending domains work</WebLink>
              </>
            )}
          </>
        }
        actions={isAdmin && listed && !adding ? addButton(true) : undefined}
      />
      {isAdmin ? null : <p className="muted">{ADMINS_ONLY}</p>}
      {notice === null ? null : <p role="status" className="notice">{`Removed ${notice}.`}</p>}
      {isAdmin && adding ? <AddDomainForm onCancel={close} onUnanswered={reload} /> : null}
      {body}
    </>
  );
}

function DomainTable({ domains }: { domains: SendingDomain[] }) {
  return (
    <Table
      caption="Sending domains"
      columns={["Domain", "Status", "Last checked"]}
      rowKeys={domains.map((d) => d.id)}
      stackWhenNarrow
      empty={null}
      rows={domains.map((d) => [
        <Link className="mono" to={sendingDomainPath(d.id)}>
          {d.domain}
        </Link>,
        <DomainStatus domain={d} />,
        <LastChecked at={d.lastCheckedAt} />,
      ])}
    />
  );
}

/** A domain's status: its mark and plain words, the API's word, and what else the list should say. */
function DomainStatus({ domain }: { domain: SendingDomain }) {
  return (
    <span className="cell-lines domain-status">
      <span>
        <StatusWords domain={domain} />
      </span>
      {hasDnsWarning(domain) ? (
        <span className="danger-text">{`A record needs attention since ${formatDate(domain.dnsWarningSince)}. Sending continues.`}</span>
      ) : null}
      {domain.managedBy === "operator" ? (
        <span className="muted">Set up by your installation’s operator</span>
      ) : null}
    </span>
  );
}

function AddDomainForm({
  onCancel,
  onUnanswered,
}: {
  onCancel: () => void;
  /** Reads the list again after an add with no answer, which may have added the domain. */
  onUnanswered: () => void;
}) {
  const workspace = useCurrentWorkspace();
  const client = useSendingDomainsClient();
  const navigate = useNavigate();
  const reread = useRereadAfterRefusal();
  const mounted = useMounted();
  const headingId = useId();
  const fieldId = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<WriteRefusal | null>(null);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const field = useRef<HTMLInputElement>(null);
  // The form opens on a press of Add domain, so its one field takes the focus at once.
  useEffect(() => field.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    setIssues([]);
    try {
      const added = await client.addSendingDomain(workspace.id, value);
      if (mounted()) void navigate(sendingDomainPath(added.id));
    } catch (error) {
      const answered = refusalOf(error);
      if (answered?.code === "validation_error" && answered.issues?.length) {
        setIssues(answered.issues);
      } else {
        setRefusal(writeRefusal("add", error));
        reread(error, rewriteText(setRefusal));
        if (!wasAnswered(error)) onUnanswered();
      }
      setBusy(false);
    }
  }

  const hintId = `${fieldId}-hint`;
  const issuesId = `${fieldId}-issues`;
  return (
    <section className="section add-domain" aria-labelledby={headingId}>
      <h2 id={headingId}>Add a sending domain</h2>
      <form className="stack" aria-labelledby={headingId} aria-busy={busy} onSubmit={submit}>
        <div className="field">
          <label htmlFor={fieldId}>Domain</label>
          <input
            id={fieldId}
            className="input input-mono"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            ref={field}
            value={value}
            aria-invalid={issues.length > 0 ? true : undefined}
            aria-describedby={issues.length > 0 ? `${issuesId} ${hintId}` : hintId}
            onChange={(event) => setValue(event.target.value)}
          />
          <IssueList issues={issues} id={issuesId} />
          <p className="field-hint" id={hintId}>
            Such as example.com. An address (jane@example.com) or a URL
            (https://example.com/pricing) is reduced to its domain. A subdomain such as
            mail.example.com is a domain of its own.
          </p>
        </div>
        {refusal === null ? null : <RefusalAlert refusal={refusal} />}
        <div className="form-actions">
          <Button type="submit" variant="primary" aria-disabled={busy}>
            {busy ? "Adding…" : "Add domain"}
          </Button>
          <Button onClick={onCancel}>Cancel</Button>
        </div>
      </form>
    </section>
  );
}
