// SPDX-License-Identifier: AGPL-3.0-only
// Vite's import.meta.glob, which vitest provides to tests. This package does not depend on
// vite, so the one form the tests use is declared here.
interface ImportMeta {
  glob<T>(
    patterns: string | string[],
    options: { query: "?raw"; import: "default"; eager: true },
  ): Record<string, T>;
}
