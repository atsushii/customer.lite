// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "@customer-lite/core";

// Uncaught errors on Node (ADR 0079, decision 23): through `logError`, which logs an error's name
// and redacted message only, and then the process exits, so `pg`'s or SMTP's details never reach
// the console as Node would print them.

/** The process events this needs. */
export interface ProcessEvents {
  on(
    event: "uncaughtException" | "unhandledRejection",
    listener: (error: unknown) => void,
  ): unknown;
  exit(code: number): never | void;
}

/** Logs an uncaught exception or an unhandled rejection through `logError`, then exits. */
export function exitOnUncaughtErrors(process: ProcessEvents): void {
  process.on("uncaughtException", (error) => {
    logError("an uncaught exception ends the process", error);
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    logError("an unhandled rejection ends the process", reason);
    process.exit(1);
  });
}
