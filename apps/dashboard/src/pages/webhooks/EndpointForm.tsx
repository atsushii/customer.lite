// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from "react";
import type {
  MessageEventType,
  WebhookEndpoint,
  WebhookEndpointChanges,
} from "../../project/project-client";
import { Button } from "../../ui/Button";
import { EVENT_TYPE_GROUPS, MESSAGE_EVENT_TYPES } from "../../webhooks/event-types";
import { issuesOf as issuesUnder, issuesOutside, type Issue } from "../../workflows/definition";
import { IssueList, TextField } from "../../workflows/fields";

// The one form that adds an endpoint and edits one (DESIGN.md, Webhooks): its name and URL, the
// event types chosen in groups, how often, and, when editing, whether it is enabled.

export interface EndpointSettings {
  name: string;
  url: string;
  eventTypes: MessageEventType[];
  frequency: WebhookEndpoint["frequency"];
  enabled: boolean;
}

const NEW_ENDPOINT: EndpointSettings = {
  name: "",
  url: "",
  eventTypes: [...MESSAGE_EVENT_TYPES],
  frequency: "every",
  enabled: true,
};

const settingsOf = (endpoint: WebhookEndpoint): EndpointSettings => ({
  name: endpoint.name,
  url: endpoint.url,
  eventTypes: [...endpoint.eventTypes],
  frequency: endpoint.frequency,
  enabled: endpoint.enabled,
});

const sameTypes = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((type) => b.includes(type));

/** The settings the edit changed from `endpoint`, so an update leaves the others as they are now. */
export function changesFrom(
  endpoint: WebhookEndpoint,
  edited: EndpointSettings,
): WebhookEndpointChanges {
  const changes: WebhookEndpointChanges = {};
  if (edited.name !== endpoint.name) changes.name = edited.name;
  if (edited.url !== endpoint.url) changes.url = edited.url;
  if (!sameTypes(edited.eventTypes, endpoint.eventTypes)) changes.eventTypes = edited.eventTypes;
  if (edited.frequency !== endpoint.frequency) changes.frequency = edited.frequency;
  if (edited.enabled !== endpoint.enabled) changes.enabled = edited.enabled;
  return changes;
}

const FREQUENCIES = [
  {
    value: "every",
    label: "Every time",
    hint: "Every event of the chosen types.",
  },
  {
    value: "first",
    label: "First time only",
    hint: "Only the first event of each type for each message. For opens and clicks that is the first of any kind and the first not by a machine, so at most two of each.",
  },
] as const;

