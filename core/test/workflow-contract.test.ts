// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { actions, inputJsonSchema, outputJsonSchema, type ApiAction } from "../src/index";

// The workflow schemas clients see over REST (OpenAPI) and MCP. The read schema
// is derived from the input schema, so a change to either shows up here in review.
// Update with `-u` only for an intended change. Until the first release any intended
// change may update it; after it, refusing input that was accepted or removing an
// output field is a breaking change.
describe("published workflow contract", () => {
  const action = (name: string) => actions.find((a) => a.name === name) as ApiAction;

  it.each(["workflows.upsert", "workflows.activate"])("%s", async (name) => {
    const contract = {
      input: inputJsonSchema(action(name)),
      output: outputJsonSchema(action(name)),
    };
    await expect(JSON.stringify(contract, null, 2) + "\n").toMatchFileSnapshot(
      `./contracts/${name}.json`,
    );
  });
});
