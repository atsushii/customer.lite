// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { ORGANIZATION_HEADER } from "../auth";
import { ActionError, defineApiAction } from "./define";
import { displayName } from "./display-name";

// The organizations a signed-in user is an admin of (ADR 0068): the billing accounts of their
// workspaces, which outlive them, each with a name its admins give it. An organization action
// names one in its header.

export const organizationsList = defineApiAction({
  kind: "api",
  name: "organizations.list",
  description:
    "List the organizations the caller is an admin of, oldest first, each with its name and its workspaces. " +
    "A new organization is named after its first workspace until an admin renames it (organizations.rename). " +
    "An organization is the billing account of its workspaces and is billed also once it has " +
    `none. Its billing actions name it in the ${ORGANIZATION_HEADER} header. Being a member or an ` +
    "admin of a workspace does not make one an admin of its organization.",
  method: "GET",
  path: "/api/organizations",
  principal: "user",
  target: "actor",
  role: null,
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["unauthorized", "forbidden"],
  input: z.object({}),
  output: z.object({
    organizations: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        createdAt: z.number().int(),
        workspaces: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            closed: z.boolean().describe("Whether the workspace is closed, awaiting its purge."),
          }),
        ),
      }),
    ),
  }),
  handler: async ({ scope, deps }) => ({
    organizations: await deps.controlStore.adminOrganizationsOf(scope.userId),
  }),
});

export const organizationsRename = defineApiAction({
  kind: "api",
  name: "organizations.rename",
  description:
    `Rename the organization the ${ORGANIZATION_HEADER} header names, as one of its admins: the name ` +
    "its admins see beside its workspaces, in the dashboard and in organizations.list. It changes " +
    "no workspace's name. Renaming it to its current name changes nothing and answers it. An " +
    "organization the caller is not an admin of answers not_found, as an unknown one does; " +
    "being an admin of one of its workspaces does not make one an admin of it.",
  method: "PUT",
  path: "/api/organization/name",
  principal: "user",
  target: "organization",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({ name: displayName }),
  output: z.object({ id: z.string(), name: z.string() }),
  example: { name: "Acme" },
  handler: async ({ scope, deps }, input) => {
    const outcome = await deps.workspaces.store.renameOrganization(scope, input.name);
    if (outcome === "not_found") throw new ActionError("not_found", "organization not found");
    return { id: scope.organizationId, name: input.name };
  },
});
