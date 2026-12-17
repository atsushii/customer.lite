// SPDX-License-Identifier: AGPL-3.0-only
import {
  PROVISIONING_TICK_RETRY_MS,
  wakeProvisioningRunner,
  type ProvisioningRunnerDurableObjectRpc,
} from "@customer-lite/adapter-cloudflare";
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROVISIONING_BACKSTOP_CRON } from "../src/index";
import { createWorker } from "../src/worker";
import { operator, sesTestEnv } from "./fixture";
import {
  clock,
  dohLookups,
  dohRecords,
  envOverrides,
  sesProvisioningRequests,
  workerOptions,
} from "./worker";

// The provisioning runner on Workers (ADR 0039): the `ProvisioningRunner` Durable Object of each
// Region, woken by its alarm, by the cron backstop, and by the operator's DELETE of a runtime row;
// its pacing in the object's storage; the DoH resolver on workerd; and the operator endpoints'
// answers beside the runner. Each test provisions in Regions of its own, so each has its own objects.

const db = env.CONTROL_DB;
const hex = () => crypto.randomUUID().replaceAll("-", "");
const letters = () =>
  [...hex().slice(0, 10)].map((c) => String.fromCharCode(97 + (parseInt(c, 16) % 26))).join("");
/** A Region of the test's own, in SES's shape. */
const newRegion = () => `xx-${letters()}-1`;
const domainName = () => `${hex().slice(0, 10)}.example.test`;

/** Provisions with the fake in `regions`, the first the default, and the development DNS check. */
function provisionWithFake(regions: string[], settings: Record<string, string> = {}): void {
  Object.assign(envOverrides, {
    PROVIDER_PROVISIONING: "fake",
    DNS_RESOLVER: "fake",
    SES_REGION: regions[0],
    SES_REGIONS: regions.join(","),
    ...settings,
  });
}

const runnerOf = (region: string) =>
  env.PROVISIONING_RUNNERS!.get(env.PROVISIONING_RUNNERS!.idFromName(region));

const alarmOf = (region: string) =>
  runInDurableObject(runnerOf(region), (_, state) => state.storage.getAlarm());

async function seedWorkspace(region: string): Promise<string> {
  const id = `wsp_${hex()}`;
  await db
    .prepare("INSERT INTO workspaces (id, created_at, provider_region) VALUES (?, 0, ?)")
    .bind(id, region)
    .run();
  return id;
}

/** A domain as `sendingDomains.add` writes it: pending_ownership, a check_ownership job due now. */
async function addDomain(workspaceId: string, domain: string) {
  const id = `sdm_${hex()}`;
  const token = hex();
  await db.batch([
    db
      .prepare(
        `INSERT INTO sending_domains
           (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain, expires_at)
         VALUES (?, ?, ?, 'pending_ownership', 'runtime', ?, ?, ?)`,
      )
      .bind(id, workspaceId, domain, token, `bounce.${domain}`, clock.now() + 72 * 3_600_000),
    db
      .prepare(
        `INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)
         VALUES (?, ?, ?, 'check_ownership', ?)`,
      )
      .bind(`pjb_${hex()}`, workspaceId, id, clock.now()),
  ]);
  return { id, token };
}

const statusOf = async (domainId: string) =>
  (
    await db
      .prepare("SELECT status FROM sending_domains WHERE id = ?")
      .bind(domainId)
      .first<{ status: string }>()
  )?.status ?? null;

const versionOf = async (workspaceId: string) =>
  (
    await db
      .prepare("SELECT sender_version AS version FROM workspaces WHERE id = ?")
      .bind(workspaceId)
      .first<{ version: number }>()
  )?.version;

/** Runs the Region's alarm, the clock moved to it, until `until` holds (at most `max` alarms). */
async function drive(region: string, until: () => Promise<boolean>, max = 100): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    if (await until()) return;
    const alarm = await alarmOf(region);
    if (alarm === null) {
      if (await until()) return;
      throw new Error("no alarm is armed, and the condition does not hold");
    }
    clock.set(Math.max(clock.now(), alarm));
    await runDurableObjectAlarm(runnerOf(region));
  }
  throw new Error("the runner did not get there");
}

