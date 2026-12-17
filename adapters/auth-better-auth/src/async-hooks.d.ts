// SPDX-License-Identifier: AGPL-3.0-only
// The one Node API this adapter uses, `nodejs_als` on Workers (ADR 0051); the
// adapter's types include no Node globals.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, callback: () => R): R;
    getStore(): T | undefined;
  }
}
