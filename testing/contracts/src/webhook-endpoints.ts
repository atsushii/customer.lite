// SPDX-License-Identifier: AGPL-3.0-only
import {
  webhookSecretLast4,
  type OutboundHttp,
  type SecretBinding,
  type SecretCipher,
  type Signer,
  type WebhookDeps,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient, type CallAs } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";

// Webhook endpoints (ADR 0059) through the registry, on every executor: each project keeps its
// own endpoints, at most ten; the store holds a secret's ciphertext only, and the secret is in
// the response that creates or rotates it and nowhere else; a rotation keeps the receiver's
// secret signing; and each change is recorded by the endpoint's ID.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A stand-in for the cipher, which its own contract suite checks: it hands out opaque tokens and
 * keeps what each encrypts, so the store under test can only ever hold a token.
 */
export function contractCipher(): SecretCipher {
  const sealed = new Map<string, { plaintext: string; binding: string }>();
  const bindingKey = (b: SecretBinding) => JSON.stringify([b.projectId, b.purpose, b.recordId]);
  return {
    encrypt: async (plaintext, binding) => {
      const ciphertext = `contract.${sealed.size + 1}`;
      sealed.set(ciphertext, { plaintext, binding: bindingKey(binding) });
      return ciphertext;
    },
    decrypt: async (ciphertext, binding) => {
      const found = sealed.get(ciphertext);
      return found?.binding === bindingKey(binding)
        ? { ok: true, plaintext: found.plaintext }
        : { ok: false, reason: "invalid" };
    },
  };
}

interface EndpointView extends Record<string, unknown> {
  id: string;
  url: string;
  eventTypes: string[];
  signing: {
    prefix: string;
    last4: string;
    earlier: Array<{ prefix: string; last4: string; expiresAt: number }>;
  };
  updatedAt: number;
}
interface Created {
  endpoint: EndpointView;
  secret: string;
}

const OWN_HOSTS = ["app.contract.test"];

/** A receiver that answers 200 to everything; these tests never look at what it got. */
const answering: OutboundHttp = { post: async () => ({ status: 200, errorClass: null }) };

/**
 * A stand-in for the signer, which its own contract suite checks, and which the Worker's tests
 * check against a Standard Webhooks library: it mixes the key and the content, so a request
 * signed with another key or over other content has another signature.
 */
export const contractSigner: Signer = {
  hmacSha256: async (key, data) => {
    const mac = Uint8Array.from(key);
    data.forEach((byte, i) => {
      const at = i % mac.length;
      mac[at] = ((mac[at]! * 31 + byte) ^ (i & 0xff)) & 0xff;
    });
    return mac;
  },
};

const contractWebhooks = (cipher: SecretCipher | null): WebhookDeps => ({
  cipher,
  ownHosts: OWN_HOSTS,
  http: answering,
  signer: contractSigner,
  queueBound: true,
});

