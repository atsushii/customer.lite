// SPDX-License-Identifier: AGPL-3.0-only
import { PROJECT_STORE_SCOPE_MISMATCH } from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import {
  describeProjectExecutor,
  describeProjectStorePurger,
  type ContractCommands,
  type ProjectExecutorHarness,
} from "@customer-lite/testing-contracts";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import {
  createDurableObjectProjectExecutor,
  createDurableObjectProjectStorePurger,
  type ProjectDurableObjectRpc,
} from "../src/index";
import { clock, deliveredJobs, raisedAlerts, webhookSends } from "./worker";

let projects = 0;
const executor = createDurableObjectProjectExecutor<ContractCommands>(env.PROJECTS);

const harness = (): ProjectExecutorHarness => ({
  executor,
  clock,
  ids: randomIdGenerator,
  storedText: (scope) =>
    runInDurableObject(env.PROJECTS.get(env.PROJECTS.idFromName(scope.projectId)), (_, state) => {
      const tables = state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_cf_'",
        )
        .toArray();
      return JSON.stringify(
        tables.map(({ name }) => state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()),
      );
    }),
  newProject: () => scopeForTest("wsp_contract", `prj_do_${++projects}_${Date.now()}`),
  deliveredJobs: async () => deliveredJobs,
  raisedAlerts: async () => raisedAlerts,
  webhookSends: async () => webhookSends,
  fireWake: async (scope) => {
    await runDurableObjectAlarm(env.PROJECTS.get(env.PROJECTS.idFromName(scope.projectId)));
  },
});

describeProjectExecutor("Durable Object", harness);
describeProjectStorePurger("Durable Object", () => ({
  ...harness(),
  purger: createDurableObjectProjectStorePurger(env.PROJECTS),
}));

it("refuses a scope for another project than the one the store is bound to", async () => {
  const owner = scopeForTest("wsp_contract", `prj_bound_${Date.now()}`);
  await executor.execute(owner, "upsertCustomer", { id: "c1", email: "a@example.test" });
  const stub = env.PROJECTS.get(
    env.PROJECTS.idFromName(owner.projectId),
  ) as unknown as ProjectDurableObjectRpc;
  const intruder = scopeForTest("wsp_other", "prj_intruder");
  expect(await stub.execute(intruder, "getCustomer", { id: "c1" })).toEqual({
    ok: false,
    error: PROJECT_STORE_SCOPE_MISMATCH,
  });
});