const domainPath = (workspaceId: string, domain: string) =>
  `/operator/workspaces/${workspaceId}/sending-domains/${encodeURIComponent(domain)}`;

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  // No log line carries a domain name (ADR 0032): only IDs and outcomes.
  for (const line of logged) expect(line).not.toMatch(/example\.test/);
});

describe("the provisioning runner's Durable Object (ADR 0039)", () => {
  it("walks a domain to verified from a wake and its alarms, its pacing in the object's storage", async () => {
    const region = newRegion();
    provisionWithFake([region], { PROVISIONING_INTERVAL_MS: "1500" });
    const ws = await seedWorkspace(region);
    const { id } = await addDomain(ws, domainName());

    const tick = await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    expect(await statusOf(id)).toBe("provisioning");
    // The tick's next wake is the alarm it armed.
    expect(tick.nextWakeAt).not.toBeNull();
    expect(await alarmOf(region)).toBe(tick.nextWakeAt);

    await drive(region, async () => (await statusOf(id)) === "verified");
    const pacing = await runInDurableObject(runnerOf(region), (_, state) =>
      state.storage.get<{ lastCallAt: number | null; intervalMs: number }>("pacing"),
    );
    expect(pacing).toMatchObject({ intervalMs: 1500 });
    expect(pacing?.lastCallAt).toBeGreaterThan(0);
    expect(pacing!.lastCallAt!).toBeLessThanOrEqual(clock.now());
  });

  it("does nothing where nothing is provisioned, and arms no alarm", async () => {
    const region = newRegion();
    Object.assign(envOverrides, { SES_REGION: region, SES_REGIONS: region });
    const ws = await seedWorkspace(region);
    const { id } = await addDomain(ws, domainName());
    expect(await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region)).toEqual({
      nextWakeAt: null,
    });
    expect(await alarmOf(region)).toBeNull();
    expect(await statusOf(id)).toBe("pending_ownership");
  });

  it("refuses a wake for a Region other than the one it is named by", async () => {
    const [region, other] = [newRegion(), newRegion()];
    provisionWithFake([region, other]);
    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    const stub = runnerOf(region) as unknown as ProvisioningRunnerDurableObjectRpc;
    expect(await stub.wake(other)).toEqual({
      ok: false,
      error: "this provisioning runner is another Region's",
    });
  });

  it("is woken in every allowed Region by the cron backstop, and only by its own cron", async () => {
    const [first, second] = [newRegion(), newRegion()];
    provisionWithFake([first, second]);
    const domains = [
      await addDomain(await seedWorkspace(first), domainName()),
      await addDomain(await seedWorkspace(second), domainName()),
    ];
    const cron = (name: string) =>
      createWorker(workerOptions).scheduled!(
        { cron: name, scheduledTime: clock.now(), noRetry: () => {} },
        { ...env, ...envOverrides },
        { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as never,
      );
    await cron("17 3 * * *");
    for (const { id } of domains) expect(await statusOf(id)).toBe("pending_ownership");
    await cron(PROVISIONING_BACKSTOP_CRON);
    for (const { id } of domains) expect(await statusOf(id)).toBe("provisioning");
  });

  it("keeps an alarm armed sooner than the tick's next wake, and moves a later one", async () => {
    const region = newRegion();
    provisionWithFake([region]);
    const ws = await seedWorkspace(region);
    const { id } = await addDomain(ws, domainName());
    const later = clock.now() + 3_600_000;
    await db
      .prepare("UPDATE provisioning_jobs SET next_at = ? WHERE domain_id = ?")
      .bind(later, id)
      .run();
    const setAlarm = (at: number) =>
      runInDurableObject(runnerOf(region), (_, state) => state.storage.setAlarm(at));

    expect((await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region)).nextWakeAt).toBe(
      later,
    );
    await setAlarm(clock.now() + 60_000);
    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    expect(await alarmOf(region)).toBe(clock.now() + 60_000);
    await setAlarm(later + 60_000);
    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    expect(await alarmOf(region)).toBe(later);
  });

  it("logs a tick that throws and retries it from the alarm a minute later, without rethrowing", async () => {
    const region = newRegion();
    // A runner the object cannot build: the setting is refused at its first tick.
    provisionWithFake([region], { PROVISIONING_CALL_LIMITS: "not json" });
    await runInDurableObject(runnerOf(region), async (_, state) => {
      await state.storage.put("region", region);
      await state.storage.setAlarm(clock.now());
    });
    await runDurableObjectAlarm(runnerOf(region));
    expect(await alarmOf(region)).toBe(clock.now() + PROVISIONING_TICK_RETRY_MS);
    expect(logged.some((line) => line.includes("PROVISIONING_CALL_LIMITS"))).toBe(true);
  });

  it("answers a wake whose tick throws as a failure, and retries it from the alarm a minute later", async () => {
    const region = newRegion();
    provisionWithFake([region], { PROVISIONING_CALL_LIMITS: "not json" });
    const stub = runnerOf(region) as unknown as ProvisioningRunnerDurableObjectRpc;
    expect(await stub.wake(region)).toMatchObject({ ok: false });
    expect(await alarmOf(region)).toBe(clock.now() + PROVISIONING_TICK_RETRY_MS);
  });

  it("does nothing in a Region taken out of SES_REGIONS, arming no alarm", async () => {
    const [allowed, removed] = [newRegion(), newRegion()];
    provisionWithFake([allowed]);
    expect(await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, removed)).toEqual({
      nextWakeAt: null,
    });
    expect(await alarmOf(removed)).toBeNull();
    expect(logged.filter((line) => line.includes("not allowed"))).toHaveLength(1);
  });

  // ADR 0039's carried item: the DoH resolver under workerd, through the runner's wiring.
  it("proves ownership through the DoH resolver on workerd, and only with the published record", async () => {
    const region = newRegion();
    provisionWithFake([region], { DNS_RESOLVER: "doh" });
    const ws = await seedWorkspace(region);
    const [published, unpublished] = [domainName(), domainName()];
    const proven = await addDomain(ws, published);
    const unproven = await addDomain(ws, unpublished);
    dohRecords.set(`_customer-lite.${published}`, [
      `customer-lite-domain-verification=${proven.token}`,
    ]);
    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    const looked = (domain: string) =>
      dohLookups.some((l) => l.name === `_customer-lite.${domain}` && l.type === "TXT");
    await drive(region, async () => looked(published) && looked(unpublished));
    expect(await statusOf(proven.id)).toBe("provisioning");
    expect(await statusOf(unproven.id)).toBe("pending_ownership");
    expect(dohLookups).toEqual(
      expect.arrayContaining([
        { name: `_customer-lite.${published}`, type: "TXT" },
        { name: `_customer-lite.${unpublished}`, type: "TXT" },
      ]),
    );
  });
});

