// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { Link } from "react-router";
import { useSession } from "../auth/session";
import { latestEventAt } from "../project/latest-event";
import { MAX_PAGE, type WorkflowSummary } from "../project/project-client";
import { useProjectRead } from "../project/project-read";
import { Button } from "../ui/Button";
import { Section } from "../ui/layout";
import { messagesPath } from "./messages/message-list-link";
import { editWorkflowPath, NEW_WORKFLOW_PATH, workflowVersionPath } from "./workflows/paths";

type Previewed = { workflowId: string; version: number };

// Keep confirmations across navigation when browser storage is blocked. Each key belongs
// to one person and project, and contains no address, event, or email content.
const forThisVisit = new Map<string, string>();
function readMarker(key: string): string | null {
  try {
    return forThisVisit.get(key) ?? localStorage.getItem(key);
  } catch {
    return forThisVisit.get(key) ?? null;
  }
}
function writeMarker(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    forThisVisit.delete(key);
  } catch {
    forThisVisit.set(key, value);
  }
}
function readPreview(key: string): Previewed | null {
  try {
    const record = JSON.parse(readMarker(key) ?? "null");
    if (
      record &&
      typeof record.workflowId === "string" &&
      Number.isSafeInteger(record.version) &&
      record.version > 0
    )
      return { workflowId: record.workflowId, version: record.version };
  } catch {
    /* A damaged marker leaves the guide at the preview step. */
  }
  return null;
}

interface GuideProps {
  workflows: WorkflowSummary[];
  projectSending: boolean;
}

export function OverviewFirstEmail({ projectId, ...props }: GuideProps & { projectId: string }) {
  const { state } = useSession();
  if (state.status !== "signed-in") return null;
  const storageKey = `first-email:${JSON.stringify([state.session.user.id, projectId])}`;
  return <FirstEmail key={storageKey} storageKey={storageKey} {...props} />;
}

function FirstEmail({
  storageKey,
  workflows,
  projectSending,
}: GuideProps & { storageKey: string }) {
  const openedKey = `${storageKey}:opened`;
  const [opened, setOpened] = useState(() => readPreview(openedKey));
  const previewKey = `${storageKey}:preview`;
  const receiptKey = `${storageKey}:receipt`;
  const [preview, setPreview] = useState(() => readPreview(previewKey));
  const [hadReceipt] = useState(() => readMarker(receiptKey) === "received");
  const [received, setReceived] = useState(hadReceipt);
  const newProject =
    workflows.length < MAX_PAGE &&
    workflows.every(
      (workflow) =>
        workflow.status === "draft" &&
        workflow.activationEpoch === 0 &&
        workflow.liveVersion === null,
    );
  if (!newProject && ((opened === null && preview === null) || hadReceipt)) return null;
  const workflow = workflows.find((item) => item.id === preview?.workflowId);
  function onOpened(email: WorkflowSummary) {
    const selected = { workflowId: email.id, version: email.latestVersion };
    writeMarker(openedKey, JSON.stringify(selected));
    setOpened(selected);
  }
  function onPreviewed(chosen: Previewed) {
    writeMarker(previewKey, JSON.stringify(chosen));
    setPreview(chosen);
    // Another tab may already have confirmed receipt. A preview never resets that marker.
    setReceived(readMarker(receiptKey) === "received");
  }
  return (
    <Section title="Your first email">
      {received ? (
        <p>You confirmed receipt of your test email.</p>
      ) : preview === null ? (
        <FirstEvent
          workflows={workflows}
          opened={opened}
          onOpened={onOpened}
          onPreviewed={onPreviewed}
        />
      ) : (
        <div className="stack-tight">
          {workflow?.status === "active" &&
          workflow.liveVersion === preview.version &&
          workflow.paused === null &&
          projectSending ? (
            <>
              <p>
                {workflow.name} v{preview.version} is live. Use a test customer whose inbox you
                control and an event reserved for testing. Every live workflow matching that event
                can start a run.
              </p>
              <p>
                Check the inbox, including spam. Provider acceptance only means the mail service
                accepted the message.
              </p>
              <p>
                <Link to={messagesPath(preview)}>Check test delivery in Messages</Link>
              </p>
              <p>
                <Button
                  type="button"
                  onClick={() => {
                    writeMarker(receiptKey, "received");
                    setReceived(true);
                  }}
                >
                  I received the test email
                </Button>
              </p>
            </>
          ) : (
            <>
              <p>
                You previewed {workflow?.name ?? preview.workflowId} v{preview.version}. Check that
                this version is live, any approval is complete, and sending is enabled before
                testing it with your own inbox.
              </p>
              <p>
                <Link to={workflowVersionPath(preview.workflowId, preview.version)}>
                  Check workflow status
                </Link>
              </p>
            </>
          )}
        </div>
      )}
    </Section>
  );
}

function FirstEvent({
  workflows,
  opened,
  onOpened,
  onPreviewed,
}: {
  workflows: WorkflowSummary[];
  opened: Previewed | null;
  onOpened: (workflow: WorkflowSummary) => void;
  onPreviewed: (chosen: Previewed) => void;
}) {
  const { state, reload } = useProjectRead("first-email-event", latestEventAt);
  if (state.status === "loading") return <p role="status">Checking for your first event…</p>;
  if (state.status === "error")
    return (
      <div className="stack-tight">
        <p>Could not check incoming events.</p>
        <p>
          <Button type="button" onClick={reload}>
            Try again
          </Button>
        </p>
      </div>
    );
  if (state.status === "no-project") return null;
  if (state.data === null)
    return (
      <div className="stack-tight">
        <p>
          Record a customer and send an event from your app using <code>events.track</code>. Check
          that it appears in Events.
        </p>
        <p>
          <Link to="/events">Check incoming events</Link>
        </p>
      </div>
    );
  const prior = workflows.find(
    (workflow) => workflow.id === opened?.workflowId && workflow.sendsEmail,
  );
  const email = prior ?? workflows.find((workflow) => workflow.sendsEmail);
  if (!email)
    return (
      <div className="stack-tight">
        <p>
          Your project has received an event. Create a workflow with a Send email step to prepare
          your first email.
        </p>
        <p>
          <Link to={NEW_WORKFLOW_PATH}>Create an email draft</Link>
        </p>
      </div>
    );
  return (
    <div className="stack-tight">
      <p>
        Your project has received an event. Review the subject and body in {email.name} v
        {email.latestVersion}.
      </p>
      <p>
        <Link to={editWorkflowPath(email.id)} onClick={() => onOpened(email)}>
          Open the draft email
        </Link>
      </p>
      {opened !== null && prior?.latestVersion === opened.version ? (
        <p>
          <Button type="button" onClick={() => onPreviewed(opened)}>
            I previewed the email
          </Button>
        </p>
      ) : null}
    </div>
  );
}
