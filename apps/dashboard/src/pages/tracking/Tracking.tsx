// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { NoProject } from "../../project/NoProject";
import type { ProjectClient, TrackingSettings } from "../../project/project-client";
import { useProjectClient, useProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { CLICKS_HINT, OPENS_HINT } from "../../tracking/hints";
import { Button } from "../../ui/Button";
import { PageHeader, Section } from "../../ui/layout";
import { ErrorState, LoadingState } from "../../ui/states";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { changeRefusal } from "./refusals";

// A project's open and click tracking (ADR 0046): on by default, changed by an admin, read by
// any member. What it says about how each is recorded is in tracking/hints.ts.

const TITLE = "Tracking";

interface Kind {
  key: keyof TrackingSettings;
  label: string;
  name: string;
  hint: string;
}

const KINDS: readonly Kind[] = [
  {
    key: "opens",
    label: "Track opens",
    name: "Open",
    hint: OPENS_HINT,
  },
  {
    key: "clicks",
    label: "Track clicks",
    name: "Click",
    hint: CLICKS_HINT,
  },
];

const readTracking = (client: ProjectClient, projectId: string) => client.getTracking(projectId);

export function Tracking() {
  const workspace = useCurrentWorkspace();
  const isAdmin = workspace.role === "admin";
  const client = useProjectClient();
  const { state, reload, refresh } = useProjectRead("tracking", readTracking);
  const reread = useRereadAfterRefusal();
  // What the last change answered. A failed change forgets it and reads the settings again,
  // and the switches are held until that read answers, so no answer can arrive out of order.
  const [saved, setSaved] = useState<TrackingSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);

  const ready = state.status === "ready" ? state : null;
  const shown = ready === null ? null : (saved ?? ready.data);
  const reading = ready?.refresh.status === "loading";

  async function change(kind: Kind, on: boolean) {
    if (ready === null) return;
    setSaving(true);
    setNotice("");
    setRefusal(null);
    try {
      // The change takes the other setting from the server, not from the page, so a change
      // made since the page was read (by anyone) is not undone. Two changes at the same
      // moment can still cross: the API takes both settings and the last write wins.
      const current = await client.getTracking(ready.projectId);
      const answer = await client.setTracking(ready.projectId, { ...current, [kind.key]: on });
      setSaved(answer);
      // The other switch may have moved too: say so, so it does not change unexplained.
      const other = KINDS.find((k) => k.key !== kind.key);
      const moved =
        other !== undefined && shown !== null && answer[other.key] !== shown[other.key]
          ? ` ${other.name} tracking is ${answer[other.key] ? "on" : "off"}: it was changed since this page read it.`
          : "";
      setNotice(`${kind.name} tracking is ${answer[kind.key] ? "on" : "off"}.${moved}`);
    } catch (caught) {
      setSaved(null);
      setRefusal(changeRefusal(caught));
      reread(caught, setRefusal);
      // The change may have been made: read what the server has.
      refresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader
        title={TITLE}
        description="Whether opens and clicks in this workspace's HTML email are tracked."
      />
      {state.status === "loading" ? <LoadingState label="Loading the tracking settings" /> : null}
      {state.status === "no-project" ? <NoProject /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the tracking settings" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
      {ready === null || shown === null ? null : (
        <>
          <Section title="Opens and clicks">
            <p>Both are on by default, and an admin can turn either off.</p>
            {isAdmin ? null : (
              <p className="muted" id="tracking-admins-only">
                Only admins can change tracking.
              </p>
            )}
            <div aria-busy={saving || reading}>
              {KINDS.map((kind) => (
                <div className="setting" key={kind.key}>
                  <div className="setting-text">
                    <label htmlFor={`tracking-${kind.key}`}>
                      <strong>{kind.label}</strong>
                    </label>
                    <p className="muted" id={`tracking-${kind.key}-hint`}>
                      {kind.hint}
                    </p>
                  </div>
                  <input
                    id={`tracking-${kind.key}`}
                    type="checkbox"
                    role="switch"
                    checked={shown[kind.key]}
                    disabled={!isAdmin || saving || reading}
                    aria-describedby={[
                      `tracking-${kind.key}-hint`,
                      isAdmin ? "" : "tracking-admins-only",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onChange={(event) => void change(kind, event.target.checked)}
                  />
                </div>
              ))}
            </div>
            <p className="notice" role="status">
              {notice}
            </p>
            {refusal === null ? null : (
              <p className="form-error" role="alert">
                {refusal}
              </p>
            )}
            {ready.refresh.status === "error" ? (
              <div className="form-error" role="alert">
                <p>
                  {`Could not read the settings again, so the switches may not show what the server has. ${readRefusal(ready.refresh.code)}`}
                </p>
                <Button size="small" onClick={refresh}>
                  Try again
                </Button>
              </div>
            ) : null}
          </Section>
          <Section title="What else turns it off">
            <ul className="tracking-list">
              <li>Text-only email is never tracked: tracking needs the HTML part.</li>
              <li>
                A workflow can turn either off for its own messages, under Settings on the
                workflow&apos;s page. It applies at once and makes no version.
              </li>
              <li>
                A send step can turn either off for its own messages, under Tracking in the step.
              </li>
              <li>
                A customer whose attribute <code>trackingOptOut</code> is <code>true</code> is never
                tracked.
              </li>
            </ul>
            <p className="muted">
              A change applies to messages sent from then on, including those already queued.
            </p>
          </Section>
          <Section title="Consent">
            <p>
              You are the controller of your recipients&apos; data, and Customer.lite processes it
              for you. Where the law asks for a recipient&apos;s consent to tracking (the EU&apos;s
              ePrivacy rules, for example), obtaining it is yours. Set <code>trackingOptOut</code>{" "}
              to <code>true</code> for a customer who has not given it.
            </p>
          </Section>
        </>
      )}
    </>
  );
}
