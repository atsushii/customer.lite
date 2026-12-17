// SPDX-License-Identifier: AGPL-3.0-only
import type { ErrorCode } from "@customer-lite/api-client";
import type { Refusal } from "./project-client";

/**
 * The fake's refusals, with the code and the error envelope the API would answer. The pages
 * read them by shape, with `workspacesErrorCode` and `refusalOf`, as they read the API
 * client's errors.
 */
export class ProjectError extends Error {
  readonly code: ErrorCode;
  readonly body: { error: Refusal };

  constructor(code: ErrorCode, details: Omit<Refusal, "code" | "message"> = {}) {
    super(code);
    this.name = "ProjectError";
    this.code = code;
    this.body = { error: { code, message: code, ...details } };
  }
}
