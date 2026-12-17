// SPDX-License-Identifier: AGPL-3.0-only
import { useContext } from "react";
import { AuthorText, RawJson } from "../../AuthorText";
import {
  asEventTrigger,
  asOnceTrigger,
  audienceWords,
  isObject,
  issuesOf,
  sameDefinition,
  typeName,
  type RawObject,
  type StepProps,
} from "../../definition";
import { IssueList, SelectField, TextField } from "../../fields";
import { InLive } from "../../InLive";
import { AudienceFieldContext, type TriggerNode } from "../contract";

/** The trigger's one line: on its node, and at the top of its content. */
export function TriggerSummary({ trigger }: { trigger: RawObject }) {
  const once = asOnceTrigger(trigger);
  if (once !== null)
    return (
      <>
        Once at <AuthorText mono>{once.at || "Choose a time"}</AuthorText> (
        <AuthorText mono>{once.timezone}</AuthorText>) for{" "}
        <AuthorText>{audienceWords(once.recipients)}</AuthorText>
      </>
    );
  const event = asEventTrigger(trigger);
  return event === null ? (
    <>
      Unknown trigger type <AuthorText mono>{typeName(trigger)}</AuthorText>
    </>
  ) : (
    <>
      When <AuthorText mono>{event.event}</AuthorText> is received
    </>
  );
}

/** Whether two triggers read the same: the same type and event. */
function sameTrigger(a: RawObject, b: RawObject): boolean {
  // Either may be malformed: not an object at all.
  if (asOnceTrigger(a) || asOnceTrigger(b)) return sameDefinition(a, b);
  return isObject(a) && isObject(b) && typeName(a) === typeName(b) && a.event === b.event;
}

/** The trigger. A trigger type other than `event` is shown raw, with nothing to edit. */
export function TriggerStep({ step, mode, onChange, issues, live }: StepProps<RawObject>) {
  const AudienceField = useContext(AudienceFieldContext);
  const once = asOnceTrigger(step);
  const trigger = asEventTrigger(step);
  const setEvent = (event: string) => onChange?.({ ...step, event });
  const liveLine =
    live === undefined || sameTrigger(live.step, step) ? null : (
      <InLive version={live.version}>
        <TriggerSummary trigger={live.step} />
      </InLive>
    );
  if (trigger === null && once === null) {
    return (
      <div className="step-content">
        <p className="step-summary">
          <TriggerSummary trigger={step} />
        </p>
        {liveLine}
        <RawJson summary="Raw trigger" value={step} />
        {live === undefined || sameDefinition(live.step, step) ? null : (
          <RawJson summary={`Raw trigger in live v${live.version}`} value={live.step} />
        )}
      </div>
    );
  }
  return (
    <div className="step-content">
      <p className="step-summary">
        <TriggerSummary trigger={step} />
      </p>
      {liveLine}
      {live === undefined ||
      asEventTrigger(live.step) !== null ||
      asOnceTrigger(live.step) !== null ? null : (
        <RawJson summary={`Raw trigger in live v${live.version}`} value={live.step} />
      )}
      {mode === "edit" ? (
        <div className="step-fields">
          <SelectField<"event" | "once">
            label="Start workflow"
            value={once ? "once" : "event"}
            issues={issuesOf(issues, "type")}
            options={[
              { value: "event", label: "When an event arrives" },
              { value: "once", label: "Once at a scheduled time" },
            ]}
            onChange={(type) =>
              onChange?.(
                type === "once"
                  ? { type, at: "", timezone: "UTC", recipients: { inAudience: "" } }
                  : { type, event: "" },
              )
            }
          />
          {trigger !== null ? (
            <TextField
              label="Event name"
              mono
              value={trigger.event}
              hint="Once the workflow is live, it starts for a customer when your app, or your AI assistant, sends an event with this exact name for that customer through events.track. It does not start again for a customer whose earlier run is still going."
              issues={issuesOf(issues, "event")}
              onChange={setEvent}
            />
          ) : (
            once && (
              <>
                <TextField
                  label="Local date and time"
                  type="datetime-local"
                  value={once.at}
                  onChange={(at) => onChange?.({ ...step, at })}
                  issues={issuesOf(issues, "at")}
                />
                <TextField
                  label="Time zone"
                  mono
                  value={once.timezone}
                  onChange={(timezone) => onChange?.({ ...step, timezone })}
                  issues={issuesOf(issues, "timezone")}
                  hint="Use a named time zone, such as Asia/Tokyo."
                />
                {"inAudience" in once.recipients ? (
                  AudienceField ? (
                    <AudienceField
                      value={once.recipients.inAudience}
                      issues={issuesOf(issues, "recipients")}
                      onChange={(inAudience) => onChange?.({ ...step, recipients: { inAudience } })}
                    />
                  ) : (
                    <TextField
                      label="Saved audience ID"
                      value={once.recipients.inAudience}
                      issues={issuesOf(issues, "recipients")}
                      onChange={(inAudience) => onChange?.({ ...step, recipients: { inAudience } })}
                    />
                  )
                ) : (
                  <div>
                    <p>{audienceWords(once.recipients)}</p>
                    <button
                      type="button"
                      className="button"
                      onClick={() => onChange?.({ ...step, recipients: { inAudience: "" } })}
                    >
                      Choose a saved audience
                    </button>
                    <IssueList issues={issuesOf(issues, "recipients")} />
                  </div>
                )}
              </>
            )
          )}
        </div>
      ) : (
        <IssueList issues={issuesOf(issues, "event")} />
      )}
    </div>
  );
}

export const triggerNode: TriggerNode = {
  fields: ["type", "event", "at", "timezone", "recipients"],
  readable: (trigger) => asEventTrigger(trigger) !== null || asOnceTrigger(trigger) !== null,
  Summary: TriggerSummary,
  Content: TriggerStep,
};