describe("the runner with PROVIDER_PROVISIONING=ses (ADR 0039)", () => {
  it("calls SES in the workspace's Region with the provisioning credential once ownership is proven", async () => {
    // A Region of SES's shape the real adapter accepts, the test's own by its letters.
    const region = `eu-${letters()}-1`;
    Object.assign(envOverrides, {
      ...sesTestEnv,
      PROVIDER_PROVISIONING: "ses",
      SES_REGION: region,
      SES_REGIONS: region,
      SES_PROVISIONING_ACCESS_KEY_ID: "AKIAPROVISIONINGTEST",
      SES_PROVISIONING_SECRET_ACCESS_KEY: "provisioning-secret",
      SES_ACCOUNT_ID: "123456789012",
    });
    const ws = await seedWorkspace(region);
    const domain = domainName();
    const { id, token } = await addDomain(ws, domain);
    dohRecords.set(`_customer-lite.${domain}`, [`customer-lite-domain-verification=${token}`]);

    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    expect(await statusOf(id)).toBe("provisioning");
    await drive(region, async () => sesProvisioningRequests.length > 0);
    // The workspace's tenant first, at the Region's endpoint, signed with the provisioning key.
    expect(sesProvisioningRequests[0]).toMatchObject({
      method: "POST",
      url: `https://email.${region}.amazonaws.com/v2/email/tenants`,
      keyId: "AKIAPROVISIONINGTEST",
    });
  });
});

