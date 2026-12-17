// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, useState } from "react";
import {
  refusalOf,
  type SavedWorkflow,
  type SaveWorkflowInput,
  type Workflow,
} from "../../project/project-client";
import { useProjectClient } from "../../project/project-read";
import { useFocusAfterRender } from "../../ui/use-focus-after-render";
import type { FlowDefinition, Issue } from "../../workflows";
import { issuesOutside, sameDefinition } from "../../workflows/definition";
import { newStep } from "../../workflows/nodes/registry";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { saveRefusal } from "./refusals";

// Saving a workflow from the editor: what the edit is based on, what a save answered, and the
// save itself. A save sends the version the edit is based on, so the server refuses one based
// on an older version (conflict) instead of replacing what was saved since.

/** What the edit is based on: the version last loaded or saved. */
export interface Base {
  name: string;
  definition: FlowDefinition;
  /** 0 for a workflow not saved yet. */
  latestVersion: number;
  liveVersion: number | null;
  /** The version whose approval is pending, if any; only the latest version's is reported. */
  pendingVersion: number | null;
}

/** What the person has typed. */
export interface Draft {
  id: string;
  name: string;
  definition: FlowDefinition;
}

/** What the last save answered, shown above the save button. */
export type Outcome =
  | { kind: "created"; version: number }
  | { kind: "saved"; version: number; live: number | null; replacedPending: number | null }
  | { kind: "renamed"; version: number }
  | { kind: "same"; version: number }
  | {
      kind: "invalid";
      sent: FlowDefinition;
      issues: readonly Issue[];
      /** The issues no field on the page shows. */
      unplaced: readonly Issue[];
    }
  /** A new workflow's ID is taken. */
  | { kind: "idTaken" }
  /** The edit is based on an older version, or the name was changed since it was loaded. */
  | {
      kind: "stale";
      latestVersion: number | null;
      renamed: boolean;
      confirmingDiscard: boolean;
    }
  | { kind: "failed"; message: string };

/** A new workflow: one empty send step, saved as v1. */
export function blankBase(): Base {
  return {
    name: "",
    definition: { trigger: { type: "event", event: "" }, steps: [newStep("send_email", [])] },
    latestVersion: 0,
    liveVersion: null,
    pendingVersion: null,
  };
}

export function baseOf(workflow: Workflow | SavedWorkflow, pendingVersion: number | null): Base {
  return {
    name: workflow.name,
    definition: workflow.definition,
    latestVersion: workflow.latestVersion,
    liveVersion: workflow.liveVersion,
    pendingVersion,
  };
}

/**
 * What a save of an existing workflow did, from what the server answered. `sentName` is the
 * name the person sent: a rename kept from someone else is not theirs to be told about.
 */
export function saveOutcome(base: Base, saved: SavedWorkflow, sentName: string): Outcome {
  if (saved.latestVersion !== base.latestVersion) {
    return {
      kind: "saved",
      version: saved.latestVersion,
      live: saved.liveVersion,
      replacedPending: base.pendingVersion,
    };
  }
  return sentName === base.name
    ? { kind: "same", version: saved.latestVersion }
    : { kind: "renamed", version: saved.latestVersion };
}

/** The save button's label, which says what saving does. */
export function saveButtonLabel(
  base: Base,
  draft: Draft,
  { saving, creating }: { saving: boolean; creating: boolean },
): string {
  if (saving) return "Saving…";
  if (creating) return "Create workflow as v1";
  if (!sameDefinition(draft.definition, base.definition))
    return `Save as v${base.latestVersion + 1}`;
  if (draft.name !== base.name) return "Save name (no new version)";
  return "No changes to save";
}

/** Which version is edited, and which is live. */
export function versionContext(base: Base): string {
  const editing = `Editing v${base.latestVersion}`;
  if (base.liveVersion === null) return `${editing}, the latest version. No version is live.`;
  if (base.liveVersion === base.latestVersion) return `${editing}, the live and latest version.`;
  return `${editing}, the latest version. v${base.liveVersion} is live.`;
}

/** The outcome's key for `useFocusAfterRender`. */
export const OUTCOME = "outcome";

/**
 * Saves the draft based on `initial`, and keeps the base and the outcome. `save` answers the
 * workflow as saved, or null when it was not. For a new workflow it sets no outcome: the page
 * goes to the editor of the workflow it created.
 */
export function useWorkflowSave(
  projectId: string,
  initial: () => Base,
  initialOutcome: () => Outcome | null,
) {
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  const { control, focusAfterRender } = useFocusAfterRender();
  const [base, setBase] = useState(initial);
  const [outcome, setOutcome] = useState(initialOutcome);
  const [saving, setSaving] = useState(false);
  // A second submit while one is on its way would be based on the same version, and the
  // server would refuse it as a conflict.
  const inFlight = useRef(false);
  const creating = base.latestVersion === 0;

  function report(next: Outcome) {
    setOutcome(next);
    focusAfterRender(OUTCOME);
  }

  async function send(sent: Draft): Promise<SavedWorkflow | null> {
    let name = sent.name;
    if (!creating) {
      // A rename makes no version, so the precondition cannot catch one made since the page
      // loaded; the name is read again, and a rename the person did not make is kept.
      const now = await client.getWorkflow(projectId, sent.id);
      if (now.name !== base.name) {
        if (sent.name !== base.name && sent.name !== now.name) {
          report({
            kind: "stale",
            latestVersion: now.latestVersion,
            renamed: true,
            confirmingDiscard: false,
          });
          return null;
        }
        name = now.name;
      }
    }
    const input: SaveWorkflowInput = {
      id: sent.id,
      name,
      // The server validates it: the flow passes unknown steps and fields on unchanged.
      definition: sent.definition as SaveWorkflowInput["definition"],
      expectedLatestVersion: base.latestVersion,
    };
    const saved = await client.saveWorkflow(projectId, input);
    if (creating) {
      if (saved.latestVersion !== 1) {
        // A workflow with this ID, name and definition was already there: nothing was created.
        report({ kind: "idTaken" });
        return null;
      }
      return saved;
    }
    report(saveOutcome(base, saved, sent.name));
    const newVersion = saved.latestVersion !== base.latestVersion;
    setBase(baseOf(saved, newVersion ? null : base.pendingVersion));
    return saved;
  }

  async function save(sent: Draft): Promise<SavedWorkflow | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setSaving(true);
    try {
      return await send(sent);
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal?.code === "validation_error") {
        const issues = refusal.issues ?? [];
        const shown = creating ? ["id", "name", "definition"] : ["name", "definition"];
        report({
          kind: "invalid",
          sent: sent.definition,
          issues,
          unplaced: issuesOutside(issues, shown),
        });
      } else if (refusal?.code === "conflict") {
        report(
          creating
            ? { kind: "idTaken" }
            : {
                kind: "stale",
                latestVersion: refusal.latestVersion ?? null,
                renamed: false,
                confirmingDiscard: false,
              },
        );
      } else {
        report({ kind: "failed", message: saveRefusal(error) });
        reread(error, (update) =>
          setOutcome((shown) => {
            if (shown?.kind !== "failed") return shown;
            const message = update(shown.message);
            return message === null ? shown : { kind: "failed", message };
          }),
        );
      }
      return null;
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  /** Asks, or stops asking, whether to discard the edits after a conflict. */
  function confirmDiscard(confirmingDiscard: boolean) {
    setOutcome((shown) => (shown?.kind === "stale" ? { ...shown, confirmingDiscard } : shown));
  }

  return {
    base,
    outcome,
    saving,
    creating,
    save,
    confirmDiscard,
    outcomeRef: control(OUTCOME),
  };
}
