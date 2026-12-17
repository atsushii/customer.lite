# 0067. Edit workflows in the Workflow tab

- Status: Accepted
- Date: 2026-11-27

## Context

[ADR 0065](0065-workflow-diagram-with-node-modules.md) leaves the choice of editor open until the diagram can edit. The separate Edit action takes people away from the workflow and leaves the displayed diagram read-only.

## Decision

The Workflow tab opens the latest definition in the diagram editor. Selecting a node opens its fields. The canvas supports inserting steps, and the selected step’s panel supports moving or removing it. Saved versions can still be inspected as a diagram or a list.

## Consequences

The editor uses the existing versioned definition and save operation. Activating a saved version remains a separate action on Overview and follows the existing send approval settings. Existing links to saved versions and the separate editor route continue to work. The change requires no new workflow execution behavior.