describe("the operator endpoints beside the runner (ADR 0039)", () => {
  it("refuse a PUT of a domain the workspace has a runtime row of, or another workspace holds", async () => {
    const region = newRegion();
    provisionWithFake([region]);
    const [ws, other] = [await seedWorkspace(region), await seedWorkspace(region)];
    const domain = domainName();
    const { id } = await addDomain(ws, domain);
    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    expect(await statusOf(id)).toBe("provisioning");

    for (const workspaceId of [ws, other]) {
      const before = await versionOf(workspaceId);
      expect(
        await operator("PUT", domainPath(workspaceId, domain), { status: "verified" }),
      ).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
      expect(await versionOf(workspaceId)).toBe(before);
    }
    expect(await statusOf(id)).toBe("provisioning");
  });

  it("start a runtime row's removal at DELETE and wake the runner, which deletes it", async () => {
    const region = newRegion();
    provisionWithFake([region]);
    const ws = await seedWorkspace(region);
    const domain = domainName();
    const { id } = await addDomain(ws, domain);
    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    await drive(region, async () => (await statusOf(id)) === "verified");

    expect(await operator("DELETE", domainPath(ws, domain))).toEqual({
      status: 202,
      body: { workspaceId: ws, domainId: id, removal: "removing" },
    });
    expect(await statusOf(id)).toBe("removing");
    // The DELETE's own wake runs in waitUntil; this one settles before the alarms are driven.
    await wakeProvisioningRunner(env.PROVISIONING_RUNNERS!, region);
    await drive(region, async () => (await statusOf(id)) === null);
    // A repeat finds no row of either kind, and deletes nothing.
    expect(await operator("DELETE", domainPath(ws, domain))).toMatchObject({ status: 200 });
  });

  it("delete a runtime row that holds no claim at DELETE, answering 200", async () => {
    const region = newRegion();
    provisionWithFake([region]);
    const ws = await seedWorkspace(region);
    const domain = domainName();
    const { id } = await addDomain(ws, domain);
    await db.prepare("UPDATE sending_domains SET status = 'failed' WHERE id = ?").bind(id).run();
    expect(await operator("DELETE", domainPath(ws, domain))).toEqual({
      status: 200,
      body: { workspaceId: ws, domainId: id, removal: "deleted" },
    });
    expect(await statusOf(id)).toBeNull();
  });

  // ADR 0039: the settings are read by the DELETE that needs the wake, so a wrong one fails that
  // request alone, never the other endpoints or sends.
  it("keep serving with a refused provisioning setting, which fails only a runtime row's DELETE", async () => {
    const region = newRegion();
    provisionWithFake([region], { PROVISIONING_CALL_LIMITS: "not json", DNS_RESOLVER: "doh" });
    const ws = await seedWorkspace(region);
    const domain = domainName();
    await addDomain(ws, domain);
    expect(
      await operator("PUT", domainPath(ws, domainName()), { status: "verified" }),
    ).toMatchObject({ status: 200 });
    expect((await operator("DELETE", domainPath(ws, domain))).status).toBe(500);
    expect(logged.some((line) => line.includes("PROVISIONING_CALL_LIMITS"))).toBe(true);
  });

  it("refuse a runtime row's DELETE with conflict where no runner provisions", async () => {
    const region = newRegion();
    Object.assign(envOverrides, { SES_REGION: region, SES_REGIONS: region });
    const ws = await seedWorkspace(region);
    const domain = domainName();
    const { id } = await addDomain(ws, domain);
    expect(await operator("DELETE", domainPath(ws, domain))).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect(await statusOf(id)).toBe("pending_ownership");
  });
});
