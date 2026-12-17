// SPDX-License-Identifier: AGPL-3.0-only

// How a project store refuses a scope it is not bound to, the same way on every executor adapter:
// once bound to a workspace, the store refuses a command, a wake, or a purge whose scope pairs its
// project with another workspace, and changes nothing.

/** What a project store answers a scope that pairs its project with another workspace. */
export const PROJECT_STORE_SCOPE_MISMATCH = "scope does not match this project store";
