// SPDX-License-Identifier: AGPL-3.0-only
// The declaration of the one Node API this adapter uses, for every program that compiles
// this file (the tests' too); an ambient module declaration cannot be imported.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./async-hooks.d.ts" />
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The grant our consent POST created, for the duration of the plugin's consent
 * call (ADR 0051, mechanism 1). `postLogin.consentReferenceId` reads it, so the
 * consent, the code, and every token carry the grant's ID as `referenceId`.
 * It lives only in this adapter; it needs Workers' `nodejs_als` flag.
 */
export const consentGrant = new AsyncLocalStorage<{ grantId: string }>();