export function EndpointForm({
  editing,
  busy,
  issues,
  refusal,
  headingRef,
  onSubmit,
  onCancel,
}: {
  /** The endpoint being edited; null to add one. */
  editing: WebhookEndpoint | null;
  busy: boolean;
  /** The server's issues about the last submit, by field path. */
  issues: readonly Issue[];
  /** Why the last submit was refused, shown above its button. */
  refusal: string | null;
  headingRef: Ref<HTMLHeadingElement>;
  onSubmit: (settings: EndpointSettings) => void;
  onCancel: () => void;
}) {
  const [settings, setSettings] = useState(() =>
    editing === null ? NEW_ENDPOINT : settingsOf(editing),
  );
  const headingId = useId();
  const title = editing === null ? "New endpoint" : `Edit ${editing.name}`;
  const unchanged = editing !== null && Object.keys(changesFrom(editing, settings)).length === 0;
  // A field shows the issues about it or any part of it; the rest are shown above the buttons.
  const fields = [
    "name",
    "url",
    "eventTypes",
    "frequency",
    ...(editing === null ? [] : ["enabled"]),
  ];
  const issuesOf = (field: string) => issuesUnder(issues, field);
  const otherIssues = issuesOutside(issues, fields);
  const noTypes = settings.eventTypes.length === 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy) onSubmit(settings);
  }

  const submitLabel =
    editing === null
      ? busy
        ? "Creating…"
        : "Create endpoint"
      : busy
        ? "Saving…"
        : unchanged
          ? "No changes to save"
          : "Save changes";

  return (
    <section className="section endpoint-form" aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>
        {title}
      </h2>
      <form className="stack" aria-labelledby={headingId} aria-busy={busy} onSubmit={submit}>
        <TextField
          label="Name"
          value={settings.name}
          issues={issuesOf("name")}
          hint="For people: it names the endpoint here and in the recent changes."
          onChange={(name) => setSettings({ ...settings, name })}
        />
        <TextField
          label="URL"
          mono
          value={settings.url}
          issues={issuesOf("url")}
          hint="An https: URL on the default port, whose host is a domain name, not localhost or an IP address."
          onChange={(url) => setSettings({ ...settings, url })}
        />
        <EventTypes
          chosen={settings.eventTypes}
          issues={issuesOf("eventTypes")}
          onChange={(eventTypes) => setSettings({ ...settings, eventTypes })}
        />
        <fieldset className="field-set">
          <legend>How often</legend>
          {FREQUENCIES.map((option) => (
            <div className="choice" key={option.value}>
              <label className="check">
                <input
                  type="radio"
                  name={`${headingId}-frequency`}
                  value={option.value}
                  checked={settings.frequency === option.value}
                  aria-describedby={`${headingId}-${option.value}`}
                  onChange={() => setSettings({ ...settings, frequency: option.value })}
                />
                <span>{option.label}</span>
              </label>
              <p className="field-hint" id={`${headingId}-${option.value}`}>
                {option.hint}
              </p>
            </div>
          ))}
          <IssueList issues={issuesOf("frequency")} />
        </fieldset>
        {editing === null ? null : (
          <div className="setting">
            <div className="setting-text">
              <label htmlFor={`${headingId}-enabled`}>
                <strong>Enabled</strong>
              </label>
              <p className="muted" id={`${headingId}-enabled-hint`}>
                A disabled endpoint is kept and sent nothing. Its pending events are dropped, and so
                are events that happen while it is disabled.
              </p>
              <IssueList issues={issuesOf("enabled")} />
            </div>
            <input
              id={`${headingId}-enabled`}
              type="checkbox"
              role="switch"
              checked={settings.enabled}
              aria-describedby={`${headingId}-enabled-hint`}
              onChange={(event) => setSettings({ ...settings, enabled: event.target.checked })}
            />
          </div>
        )}
        <p className="muted endpoint-personal-data">
          Each event carries the email address its message was sent to, so this URL receives
          personal data. Where it points is your choice and your responsibility.
        </p>
        {refusal === null ? null : (
          <div className="form-error" role="alert">
            <p>{refusal}</p>
            <IssueList issues={otherIssues} />
          </div>
        )}
        <div className="form-actions">
          <Button
            type="submit"
            variant="primary"
            disabled={busy || unchanged || noTypes}
            aria-busy={busy}
          >
            {submitLabel}
          </Button>
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}

/** The event types in their groups: a check box for each group, then one for each type. */
function EventTypes({
  chosen,
  issues,
  onChange,
}: {
  chosen: readonly MessageEventType[];
  issues: readonly Issue[];
  onChange: (types: MessageEventType[]) => void;
}) {
  // In the groups' order, so the list sent and shown is always in one order.
  const inOrder = (types: readonly MessageEventType[]) =>
    MESSAGE_EVENT_TYPES.filter((type) => types.includes(type));
  const set = (types: readonly MessageEventType[], on: boolean) =>
    onChange(inOrder(on ? [...chosen, ...types] : chosen.filter((type) => !types.includes(type))));

  return (
    <fieldset className="field-set event-types">
      <legend>Event types</legend>
      <div className="event-type-groups">
        {EVENT_TYPE_GROUPS.map((group) => {
          const types = group.types.map(({ type }) => type);
          const count = types.filter((type) => chosen.includes(type)).length;
          return (
            <fieldset className="field-set event-type-group" key={group.name}>
              <legend>
                <GroupCheck
                  label={group.name}
                  checked={count === types.length}
                  mixed={count > 0 && count < types.length}
                  onChange={(on) => set(types, on)}
                />
              </legend>
              {group.types.map(({ type, label }) => (
                <label className="check event-type" key={type}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(type)}
                    onChange={(event) => set([type], event.target.checked)}
                  />
                  <span className="event-type-text">
                    <span>{label}</span> <span className="mono muted">{type}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          );
        })}
      </div>
      {chosen.length === 0 ? <p className="field-hint">Choose at least one event type.</p> : null}
      <IssueList issues={issues} />
    </fieldset>
  );
}

/** A group's check box: checked when every type in it is, and mixed when some are. */
function GroupCheck({
  label,
  checked,
  mixed,
  onChange,
}: {
  label: string;
  checked: boolean;
  mixed: boolean;
  onChange: (on: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current !== null) ref.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <label className="check event-type-group-check">
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        // A mixed group turns every type on, as a click on a mixed box does elsewhere.
        onChange={() => onChange(!checked)}
      />
      <span>{label}</span>
    </label>
  );
}
