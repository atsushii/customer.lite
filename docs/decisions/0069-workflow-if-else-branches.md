# 0069. Add If / Else branches to versioned workflows

- Status: Proposed
- Date: 2026-11-27

## Context

Today's `condition` step checks a customer attribute and ends the run when the condition fails. A lifecycle workflow often needs a different action for each outcome, such as sending an adoption guide to a customer who created a project and a reminder to one who did not. The dashboard already draws a condition and its exit as a fork ([ADR 0065](0065-workflow-diagram-with-node-modules.md)). The engine currently advances through the array in order and resumes a waiting run from its stable step ID.

## Decision

### Definition

Keep the trigger and the flat array of steps, with unique step IDs across the workflow. Add a versioned graph object to a definition that uses explicit transitions. The graph names the first step and maps step IDs to their outgoing transitions. A definition without the graph keeps the current ordered-array semantics. Do not transform stored versions or recompute their hashes.

Example of a graph after waiting three days:

```json
{
  "trigger": { "type": "event", "event": "signup.completed" },
  "steps": [
    {
      "id": "created-project",
      "type": "if_else",
      "match": "all",
      "conditions": [
        { "source": "attribute", "attribute": "hasCreatedProject", "operator": "equals", "value": true }
      ]
    },
    { "id": "finish-no", "type": "exit" },
    { "id": "finish-yes", "type": "exit" },
    { "id": "wait", "type": "delay", "seconds": 259200 }
  ],
  "graph": {
    "version": 1,
    "entryStepId": "wait",
    "transitions": {
      "wait": { "next": "created-project" },
      "created-project": { "yes": "finish-yes", "no": "finish-no" }
    }
  }
}
```

- A continuing step carries an explicit `next` target. An If / Else step carries `yes` and `no` targets. A target of `null` completes the run on that path. An `exit` step terminates the run and has no transition. The existing `condition` step can be used in the graph: a match follows its `next` target and a mismatch ends the run with `condition_not_met`.
- At save, validate the graph version, transition shape for each node, entry and targets, reachability, and unique parent for every non-entry node. Reject cycles, joins and disconnected nodes. Point validation issues to the relevant step or transition. Apply the step limit across both branches together and retain the UTF-8 size cap.
- In a graph, the node array is storage, while transitions determine order. Normalize the array by step ID on save. Moving a node changes the transitions; canvas positions are derived. The saved graph participates in the definition hash, so changing either branch creates a new version.
- Use strict graph validation and require a graph whenever `if_else` is present. Old clients may read graph workflows for display once their schema recognizes the format; editing requires a version that preserves every transition. Before making graph saves available, deploy and verify readers, runners, and activation paths that understand the format. Rollback targets must keep graph execution support while graph definitions are live or pinned by runs.

### Conditions and execution

- Start with typed customer-attribute predicates using the existing comparison operators. Compare values with their type intact. Missing attributes match `not_exists` and fail value comparisons; a temporarily failed read fails or retries according to the run's existing error handling and never selects No on its own.
- Conditions support `all` and `any` over a non-empty list, with one level of grouping. Add event existence and count next, using explicit windows such as since this run started. Resolve the window's end when the branch is evaluated. Enforce project and customer scope in every query; use the indexed event store and a bounded lookback. Click and delivery predicates follow once their fact windows and the referenced send step are defined. Open-based branching needs a distinct label for the estimate.
- Resolve nodes by ID from the version pinned to the run. Evaluate the branch and advance to the chosen target in the same project transaction. Persist the branch outcome and the next durable waiting or terminal state through existing run state and step logs. Delay wake-ups resume at the waiting step and do not revisit earlier branches. Step logs record the branch outcome without recording customer attribute values.
- Classify a version as sending if either branch contains reachable email. Keep sender validation, activation preview, approval binding, outbox idempotency, and the send eligibility recheck for each email step. Preview all possible send steps with their branch labels. A preview describes possible paths; a run takes one path per decision.

### API, MCP, and dashboard

- Extend the existing workflow actions and their shared schemas. REST, MCP, OpenAPI and generated docs expose the same graph fields and errors. Version reads, approval views, workflow diffs, metrics and the dashboard must preserve stable IDs for steps on both paths. Saving remains a draft operation.
- Add If / Else to the step menu. The inspector edits predicates and the all/any mode. The canvas labels Yes and No exits and provides an add control on each. A newly empty branch shows an end marker. The version view shows the saved branches as a diagram and a keyboard-readable outline. The existing condition step keeps its separate menu entry.
- Inserting the first If / Else into an ordered draft shows where the existing downstream sequence goes. Make that choice explicit: move it to Yes, move it to No, or add the branch after the last step. Keep IDs when editing a branch. Confirm deletion of a branch with descendants before removing its steps.

## Consequences

1. Implement shared validation, version preservation and execution with customer attributes. Test both outcomes, empty branches, invalid transitions, wake and retry, legacy definitions and hashes, and activation when only the No branch can send.
2. Add the diagram inspector and editing controls. Exercise save and read through REST and MCP, including conflicts, plus keyboard navigation, draft edits, and branch deletion. Regenerate the client and docs.
3. Add event predicates, then engagement and delivery predicates. For the acceptance workflow, verify that a customer who creates a project gets the guide, and a customer who does not gets the reminder. Each customer should receive at most the email on their path.
4. Track email personalization separately. Subject, text and HTML currently send literally. A future template proposal should define explicit customer-attribute syntax, fallbacks, HTML escaping, and rendering before preview and delivery.
