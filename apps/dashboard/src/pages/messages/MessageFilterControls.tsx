// SPDX-License-Identifier: AGPL-3.0-only
import { useId, type ReactNode } from "react";
import { useNavigate } from "react-router";
import {
  browserTimeZone,
  deliveryPeriod,
  PERIOD_PRESETS,
  type PeriodPreset,
} from "../../metrics/period";
import type { WorkflowSummary } from "../../project/project-client";
import { useProjectRead } from "../../project/project-read";
import { CodeSelect } from "../../ui/CodeSelect";
import { ENGAGEMENT_WORDS, REASON_WORDS, STATE_CODES, stateWords } from "./message-codes";
import { messagesPath, type MessageFilters } from "./message-list-link";
import { periodInWords, wordsZone } from "./period-words";

// The filters of Messages as controls (DESIGN.md, "Customers, Customer, Message and Events"). They
// read the link and write a new one, so a link and the controls always say the same thing: a
// change is a new page in the history, read afresh from its first page, and Back returns to the
// filters before it.

const PRESETS = Object.keys(PERIOD_PRESETS) as PeriodPreset[];

/** The Period select's value for a period no preset matches. */
const LINK_PERIOD = "link";

export function MessageFilterControls({
  filters,
  timeZone,
}: {
  filters: MessageFilters;
  timeZone: string | null;
}) {
  const id = useId();
  const navigate = useNavigate();
  const { workflowId } = filters;
  const workflows = useProjectRead("messages:workflows", (client, projectId) =>
    // The select still offers the link's workflow when the list cannot be read.
    client.listWorkflows(projectId).catch((): WorkflowSummary[] => []),
  ).state;
  const steps = useProjectRead(`messages:steps:${workflowId ?? ""}`, (client, projectId) =>
    workflowId === undefined
      ? Promise.resolve([])
      : client
          .getWorkflow(projectId, workflowId)
          .then((workflow) => workflow.definition.steps.map((step) => step.id))
          .catch((): string[] => []),
  ).state;

  /** The link with `changes`; a filter set to undefined is left out. */
  const go = (changes: Partial<MessageFilters>, zone: string | null = timeZone) => {
    const next: Record<string, unknown> = { ...filters, ...changes };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    void navigate(messagesPath(next as MessageFilters, zone ?? undefined));
  };
  const text = (value: string) => (value === "" ? undefined : value);

  const workflowOptions: [string, string][] =
    workflows.status === "ready"
      ? workflows.data
          .map((workflow): [string, string] => [workflow.id, workflow.name])
          .sort((a, b) => a[1].localeCompare(b[1]))
      : [];
  const stepOptions: [string, string][] =
    steps.status === "ready" ? steps.data.map((step): [string, string] => [step, step]) : [];

  const period = periodChoice(filters, timeZone);

  return (
    <div className="delivery-controls" role="group" aria-label="Filters">
      <Control id={`${id}-state`} label="State">
        <CodeSelect
          id={`${id}-state`}
          value={filters.state}
          any="Any state"
          options={STATE_CODES.map((code) => [code, stateWords(code)!])}
          onChange={(value) => go({ state: text(value) as MessageFilters["state"] })}
        />
      </Control>
      <Control id={`${id}-reason`} label="Reason">
        <CodeSelect
          id={`${id}-reason`}
          value={filters.reason}
          any="Any reason"
          options={Object.entries(REASON_WORDS).map(([code, words]) => [code, sentence(words)])}
          onChange={(value) => go({ reason: text(value) as MessageFilters["reason"] })}
        />
      </Control>
      <Control id={`${id}-engagement`} label="Delivery or engagement">
        <CodeSelect
          id={`${id}-engagement`}
          value={filters.engagement}
          any="Any delivery or engagement"
          options={Object.entries(ENGAGEMENT_WORDS)}
          onChange={(value) => go({ engagement: text(value) as MessageFilters["engagement"] })}
        />
      </Control>
      <Control id={`${id}-workflow`} label="Workflow">
        <CodeSelect
          id={`${id}-workflow`}
          value={workflowId}
          any="Any workflow"
          options={workflowOptions}
          // A version and a step are of one workflow: another workflow drops them.
          onChange={(value) =>
            go({ workflowId: text(value), version: undefined, stepId: undefined })
          }
        />
      </Control>
      {/* Also for a step with no workflow, which the server refuses, so it can be taken off. */}
      {workflowId === undefined && filters.stepId === undefined ? null : (
        <Control id={`${id}-step`} label="Step">
          <CodeSelect
            id={`${id}-step`}
            value={filters.stepId}
            any="Any step"
            options={stepOptions}
            onChange={(value) => {
              go({ stepId: text(value) });
              // With no workflow, Step goes with its step: the focus stays beside it, on Workflow.
              if (value === "" && workflowId === undefined) {
                document.getElementById(`${id}-workflow`)?.focus();
              }
            }}
          />
        </Control>
      )}
      <Control id={`${id}-period`} label="Period">
        <select
          id={`${id}-period`}
          className="select"
          value={period.value}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "") {
              go({ from: undefined, to: undefined }, null);
              return;
            }
            // A preset's days are the browser's, as the Delivery section counts them.
            const zone = browserTimeZone();
            const { from, to } = deliveryPeriod(value as PeriodPreset, zone, Date.now());
            go({ from, to }, zone);
          }}
        >
          <option value="">Any time</option>
          {PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {PERIOD_PRESETS[preset].words}
            </option>
          ))}
          {period.value === LINK_PERIOD ? (
            <option value={LINK_PERIOD}>{period.words}</option>
          ) : null}
        </select>
      </Control>
    </div>
  );
}

function Control({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

/** "it was rejected" as an option says it: "It was rejected". */
function sentence(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The Period select's value for the link: none, the preset whose days in the link's zone are the
 * link's from and to, or the link's own period, in words.
 */
function periodChoice(
  { from, to }: MessageFilters,
  timeZone: string | null,
): { value: string; words: string } {
  if (from === undefined && to === undefined) return { value: "", words: "" };
  if (from === undefined || to === undefined) {
    return { value: LINK_PERIOD, words: "As the link names it" };
  }
  const zone = wordsZone(timeZone);
  if (!zone.unknown) {
    const now = Date.now();
    const preset = PRESETS.find((one) => {
      const days = deliveryPeriod(one, zone.name, now);
      return days.from === from && days.to === to;
    });
    if (preset !== undefined) return { value: preset, words: PERIOD_PRESETS[preset].words };
  }
  return { value: LINK_PERIOD, words: periodInWords(from, to, zone) ?? "As the link names it" };
}