export function describeWebhookEndpoints(harness: () => ProjectExecutorHarness): void {
  describe("webhook endpoints", () => {
    const setUp = (webhooks: Partial<WebhookDeps> = {}) => {
      const h = harness();
      const scope = h.newProject();
      const cipher = contractCipher();
      const client = approvalClient(h, scope, {
        webhooks: { ...contractWebhooks(cipher), ...webhooks },
      });
      const call = (name: string, input: Record<string, unknown> = {}, as?: CallAs) =>
        client.call(`webhookEndpoints.${name}`, input, as);
      const create = async (input: Record<string, unknown> = {}) =>
        (await call("create", {
          name: "Warehouse",
          url: "https://hooks.example.test/in",
          ...input,
        })) as Created;
      const changes = async () =>
        (
          (await client.call("changes.list", {})) as {
            changes: Array<{ kind: string } & Record<string, unknown>>;
          }
        ).changes;
      return { h, scope, cipher, client, call, create, changes };
    };

    it("creates an endpoint with the defaults, and shows its secret in that response only", async () => {
      const t = setUp();
      const created = await t.create({ url: "https://Hooks.Example.test:443/in" });
      expect(created.secret).toMatch(/^cl_whsec_[A-Za-z0-9+/]{43}=$/);
      expect(created.endpoint).toEqual({
        id: expect.stringMatching(/^whk_/),
        name: "Warehouse",
        url: "https://hooks.example.test/in",
        eventTypes: [
          "message.sent",
          "message.delivered",
          "message.delayed",
          "message.soft_bounced",
          "message.bounced",
          "message.complained",
          "message.content_rejected",
          "message.opened",
          "message.clicked",
          "message.unsubscribed",
          "message.failed",
        ],
        frequency: "every",
        enabled: true,
        signing: { prefix: "cl_whsec_", last4: webhookSecretLast4(created.secret), earlier: [] },
        lastFailure: null,
        lastGivenUpAt: null,
        lastDeliveredAt: null,
        status: "no_recent_events",
        createdAt: t.h.clock.now(),
        updatedAt: t.h.clock.now(),
      });
      const listed = await t.call("list");
      const got = await t.call("get", { id: created.endpoint.id });
      expect(listed).toEqual({ webhookEndpoints: [created.endpoint] });
      expect(got).toEqual(created.endpoint);
      // The store holds the cipher's token, never the secret or its key.
      const stored = await t.h.storedText(t.scope);
      expect(stored).not.toContain(created.secret.slice("cl_whsec_".length, -4));
      expect(stored).toContain("contract.1");
      expect(JSON.stringify([listed, got])).not.toContain(created.secret);
    });

    it("binds the stored secret to its project, purpose, and endpoint", async () => {
      const t = setUp();
      const created = await t.create();
      const binding = {
        projectId: t.scope.projectId,
        purpose: "webhook_signing_secret",
        recordId: created.endpoint.id,
      };
      await expect(t.cipher.decrypt("contract.1", binding)).resolves.toEqual({
        ok: true,
        plaintext: created.secret,
      });
    });

    it("keeps the event types given, each once, in the catalog's order", async () => {
      const t = setUp();
      const created = await t.create({
        eventTypes: ["message.clicked", "message.opened", "message.clicked"],
        frequency: "first",
        enabled: false,
      });
      expect(created.endpoint).toMatchObject({
        eventTypes: ["message.opened", "message.clicked"],
        frequency: "first",
        enabled: false,
      });
    });

    it("answers a replayed idempotency key with conflict naming the endpoint, and writes nothing", async () => {
      const t = setUp();
      const first = await t.create({ idempotencyKey: "create-1" });
      const replay = t.create({ idempotencyKey: "create-1", name: "Other" });
      await expect(replay).rejects.toMatchObject({ code: "conflict" });
      await expect(replay).rejects.toThrow(first.endpoint.id);
      expect(await t.call("list")).toEqual({ webhookEndpoints: [first.endpoint] });
      expect((await t.changes()).filter((c) => c.kind === "webhook_endpoint_created")).toHaveLength(
        1,
      );
    });

    it("refuses an 11th endpoint, and a replay of a key at the limit is still conflict", async () => {
      const t = setUp();
      const first = await t.create({ idempotencyKey: "create-1" });
      for (let i = 2; i <= 10; i += 1) await t.create({ name: `Endpoint ${i}` });
      await expect(t.create({ name: "Eleventh" })).rejects.toMatchObject({
        code: "endpoint_limit_reached",
      });
      await expect(t.create({ idempotencyKey: "create-1" })).rejects.toMatchObject({
        code: "conflict",
      });
      await t.call("delete", { id: first.endpoint.id });
      await expect(t.create({ name: "Tenth again" })).resolves.toMatchObject({
        endpoint: { name: "Tenth again" },
      });
    });

    it("refuses on update every URL create refuses, and checks it before the store", async () => {
      const t = setUp();
      const created = await t.create();
      for (const url of [
        "http://hooks.example.test/in",
        "https://hooks.example.test:8443/in",
        "https://user@hooks.example.test/in",
        "https://localhost/in",
        "https://10.0.0.1/in",
        "https://app.contract.test/in",
        "https://APP.contract.test./in",
        "https://app.contract.test../in",
      ]) {
        const refusal = { code: "validation_error", issues: [{ path: "url" }] };
        await expect(t.create({ url }), url).rejects.toMatchObject(refusal);
        await expect(t.call("update", { id: created.endpoint.id, url }), url).rejects.toMatchObject(
          refusal,
        );
      }
      expect(await t.call("list")).toEqual({ webhookEndpoints: [created.endpoint] });
    });

    it("takes a receiver on another subdomain of an own host's apex, or on workers.dev", async () => {
      const t = setUp();
      for (const url of [
        "https://hooks.app.contract.test/in",
        "https://receiver.someone.workers.dev/in",
      ]) {
        expect((await t.create({ url })).endpoint.url, url).toBe(url);
      }
    });

    it("updates the fields given, records them, and records nothing for an update that changes nothing", async () => {
      const t = setUp();
      const created = await t.create();
      t.h.clock.advance(1_000);
      const updated = (await t.call("update", {
        id: created.endpoint.id,
        url: "https://other.example.test/hook?token=abc",
        eventTypes: ["message.clicked"],
        enabled: false,
      })) as EndpointView;
      expect(updated).toEqual({
        ...created.endpoint,
        url: "https://other.example.test/hook?token=abc",
        eventTypes: ["message.clicked"],
        enabled: false,
        updatedAt: created.endpoint.updatedAt + 1_000,
      });
      t.h.clock.advance(1_000);
      await expect(
        t.call("update", { id: created.endpoint.id, enabled: false, name: "Warehouse" }),
      ).resolves.toEqual(updated);
      await t.call("update", { id: created.endpoint.id, name: "Billing" });
      const changes = await t.changes();
      expect(changes.map((c) => [c.kind, c.fields])).toEqual([
        ["webhook_endpoint_updated", ["name"]],
        ["webhook_endpoint_updated", ["url", "eventTypes", "enabled"]],
        ["webhook_endpoint_created", undefined],
      ]);
      // The names of the fields, never their values: a URL is a name the user chose (ADR 0057).
      for (const value of ["other.example.test", "token=abc", "Billing", "message.clicked"]) {
        expect(JSON.stringify(changes)).not.toContain(value);
      }
      await expect(t.call("update", { id: "whk_none", enabled: false })).rejects.toMatchObject({
        code: "not_found",
      });
    });

    it("deletes an endpoint and records it; deleting it again is not found", async () => {
      const t = setUp();
      const created = await t.create();
      // Changes of the same millisecond have no order, so each comes later.
      t.h.clock.advance(1_000);
      await expect(t.call("delete", { id: created.endpoint.id })).resolves.toEqual({
        id: created.endpoint.id,
        deleted: true,
      });
      expect(await t.call("list")).toEqual({ webhookEndpoints: [] });
      await expect(t.call("get", { id: created.endpoint.id })).rejects.toMatchObject({
        code: "not_found",
      });
      await expect(t.call("delete", { id: created.endpoint.id })).rejects.toMatchObject({
        code: "not_found",
      });
      expect((await t.changes())[0]).toMatchObject({
        kind: "webhook_endpoint_deleted",
        webhookEndpointId: created.endpoint.id,
      });
    });

    it("rotates the secret, keeping the one it replaced signing for 24 hours", async () => {
      const t = setUp();
      const created = await t.create();
      t.h.clock.advance(1_000);
      const rotated = (await t.call("rotateSecret", { id: created.endpoint.id })) as Created;
      expect(rotated.secret).toMatch(/^cl_whsec_/);
      expect(rotated.secret).not.toBe(created.secret);
      const rotatedAt = t.h.clock.now();
      expect(rotated.endpoint).toMatchObject({
        signing: {
          last4: webhookSecretLast4(rotated.secret),
          earlier: [
            {
              prefix: "cl_whsec_",
              last4: webhookSecretLast4(created.secret),
              expiresAt: rotatedAt + DAY_MS,
            },
          ],
        },
        updatedAt: rotatedAt,
      });
      expect(await t.call("get", { id: created.endpoint.id })).toEqual(rotated.endpoint);
      expect(JSON.stringify(await t.call("list"))).not.toContain(rotated.secret);
      // The store holds the new secret, and the one it replaced, as ciphertext only.
      const stored = await t.h.storedText(t.scope);
      for (const secret of [created.secret, rotated.secret]) {
        expect(stored).not.toContain(secret.slice("cl_whsec_".length, -5));
      }
      expect((await t.changes())[0]).toMatchObject({
        kind: "webhook_endpoint_secret_rotated",
        webhookEndpointId: created.endpoint.id,
      });
      // Past the overlap only the newest secret signs.
      t.h.clock.advance(DAY_MS);
      expect(await t.call("get", { id: created.endpoint.id })).toMatchObject({
        signing: { earlier: [] },
      });
      expect(await t.call("list")).toMatchObject({
        webhookEndpoints: [{ signing: { earlier: [] } }],
      });
      await expect(t.call("rotateSecret", { id: "whk_none" })).rejects.toMatchObject({
        code: "not_found",
      });
    });

    it("keeps B signing after A to B (deployed) to C, each earlier secret with its own expiry", async () => {
      const t = setUp();
      const a = await t.create();
      const b = (await t.call("rotateSecret", { id: a.endpoint.id })) as Created;
      const bAt = t.h.clock.now();
      t.h.clock.advance(60_000);
      const c = (await t.call("rotateSecret", { id: a.endpoint.id })) as Created;
      const cAt = t.h.clock.now();
      const last4 = (s: Created) => webhookSecretLast4(s.secret);
      expect(c.endpoint.signing.last4).toBe(last4(c));
      expect(c.endpoint.signing.earlier).toEqual([
        { prefix: "cl_whsec_", last4: last4(b), expiresAt: cAt + DAY_MS },
        { prefix: "cl_whsec_", last4: last4(a), expiresAt: bAt + DAY_MS },
      ]);
      // A third rotation while two still sign drops the older: at most three signatures.
      t.h.clock.advance(60_000);
      const d = (await t.call("rotateSecret", { id: a.endpoint.id })) as Created;
      expect(d.endpoint.signing.earlier).toEqual([
        { prefix: "cl_whsec_", last4: last4(c), expiresAt: t.h.clock.now() + DAY_MS },
        { prefix: "cl_whsec_", last4: last4(b), expiresAt: cAt + DAY_MS },
      ]);
      // Each expires on its own: past B's expiry only C's earlier slot is left.
      t.h.clock.set(cAt + DAY_MS);
      expect(
        ((await t.call("get", { id: a.endpoint.id })) as EndpointView).signing.earlier,
      ).toEqual([
        {
          prefix: "cl_whsec_",
          last4: last4(c),
          expiresAt: d.endpoint.signing.earlier[0]!.expiresAt,
        },
      ]);
    });

    it("records each change by the caller and the endpoint's ID, never its URL, name, or secret", async () => {
      const t = setUp();
      const created = await t.create({ url: "https://hooks.example.test/in/sk_live_path?key=q" });
      t.h.clock.advance(1_000);
      await t.call("rotateSecret", { id: created.endpoint.id }, { userId: "usr_ann" });
      const changes = await t.changes();
      expect(changes).toEqual([
        {
          kind: "webhook_endpoint_secret_rotated",
          webhookEndpointId: created.endpoint.id,
          id: expect.stringMatching(/^chg_/),
          createdAt: t.h.clock.now(),
          by: { kind: "user", id: "usr_ann" },
        },
        expect.objectContaining({
          kind: "webhook_endpoint_created",
          webhookEndpointId: created.endpoint.id,
          by: { kind: "project_key", id: "key_contract" },
        }),
      ]);
      const text = JSON.stringify(changes);
      for (const leak of [
        "hooks.example.test",
        "sk_live_path",
        "Warehouse",
        created.secret,
        "cl_whsec_",
      ]) {
        expect(text).not.toContain(leak);
      }
    });

    it("keeps each project's endpoints apart", async () => {
      const t = setUp();
      const created = await t.create();
      const other = approvalClient(t.h, t.h.newProject(), {
        webhooks: contractWebhooks(contractCipher()),
      });
      const id = created.endpoint.id;
      expect(await other.call("webhookEndpoints.list", {})).toEqual({ webhookEndpoints: [] });
      for (const [name, input] of [
        ["get", { id }],
        ["update", { id, enabled: false }],
        ["delete", { id }],
        ["rotateSecret", { id }],
        ["test", { id }],
      ] as const) {
        await expect(other.call(`webhookEndpoints.${name}`, input), name).rejects.toMatchObject({
          code: "not_found",
        });
      }
      expect(await t.call("get", { id })).toEqual(created.endpoint);
    });

    it("answers create, rotateSecret, and test with webhooks_unavailable without a cipher, and still lists and updates", async () => {
      const withCipher = setUp();
      const created = await withCipher.create();
      const t = {
        ...withCipher,
        client: approvalClient(withCipher.h, withCipher.scope, {
          webhooks: contractWebhooks(null),
        }),
      };
      const call = (name: string, input: Record<string, unknown>) =>
        t.client.call(`webhookEndpoints.${name}`, input);
      const id = created.endpoint.id;
      await expect(
        call("create", { name: "Second", url: "https://hooks.example.test/two" }),
      ).rejects.toMatchObject({ code: "webhooks_unavailable" });
      for (const name of ["rotateSecret", "test"]) {
        await expect(call(name, { id }), name).rejects.toMatchObject({
          code: "webhooks_unavailable",
        });
      }
      expect(await call("list", {})).toEqual({ webhookEndpoints: [created.endpoint] });
      await expect(call("update", { id, enabled: false })).resolves.toMatchObject({
        enabled: false,
      });
    });
  });
}
