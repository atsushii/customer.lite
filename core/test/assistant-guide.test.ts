// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { apiActions, gettingStartedSteps, mcpToolName } from "../src/index";

// The steps reach MCP with tool names and llms.txt with action names, so every action they
// name must come from the registry through the surface's naming, never as written text.
describe("the getting-started steps", () => {
  it("name every action through the naming they are given", () => {
    const named: string[] = [];
    const steps = gettingStartedSteps((action) => {
      named.push(action.name);
      return "<action>";
    });
    for (const step of steps) {
      for (const action of apiActions) {
        expect(step).not.toContain(action.name);
        expect(step).not.toContain(mcpToolName(action));
      }
    }
    expect(named.every((name) => apiActions.some((action) => action.name === name))).toBe(true);
    expect(new Set(named)).toContain("workflows.activate");
  });
});
