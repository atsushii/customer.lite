// SPDX-License-Identifier: AGPL-3.0-only
import {
  createDurableObjectProjectExecutor,
  createDurableObjectProjectStorePurger,
} from "@customer-lite/adapter-cloudflare";
import type { ProjectCommands } from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { budgetNamespaceOf, sendBudgetOf, wakeWaitingProjectFor } from "../src/send-budget";

// The wake the send budget calls for a waiting project (ADR 0013): a purged store counts as
// woken, so the budget drops it; any other failure reaches the budget, which tries again.

const executor = createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS);

const newScope = () => scopeForTest(`wsp_${crypto.randomUUID()}`, `prj_${crypto.randomUUID()}`);

describe("wakeWaitingProjectFor", () => {
  it("wakes a project's store", async () => {
    const scope = newScope();
    await expect(wakeWaitingProjectFor(env)(scope)).resolves.toBeUndefined();
  });

  it("counts a purged store as woken", async () => {
    const scope = newScope();
    await executor.execute(scope, "getSending", {});
    await createDurableObjectProjectStorePurger(env.PROJECTS).purge(scope, Date.now());
    await expect(wakeWaitingProjectFor(env)(scope)).resolves.toBeUndefined();
  });

  it("throws any other failure, so the budget tries again", async () => {
    const scope = newScope();
    await executor.execute(scope, "getSending", {});
    const other = scopeForTest(`wsp_${crypto.randomUUID()}`, scope.projectId);
    await expect(wakeWaitingProjectFor(env)(other)).rejects.toThrow();
  });
});

// The delivery consumer and the project stores' wake resolve the budget through these, so both
// draw on one budget: a store reports its leases to the budget its sends drew them from.
describe("the send budget of a Worker", () => {
  const namespace = env.PROJECTS;
  const cloud = { ...env, CUSTOMER_LITE_CLOUD: "true" };

  it("is the same budget for every caller of a namespace", () => {
    const budget = sendBudgetOf(cloud, namespace);
    expect(budget).not.toBeNull();
    expect(sendBudgetOf(cloud, namespace)).toBe(budget);
  });

  it("is none outside cloud mode, so a self-hosted installation reserves nothing", () => {
    const self = { ...env, CUSTOMER_LITE_CLOUD: undefined };
    expect(budgetNamespaceOf(self, () => namespace)).toBeNull();
    expect(budgetNamespaceOf(cloud, () => namespace)).toBe(namespace);
    expect(budgetNamespaceOf(cloud, undefined)).toBeNull();
    expect(sendBudgetOf(self, null)).toBeNull();
  });
});
