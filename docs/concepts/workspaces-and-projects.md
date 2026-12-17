---
description: "Workspaces hold your team, its roles and the sending setup; a project holds customers, events, workflows and messages, isolated from every other."
---

# Workspaces and projects

## Workspaces

A workspace is your account: the people who work together, their roles, and the sending setup. You create one from the dashboard, or with `workspaces.create` from a signed-in session. Each user may create up to three workspaces by default (`workspace_limit_reached` beyond that; a self-hosted installation sets the number with `MAX_WORKSPACES_PER_USER`).

Every member has one of two roles:

| Role | Can |
| --- | --- |
| `member` | Read and write the project's customers, events, workflows, and messages; list the workspace's members and projects. |
| `admin` | Everything a member can, and activate workflows, manage members, create the project, set its tracking and its workflows' tracking, and manage its API keys. |

A workspace always keeps at least one admin: removing or demoting the last one answers `conflict`. An admin invites a person by address (`invitations.create`): the invitee gets a link that works once, for 7 days, and only for a person who signs in with that address, and accepting it makes them a member with the invited role ([ADR 0070](../decisions/0070-workspace-invitations.md)). Where an installation sends no system mail, the action answers the link to pass on instead. An admin can also add someone who has already signed in, by the address they sign in with, where sign-in is limited to a list of addresses.

The sending setup belongs to the workspace too: its verified sending domains, and whether send approval is on ([Sending](sending.md)); with it on, the workspace's admins are the approvers, unless a self-hosted installation sets it differently.

## Projects

A project holds your data: customers, events, workflows, runs, and messages. It is the isolation boundary. No call can read or change another project's data, and a lookup of something outside your project answers `not_found`, as if it did not exist.

A workspace has one project for now, created with the workspace: `workspaces.create` answers its `projectId`, which a dashboard session names in the `Customer-Lite-Project` header. `projects.create` creates the project of a workspace made before workspaces got one, and answers `conflict` in any workspace that has one. Several projects per workspace, for example one per product, are planned.

A project's open and click tracking is on until an admin turns it off with `projects.setTracking`. `workspaces.create`, `projects.create`, and `projects.list` show it as `tracking`, so the choice is visible from the start ([Sending](sending.md#open-and-click-tracking)).

## Who acts on what

- An **API key** belongs to one project and acts only on it. Your application uses a key for REST. Your assistant can use a key or an OAuth grant.
- A **dashboard session** belongs to a person. It reaches the workspaces they are a member of, with their role in each, and names the workspace or project it means in a header.
- An **MCP OAuth grant** acts on one project within the selected scopes and the person’s current workspace role.

See [Authentication](../authentication.md).
