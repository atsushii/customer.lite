// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, useState, type Ref } from "react";
import { Link } from "react-router";
import { NoProject } from "../../project/NoProject";
import {
  refusalOf,
  type ProjectClient,
  type WebhookEndpoint,
  type WebhookEndpointWithSecret,
  type WebhookTestResult,
  wasAnswered,
} from "../../project/project-client";
import { useProjectClient, useProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { CopyableText } from "../../ui/CopyableText";
import { formatDate, formatDateTime } from "../../ui/format";
import { PageHeader, Panel } from "../../ui/layout";
import { Status, type StatusTone } from "../../ui/Status";
import { Table } from "../../ui/Table";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { PAGE_TITLE, useFocusAfterRender } from "../../ui/use-focus-after-render";
import { eventTypesInWords } from "../../webhooks/event-types";
import {
  DELIVERY_RECORD_MINUTES,
  MAX_ENDPOINTS,
  RECENT_DELIVERY_DAYS,
  SECRET_OVERLAP_HOURS,
  TEST_INTERVAL_SECONDS,
} from "../../webhooks/limits";
import { atLineStart, outcomeInWords, STATUS_WORDS } from "../../webhooks/outcome";
import { testResultInWords } from "../../webhooks/test-result";
import type { Issue } from "../../workflows/definition";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { INTEGRATIONS_PATH } from "../integrations/paths";
import { changesFrom, EndpointForm, type EndpointSettings } from "./EndpointForm";
import { ReceivingEvents } from "./ReceivingEvents";
import { useTestHold } from "./use-test-hold";
import {
  createRefusal,
  deleteRefusal,
  refusedWith,
  rotateRefusal,
  testRefusal,
  updateRefusal,
} from "./refusals";

// A project's webhook endpoints (ADR 0059): where its message events are posted. Every
// webhookEndpoints action needs an admin, listing included, because a URL can hold a credential.

const TITLE = "Webhooks";

// The API's status as marks: green for delivering, as green means delivered; a ring for
// nothing recent, which is not a fault; the danger dot for failing.
// A disabled endpoint delivers nothing, so its Active is not green; a status the dashboard does
// not know yet is neutral.
const STATUS_TONES: Readonly<Record<WebhookEndpoint["status"], StatusTone>> = {
  active: "success",
  no_recent_events: "hollow",
  failing: "danger",
};
const statusTone = (status: WebhookEndpoint["status"]): StatusTone =>
  STATUS_TONES[status] ?? "hollow";

const readEndpoints = (client: ProjectClient, projectId: string) =>
  client.listWebhookEndpoints(projectId);

export function Webhooks() {
  const workspace = useCurrentWorkspace();
  return workspace.role === "admin" ? (
    <AdminWebhooks />
  ) : (
    <>
      <PageHeader title={TITLE} />
      <p className="muted">
        {`Only admins of ${workspace.name} can see and manage its webhook endpoints, because an endpoint's URL can hold a credential.`}
      </p>
    </>
  );
}

/** The secret on screen, of the endpoint it belongs to, and whether a rotation made it. */
interface ShownSecret {
  answer: WebhookEndpointWithSecret;
  rotated: boolean;
  /** The control that takes the focus back on Done. */
  returnTo: string;
}

/** A test's answer on screen, by endpoint ID, so it shows the endpoint as the list has it now. */
interface ShownTest {
  endpointId: string;
  result: WebhookTestResult;
}

type Form = { mode: "create" } | { mode: "edit"; endpoint: WebhookEndpoint };
/** A change the page made, by endpoint ID, so it applies the same over any list. */
type Change = { kind: "put"; endpoint: WebhookEndpoint } | { kind: "remove"; id: string };

function applyChange(list: WebhookEndpoint[], change: Change): WebhookEndpoint[] {
  if (change.kind === "remove") return list.filter((e) => e.id !== change.id);
  const put = change.endpoint;
  return list.some((e) => e.id === put.id)
    ? list.map((e) => (e.id === put.id ? put : e))
    : [...list, put];
}

function AdminWebhooks() {
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  const { state, reload, refresh } = useProjectRead("webhook-endpoints", readEndpoints);
  // The page's own changes, applied over the latest read until a read that started after them.
  // Each applies by ID, so writes that answer in any order agree.
  const [changes, setChanges] = useState<readonly { at: number; change: Change }[]>([]);
  const [notice, setNotice] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formRefusal, setFormRefusal] = useState<string | null>(null);
  const [issues, setIssues] = useState<readonly Issue[]>([]);
  // The secret just created or rotated: held in this page's state only, never stored, and gone
  // on Done or when the page closes.
  const [secret, setSecret] = useState<ShownSecret | null>(null);
  const [confirming, setConfirming] = useState<{ id: string; action: "delete" | "rotate" } | null>(
    null,
  );
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // A create or rotate on its way: its secret is shown when it answers, so no other may start.
  const [minting, setMinting] = useState(false);
  // A retry of a create whose answer was lost sends the same key, so it creates no second one.
  // The key belongs to one form and its settings: a new form, or changed settings, start anew.
  const attempt = useRef<{ key: string; settings: string } | null>(null);
  const [test, setTest] = useState<ShownTest | null>(null);
  const testHold = useTestHold();
  // The latest test's answer in one line, for a screen reader whose focus is elsewhere.
  const [testSaid, setTestSaid] = useState("");
  const { control, focusAfterRender } = useFocusAfterRender();

  const ready = state.status === "ready" ? state : null;
  const endpoints =
    ready === null
      ? []
      : changes
          .filter(({ at }) => at >= ready.startedAt)
          .reduce((list, { change }) => applyChange(list, change), ready.data);
  const atLimit = endpoints.length >= MAX_ENDPOINTS;
  // One secret at a time: nothing that makes another starts while one is shown or on its way.
  const secretBusy = secret !== null || minting;
  const addDisabled = form !== null || secretBusy || atLimit;
  // No rotation while a form is open either: a create would replace its secret, and a save on
  // the same endpoint could answer after it with the old ending.
  const rotateDisabled = form !== null || secretBusy;
  // An endpoint deleted or no longer listed takes its test's answer with it.
  const tested =
    test === null ? undefined : endpoints.find((endpoint) => endpoint.id === test.endpointId);

  function update(change: Change) {
    // The changes a later read already holds are dropped, so the list does not grow.
    const since = ready?.startedAt ?? 0;
    setChanges((earlier) => [
      ...earlier.filter(({ at }) => at >= since),
      { at: Date.now(), change },
    ]);
  }

  function report(message: string) {
    setRefusal(null);
    setNotice(message);
  }

  function refused(message: string, caught: unknown) {
    setNotice("");
    setRefusal(message);
    reread(caught, setRefusal);
  }

  function setRowBusy(id: string, on: boolean) {
    setBusy((ids) => {
      const next = new Set(ids);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function openForm(next: Form) {
    attempt.current = null;
    setConfirming(null);
    setForm(next);
    setIssues([]);
    setFormRefusal(null);
    setNotice("");
    focusAfterRender("form-heading");
  }

  function closeForm() {
    const returnTo = form?.mode === "edit" ? `edit:${form.endpoint.id}` : "add";
    attempt.current = null;
    setForm(null);
    setIssues([]);
    setFormRefusal(null);
    focusAfterRender(returnTo);
  }

  function formRefused(message: string, caught: unknown) {
    setFormRefusal(message);
    setIssues(refusalOf(caught)?.issues ?? []);
    reread(caught, setFormRefusal);
  }

  async function create(projectId: string, settings: EndpointSettings) {
    const fingerprint = JSON.stringify(settings);
    if (attempt.current?.settings !== fingerprint) {
      attempt.current = { key: crypto.randomUUID(), settings: fingerprint };
    }
    setFormBusy(true);
    setMinting(true);
    setFormRefusal(null);
    try {
      const answer = await client.createWebhookEndpoint(projectId, {
        name: settings.name,
        url: settings.url,
        eventTypes: settings.eventTypes,
        frequency: settings.frequency,
        idempotencyKey: attempt.current.key,
      });
      attempt.current = null;
      update({ kind: "put", endpoint: answer.endpoint });
      setForm(null);
      setSecret({ answer, rotated: false, returnTo: "add" });
      focusAfterRender("copy");
      report(`Created ${answer.endpoint.name}.`);
    } catch (caught) {
      if (wasAnswered(caught)) attempt.current = null;
      if (refusedWith(caught, "conflict")) {
        // An earlier try made it: the form's work is done, and another click would make a second.
        setForm(null);
        setIssues([]);
        setFormRefusal(null);
        refused(createRefusal(caught), caught);
        focusAfterRender(PAGE_TITLE);
        refresh();
      } else {
        formRefused(createRefusal(caught), caught);
      }
    } finally {
      setFormBusy(false);
      setMinting(false);
    }
  }

  async function save(projectId: string, endpoint: WebhookEndpoint, settings: EndpointSettings) {
    setFormBusy(true);
    setFormRefusal(null);
    try {
      const saved = await client.updateWebhookEndpoint(
        projectId,
        endpoint.id,
        changesFrom(endpoint, settings),
      );
      update({ kind: "put", endpoint: saved });
      setForm(null);
      focusAfterRender(`edit:${saved.id}`);
      report(`Saved ${saved.name}.`);
    } catch (caught) {
      formRefused(updateRefusal(caught), caught);
      // The change may have been made, or the endpoint may be gone: read what the server has.
      if (!refusedWith(caught, "validation_error")) refresh();
    } finally {
      setFormBusy(false);
    }
  }

  async function remove(projectId: string, endpoint: WebhookEndpoint) {
    setRowBusy(endpoint.id, true);
    try {
      await client.deleteWebhookEndpoint(projectId, endpoint.id);
      update({ kind: "remove", id: endpoint.id });
      setForm((open) => (open?.mode === "edit" && open.endpoint.id === endpoint.id ? null : open));
      setSecret((shown) => (shown?.answer.endpoint.id === endpoint.id ? null : shown));
      setConfirming(null);
      focusAfterRender(PAGE_TITLE);
      report(`Deleted ${endpoint.name}.`);
    } catch (caught) {
      refused(deleteRefusal(caught), caught);
      // A delete with no answer may have been made: show whether the endpoint is still there.
      if (!wasAnswered(caught) || refusedWith(caught, "not_found")) refresh();
    } finally {
      setRowBusy(endpoint.id, false);
    }
  }

  async function rotate(projectId: string, endpoint: WebhookEndpoint) {
    setRowBusy(endpoint.id, true);
    setMinting(true);
    try {
      const answer = await client.rotateWebhookEndpointSecret(projectId, endpoint.id);
      update({ kind: "put", endpoint: answer.endpoint });
      setConfirming(null);
      setSecret({ answer, rotated: true, returnTo: `rotate:${endpoint.id}` });
      focusAfterRender("copy");
      report(`Rotated the secret of ${endpoint.name}.`);
    } catch (caught) {
      refused(rotateRefusal(caught, endpoint.signing.last4), caught);
      // A rotation with no answer may have been made: show the secret's ending as it is now.
      if (!wasAnswered(caught) || refusedWith(caught, "not_found")) refresh();
    } finally {
      setRowBusy(endpoint.id, false);
      setMinting(false);
    }
  }

  async function sendTest(projectId: string, endpoint: WebhookEndpoint) {
    await testHold.hold(async () => {
      // Only the latest test is shown, and the status line reads each answer, even a repeated one.
      setTest(null);
      setTestSaid("");
      try {
        const result = await client.testWebhookEndpoint(projectId, endpoint.id);
        setTest({ endpointId: endpoint.id, result });
        setRefusal(null);
        setTestSaid(
          `Test of ${endpoint.name}: ${testResultInWords(result, endpoint).accepted ? "Accepted" : "Failed"}: ${outcomeInWords(result.status, result.errorClass)}`,
        );
        // Only from where the test was sent, or from nowhere: a user who moved on keeps their
        // place, and hears the answer from the status line.
        const focused = document.activeElement;
        if (
          focused === null ||
          focused === document.body ||
          focused.hasAttribute("data-send-test")
        ) {
          focusAfterRender("test-heading");
        }
      } catch (caught) {
        refused(testRefusal(caught), caught);
        if (refusedWith(caught, "not_found")) refresh();
      }
    });
  }

  function testDone() {
    const returnTo = test === null ? PAGE_TITLE : `test:${test.endpointId}`;
    setTest(null);
    focusAfterRender(returnTo);
  }

  function done() {
    const returnTo = secret?.returnTo ?? "add";
    setSecret(null);
    focusAfterRender(returnTo);
  }

  function actions(endpoint: WebhookEndpoint, projectId: string) {
    const rowBusy = busy.has(endpoint.id);
    if (confirming?.id === endpoint.id) {
      const deleting = confirming.action === "delete";
      const back = `${confirming.action}:${endpoint.id}`;
      return (
        <span className="row-confirm">
          <span>
            {deleting
              ? "Delete this endpoint? Nothing more is sent to it, its pending events included. This cannot be undone."
              : `Give it a new secret? The current one keeps signing for ${SECRET_OVERLAP_HOURS} hours.`}
          </span>
          <Button
            ref={control(`confirm:${endpoint.id}`)}
            size="small"
            variant={deleting ? "danger" : "default"}
            disabled={rowBusy || (!deleting && rotateDisabled)}
            onClick={() =>
              void (deleting ? remove(projectId, endpoint) : rotate(projectId, endpoint))
            }
          >
            {deleting ? "Confirm delete" : "Confirm rotate"}
          </Button>
          <Button
            size="small"
            disabled={rowBusy}
            onClick={() => {
              focusAfterRender(back);
              setConfirming(null);
            }}
          >
            Cancel
          </Button>
        </span>
      );
    }
    const ask = (action: "delete" | "rotate") => {
      focusAfterRender(`confirm:${endpoint.id}`);
      setConfirming({ id: endpoint.id, action });
    };
    return (
      <span className="row-actions">
        <Button
          ref={control(`edit:${endpoint.id}`)}
          size="small"
          aria-label={`Edit ${endpoint.name}`}
          disabled={rowBusy || form !== null}
          onClick={() => openForm({ mode: "edit", endpoint })}
        >
          Edit
        </Button>
        <Button
          ref={control(`rotate:${endpoint.id}`)}
          size="small"
          aria-label={`Rotate the secret of ${endpoint.name}`}
          disabled={rowBusy || rotateDisabled}
          onClick={() => ask("rotate")}
        >
          Rotate secret
        </Button>
        <Button
          ref={control(`delete:${endpoint.id}`)}
          size="small"
          aria-label={`Delete ${endpoint.name}`}
          disabled={rowBusy}
          onClick={() => ask("delete")}
        >
          Delete
        </Button>
      </span>
    );
  }

  const addButton = (
    <Button
      ref={control("add")}
      variant="primary"
      disabled={addDisabled}
      onClick={() => openForm({ mode: "create" })}
    >
      Add endpoint
    </Button>
  );

  return (
    <>
      <PageHeader
        title={TITLE}
        description={
          <>
            Where this project&apos;s message events are posted: sent, delivered, bounced, opened,
            clicked and the rest. They are not the events your app tracks.{" "}
            <Link to={INTEGRATIONS_PATH}>Integrations</Link> lists what else this project is
            connected to.
          </>
        }
        actions={ready !== null && endpoints.length > 0 ? addButton : undefined}
      />
      <p className="notice" role="status">
        {notice}
      </p>
      <p className="visually-hidden" aria-live="polite">
        {testSaid}
      </p>
      {refusal === null ? null : (
        <p className="form-error" role="alert">
          {refusal}
        </p>
      )}
      {ready?.refresh.status === "error" ? (
        <div className="stack-tight">
          <p className="muted" role="status">
            {`Could not read the endpoints again. ${readRefusal(ready.refresh.code)}`}
          </p>
          <div>
            <Button onClick={refresh}>Try again</Button>
          </div>
        </div>
      ) : null}
      {secret === null ? null : (
        <SigningSecret shown={secret} copyRef={control("copy")} onDone={done} />
      )}
      {test === null || tested === undefined ? null : (
        <TestAnswer
          endpoint={tested}
          result={test.result}
          waiting={testHold.waiting}
          headingRef={control("test-heading")}
          onDone={testDone}
        />
      )}
      {ready === null || form === null ? null : (
        <EndpointForm
          key={form.mode === "edit" ? form.endpoint.id : "new"}
          editing={form.mode === "edit" ? form.endpoint : null}
          busy={formBusy}
          issues={issues}
          refusal={formRefusal}
          headingRef={control("form-heading")}
          onSubmit={(settings) =>
            void (form.mode === "edit"
              ? save(ready.projectId, form.endpoint, settings)
              : create(ready.projectId, settings))
          }
          onCancel={closeForm}
        />
      )}
      {state.status === "loading" ? <LoadingState label="Loading the webhook endpoints" /> : null}
      {state.status === "no-project" ? <NoProject /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the webhook endpoints" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
      {ready === null ? null : (
        <>
          {atLimit ? (
            <p className="muted">
              A project has at most {MAX_ENDPOINTS} endpoints. Delete one to add another.
            </p>
          ) : null}
          <Table
            caption="Webhook endpoints"
            // Whether it works comes right after the endpoint, so it stays in view where the
            // table scrolls in its frame; what it takes comes after.
            columns={["Endpoint", "Status", "Last failure", "Events", "Actions"]}
            rows={endpoints.map((endpoint) => [
              <EndpointCell endpoint={endpoint} />,
              <StatusCell
                endpoint={endpoint}
                testRef={control(`test:${endpoint.id}`)}
                testHeld={testHold.held}
                busy={busy.has(endpoint.id)}
                onTest={() => void sendTest(ready.projectId, endpoint)}
              />,
              <FailureCell endpoint={endpoint} />,
              <EventsCell endpoint={endpoint} />,
              actions(endpoint, ready.projectId),
            ])}
            rowKeys={endpoints.map((endpoint) => endpoint.id)}
            stackWhenNarrow
            empty={
              <EmptyState title="No webhook endpoints yet" action={addButton}>
                Add an endpoint to have this project&apos;s message events posted to your own HTTPS
                URL, such as a person&apos;s clicks for your analytics, or bounces for your support
                tools.
              </EmptyState>
            }
          />
          {endpoints.length === 0 ? null : (
            <ul className="muted status-legend" aria-label="What each status means">
              <li>{`Active: events reached it in the last ${RECENT_DELIVERY_DAYS} days.`}</li>
              <li>
                No recent events: none did, which is not a fault by itself. If you expected some,
                check that it is enabled and takes their types.
              </li>
              <li>
                Failing: a batch failed, and none has reached it since. Send test shows what its
                receiver answers now. Deleting the endpoint and adding it again does not clear
                Failing: that drops its pending events and gives it a new secret.
              </li>
              <li>{`Last delivered is recorded at most every ${DELIVERY_RECORD_MINUTES} minutes, and a test does not change it.`}</li>
            </ul>
          )}
          <ReceivingEvents />
        </>
      )}
    </>
  );
}

function EndpointCell({ endpoint }: { endpoint: WebhookEndpoint }) {
  return (
    <span className="endpoint-cell">
      <strong>{endpoint.name}</strong>
      <span className="mono endpoint-url">{endpoint.url}</span>
      <SecretLines endpoint={endpoint} />
      {/* As Recent changes names it. */}
      <span className="mono muted endpoint-id">{endpoint.id}</span>
    </span>
  );
}

/** The endpoint's status, whether it is enabled, its last delivery, and Send test. */
function StatusCell({
  endpoint,
  testRef,
  testHeld,
  busy,
  onTest,
}: {
  endpoint: WebhookEndpoint;
  testRef: Ref<HTMLButtonElement>;
  /** Whether Send test waits: held, not disabled, so Done can give the focus back to it. */
  testHeld: boolean;
  /** Whether a write on the endpoint is on its way, such as its delete. */
  busy: boolean;
  onTest: () => void;
}) {
  return (
    <span className="cell-lines">
      <Status
        tone={
          endpoint.status === "active" && !endpoint.enabled ? "hollow" : statusTone(endpoint.status)
        }
      >
        {STATUS_WORDS[endpoint.status] ?? endpoint.status}
      </Status>
      {endpoint.enabled ? <span>Enabled</span> : <span className="muted">Disabled</span>}
      <span className="muted">
        {endpoint.lastDeliveredAt === null ? (
          "Never delivered"
        ) : (
          <>
            {"Last delivered "}
            <span className="numeric">{formatDateTime(endpoint.lastDeliveredAt)}</span>
          </>
        )}
      </span>
      {endpoint.status === "failing" ? <span>Send a test to see what it answers now.</span> : null}
      <span>
        <Button
          ref={testRef}
          size="small"
          aria-label={`Send test to ${endpoint.name}`}
          data-send-test
          disabled={busy}
          aria-disabled={testHeld}
          onClick={() => {
            if (!testHeld) onTest();
          }}
        >
          Send test
        </Button>
      </span>
    </span>
  );
}

function EventsCell({ endpoint }: { endpoint: WebhookEndpoint }) {
  return (
    <span className="cell-lines events-cell">
      <span>{eventTypesInWords(endpoint.eventTypes)}</span>
      {endpoint.frequency === "first" ? <span className="muted">First time only</span> : null}
    </span>
  );
}

/** The signing secret, under the URL: the Status column needs its room more. */
function SecretLines({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { prefix, last4, earlier } = endpoint.signing;
  return (
    <>
      <span className="muted endpoint-secret">
        {"Secret "}
        <span className="mono">{`${prefix}…${last4}`}</span>
      </span>
      {earlier.length === 0 ? null : (
        // The count, then each end on its own line, so the cell stays narrow enough for the
        // row's actions to fit beside it.
        <span className="muted endpoint-secret">
          {`${earlier.length} earlier, until`}{" "}
          {earlier.map((secret) => (
            <span key={secret.expiresAt} className="numeric endpoint-until">
              {formatDateTime(secret.expiresAt)}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

function FailureCell({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { lastFailure, lastGivenUpAt } = endpoint;
  if (lastFailure === null && lastGivenUpAt === null) return <span className="muted">None</span>;
  const what =
    lastFailure === null
      ? null
      : atLineStart(outcomeInWords(lastFailure.status, lastFailure.errorClass));
  return (
    <span className="cell-lines">
      {lastFailure === null ? null : (
        <>
          <span className={lastFailure.givenUp ? "danger-text" : undefined}>
            {`${what}${lastFailure.givenUp ? ", given up" : ""}`}
          </span>
          <span className="muted numeric">{formatDateTime(lastFailure.at)}</span>
        </>
      )}
      {lastGivenUpAt === null ? null : (
        // Only the date stays whole, so the words wrap in a narrow column.
        <span className="danger-text">
          {"Events lost, last on "}
          <span className="numeric">{formatDate(lastGivenUpAt)}</span>
        </span>
      )}
    </span>
  );
}

/** What a test answered, what it means, and what to do, until the user says Done. */
function TestAnswer({
  endpoint,
  result,
  waiting,
  headingRef,
  onDone,
}: {
  endpoint: WebhookEndpoint;
  result: WebhookTestResult;
  /** Whether Send test still waits, so the panel says when another can be sent. */
  waiting: boolean;
  headingRef: Ref<HTMLHeadingElement>;
  onDone: () => void;
}) {
  const words = testResultInWords(result, endpoint);
  return (
    <Panel title={`Test of ${endpoint.name}`} headingRef={headingRef}>
      <div className="stack-tight">
        <p>
          <Status tone={words.accepted ? "success" : "danger"}>
            {`${words.accepted ? "Accepted" : "Failed"}: ${words.outcome}`}
          </Status>
        </p>
        <p>{words.whatToDo}</p>
        {words.afterwards === null ? null : <p>{words.afterwards}</p>}
        <p className="muted">
          {words.reached === "no" ? (
            <>
              {"Nothing reached the receiver. The test event's ID was "}
              <span className="mono">{result.eventId}</span>.
            </>
          ) : (
            <>
              {words.reached === "yes" ? "The receiver got a " : "The receiver may have got a "}
              <code>webhook.test</code>
              {" event with the ID "}
              <span className="mono">{result.eventId}</span>
              {", signed as its message events are."}
            </>
          )}
          {
            " A test changes nothing on the endpoint: not its status, Last delivered or Last failure."
          }
          {waiting
            ? ` Another test can be sent ${TEST_INTERVAL_SECONDS} seconds after this one.`
            : null}
        </p>
        <div>
          <Button onClick={onDone}>Done</Button>
        </div>
      </div>
    </Panel>
  );
}

/** A new secret, shown this once with a copy button, until the user says Done. */
function SigningSecret({
  shown,
  copyRef,
  onDone,
}: {
  shown: ShownSecret;
  copyRef: Ref<HTMLButtonElement>;
  onDone: () => void;
}) {
  const { endpoint, secret } = shown.answer;
  const replaced = shown.rotated ? endpoint.signing.earlier[0] : undefined;
  return (
    <Panel title="Copy the signing secret">
      <div className="stack-tight">
        <p>
          {`The new secret of ${endpoint.name}. You will not see this secret again: Customer.lite stores it encrypted, and shows only its last four characters after this. If you lose it, rotate it.`}
        </p>
        <CopyableText ref={copyRef} text={secret} copyLabel="Copy secret" />
        {replaced === undefined ? null : (
          <p>
            {`The secret it replaced keeps signing beside it until ${formatDateTime(replaced.expiresAt)}, ${SECRET_OVERLAP_HOURS} hours from now, so deploy this one before then.`}
          </p>
        )}
        <p className="muted">
          A Standard Webhooks library takes it without the leading <code>cl_</code>, as{" "}
          <code>whsec_…</code>.
        </p>
        <div>
          <Button onClick={onDone}>Done</Button>
        </div>
      </div>
    </Panel>
  );
}
