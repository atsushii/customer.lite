// SPDX-License-Identifier: AGPL-3.0-only
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// How long findBy* and waitFor wait for the page to settle. Testing Library's 1 s default is a
// render or two of the larger pages when two other full checks share the machine; a page that
// never shows what a test waits for still fails, only later.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  // The build test runs in Node, without a document.
  if (typeof document === "undefined") return;
  cleanup();
});
