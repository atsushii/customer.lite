// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "@customer-lite/core";
import type { SignInOptions } from "./options";

/** The options' hooks that only report what happened, and change no answer. */
export type NotificationHook = "onSignInStarted" | "onSignUp";

/** Runs a notification hook; what it throws is logged by the hook's name, never thrown. */
export function runHook(name: NotificationHook, hook: SignInOptions[NotificationHook]): void {
  try {
    hook();
  } catch (error) {
    logError(`sign-in's ${name} threw`, error);
  }
}
