// SPDX-License-Identifier: AGPL-3.0-only
import { SCOPE_PERMISSION_NAMES, type ApiScope } from "@customer-lite/api-client";

/**
 * Each API scope in the dashboard's words: a name, which a refusal for a missing scope also
 * uses, and what it allows. The consent page offers them and Connected assistants shows what
 * each connection was given, in the same words.
 */
export const PERMISSIONS: Record<ApiScope, { name: string; description: string }> = {
  read: {
    name: SCOPE_PERMISSION_NAMES.read,
    description: "Customers, events, workflows, messages, metrics, and approvals",
  },
  write: {
    name: SCOPE_PERMISSION_NAMES.write,
    description:
      "Edit customers and workflow drafts, and record events, which start the workflows they trigger",
  },
  send: { name: SCOPE_PERMISSION_NAMES.send, description: "No tool uses this yet" },
  admin: {
    name: SCOPE_PERMISSION_NAMES.admin,
    description:
      "Make workflows live and resume them, which sends mail; resume the project's sending; add, verify, and remove the workspace's sending domains; change open and click tracking; and manage webhook endpoints, which receive your customers' data",
  },
};
