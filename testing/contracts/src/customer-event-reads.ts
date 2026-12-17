// SPDX-License-Identifier: AGPL-3.0-only
import { EVENT_PROPERTIES_VIEW_LIMIT } from "@customer-lite/core";
import { encodeCursor } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";

// The customer and event list actions (customers.list, events.list) through the
// registry, on every executor: each pages newest first with a cursor, reads only
// the project of its scope, and a cursor positions a list but never widens it.

interface ListPage<T> {
  items: T[];
  nextCursor: string | null;
}

export function describeCustomerEventReads(harness: () => ProjectExecutorHarness): void {
  describe("customer and event reads", () => {
    const setUp = () => {
      const h = harness();
      const scope = h.newProject();
      const client = approvalClient(h, scope);
      const customer = (id: string) => client.call("customers.upsert", { id });
      const track = (customerId: string, name: string, properties?: Record<string, unknown>) =>
        client.call("events.track", { customerId, name, ...(properties ? { properties } : {}) });
      const customers = async (input: Record<string, unknown> = {}, c = client) => {
        const page = (await c.call("customers.list", input)) as {
          customers: Array<{ id: string }>;
          nextCursor: string | null;
        };
        return { items: page.customers, nextCursor: page.nextCursor };
      };
      const events = async (input: Record<string, unknown> = {}, c = client) => {
        const page = (await c.call("events.list", input)) as {
          events: Array<Record<string, unknown> & { id: string; name: string }>;
          nextCursor: string | null;
        };
        return { items: page.events, nextCursor: page.nextCursor };
      };
      return { h, scope, client, customer, track, customers, events };
    };

    /** Every item of a list, walked page by page with `limit`. */
    async function walk<T>(
      read: (input: Record<string, unknown>) => Promise<ListPage<T>>,
      input: Record<string, unknown>,
    ): Promise<T[][]> {
      const pages: T[][] = [];
      let cursor: string | null = null;
      do {
        const page: ListPage<T> = await read({ ...input, ...(cursor ? { cursor } : {}) });
        pages.push(page.items);
        cursor = page.nextCursor;
      } while (cursor !== null);
      return pages;
    }

    describe("customers.list", () => {
      it("lists the newest created first, a page at a time, and an update does not move a customer", async () => {
        const t = setUp();
        for (const id of ["first", "second", "third"]) {
          await t.customer(id);
          t.h.clock.advance(1_000);
        }
        await t.client.call("customers.upsert", { id: "first", attributes: { plan: "pro" } });

        const all = await t.customers();
        expect(all.items.map((c) => c.id)).toEqual(["third", "second", "first"]);
        expect(all.nextCursor).toBeNull();
        expect(all.items[2]).toMatchObject({ id: "first", attributes: { plan: "pro" } });

        const pages = await walk((i) => t.customers(i), { limit: 2 });
        expect(pages.map((p) => p.map((c) => c.id))).toEqual([["third", "second"], ["first"]]);
      });

      it("orders customers created at the same time by ID, descending, also across pages", async () => {
        const t = setUp();
        for (const id of ["b", "c", "a"]) await t.customer(id);
        const pages = await walk((i) => t.customers(i), { limit: 1 });
        expect(pages.map((p) => p.map((c) => c.id))).toEqual([["c"], ["b"], ["a"]]);
      });

      it("pages past IDs with quotes, backslashes, and characters outside ASCII", async () => {
        const t = setUp();
        const ids = ['a"b', "c\\d", "é", "😀", "z"];
        for (const id of ids) await t.customer(id);
        // Every ID once, in whatever order the store's collation gives IDs created at the same time.
        const pages = await walk((i) => t.customers(i), { limit: 1 });
        expect(pages.flat().map((c) => c.id)).toHaveLength(ids.length);
        expect(
          pages
            .flat()
            .map((c) => c.id)
            .sort(),
        ).toEqual([...ids].sort());
      });

      it("answers no next cursor when the last page is exactly full", async () => {
        const t = setUp();
        for (const id of ["a", "b"]) await t.customer(id);
        expect((await t.customers({ limit: 2 })).nextCursor).toBeNull();
      });

      it("keeps a cursor's place while customers are created: no customer is repeated or skipped", async () => {
        const t = setUp();
        for (const id of ["a", "b", "c"]) {
          await t.customer(id);
          t.h.clock.advance(1_000);
        }
        const first = await t.customers({ limit: 2 });
        expect(first.items.map((c) => c.id)).toEqual(["c", "b"]);
        await t.customer("newer");
        await t.client.call("customers.upsert", { id: "c", attributes: { touched: true } });
        const rest = await t.customers({ limit: 2, cursor: first.nextCursor });
        expect(rest).toEqual({ items: [expect.objectContaining({ id: "a" })], nextCursor: null });
      });

      it("lists nothing of another project, also with a cursor of that project", async () => {
        const t = setUp();
        for (const id of ["a", "b", "c"]) {
          await t.customer(id);
          t.h.clock.advance(1_000);
        }
        const foreign = (await t.customers({ limit: 1 })).nextCursor;
        const other = approvalClient(t.h, t.h.newProject());
        expect(await t.customers({}, other)).toEqual({ items: [], nextCursor: null });
        expect(await t.customers({ cursor: foreign }, other)).toEqual({
          items: [],
          nextCursor: null,
        });
        // The other project's own customer with the same ID is the only one it sees.
        await other.call("customers.upsert", { id: "a", attributes: { own: true } });
        expect((await t.customers({}, other)).items).toEqual([
          expect.objectContaining({ id: "a", attributes: { own: true } }),
        ]);
      });
    });

    describe("customers.getByEmail", () => {
      const byEmail = (c: ReturnType<typeof approvalClient>, email: string) =>
        c.call("customers.getByEmail", { email }) as Promise<{ id: string }>;

      it("finds the customer whose email it is, whatever its case, and not by an old email", async () => {
        const t = setUp();
        await t.client.call("customers.upsert", { id: "ada", email: "Ada@Example.test" });
        await t.client.call("customers.upsert", { id: "bob", email: "bob@example.test" });

        for (const email of ["Ada@Example.test", "ada@example.test", "ADA@EXAMPLE.TEST"]) {
          expect(await byEmail(t.client, email), email).toMatchObject({
            id: "ada",
            email: "Ada@Example.test",
          });
        }
        await t.client.call("customers.upsert", { id: "ada", email: "ada@new.test" });
        expect(await byEmail(t.client, "ada@new.test")).toMatchObject({ id: "ada" });
        await expect(byEmail(t.client, "ada@example.test")).rejects.toMatchObject({
          code: "not_found",
        });
      });

      it("answers the newest created of the customers who share an email, with ties by ID", async () => {
        const t = setUp();
        await t.client.call("customers.upsert", { id: "old", email: "shared@example.test" });
        t.h.clock.advance(1_000);
        for (const id of ["new-a", "new-c", "new-b"]) {
          await t.client.call("customers.upsert", { id, email: "Shared@example.test" });
        }
        // An update does not make a customer newer.
        await t.client.call("customers.upsert", { id: "old", attributes: { touched: true } });
        expect(await byEmail(t.client, "shared@example.test")).toMatchObject({ id: "new-c" });
      });

      it("refuses an email no customer has as customers.get refuses an unknown ID, without the email", async () => {
        const t = setUp();
        const email = "q7-unknown@example.test";
        const refusal = (call: Promise<unknown>) =>
          call.then(
            () => {
              throw new Error("answered");
            },
            (e: unknown) => e as { code: string; message: string },
          );
        const byId = await refusal(t.client.call("customers.get", { id: "nobody" }));
        const refused = await refusal(byEmail(t.client, email));
        expect(refused).toMatchObject({ code: "not_found", message: byId.message });
        expect(JSON.stringify(refused)).not.toContain("q7-unknown");
      });

      it("finds no customer of another project, also one with the same email and ID", async () => {
        const t = setUp();
        await t.client.call("customers.upsert", { id: "ada", email: "ada@example.test" });
        const other = approvalClient(t.h, t.h.newProject());
        await expect(byEmail(other, "ada@example.test")).rejects.toMatchObject({
          code: "not_found",
        });
        await other.call("customers.upsert", { id: "ada-there", email: "ada@example.test" });
        expect(await byEmail(other, "ada@example.test")).toMatchObject({ id: "ada-there" });
        expect(await byEmail(t.client, "ada@example.test")).toMatchObject({ id: "ada" });
      });

      it("refuses what is not one email address, naming the field but not the value", async () => {
        const t = setUp();
        for (const email of [
          "",
          "q7-no-at",
          " q7-spaced@example.test",
          `${"q".repeat(308)}@example.test`,
        ]) {
          const refused = await t.client
            .call("customers.getByEmail", { email })
            .catch((e: unknown) => e);
          expect(refused, email).toMatchObject({
            code: "validation_error",
            issues: [expect.objectContaining({ path: "email" })],
          });
          expect(JSON.stringify(refused), email).not.toContain("q7");
          expect(JSON.stringify(refused), email).not.toContain("qqqq");
        }
        // The longest address the email rule takes is found.
        const longest = `${"a".repeat(307)}@example.test`;
        expect(longest).toHaveLength(320);
        await t.client.call("customers.upsert", { id: "long", email: longest });
        expect(await byEmail(t.client, longest.toUpperCase())).toMatchObject({ id: "long" });
      });

      it("takes ASCII addresses only, as upsert does, so the store's lower() is core's normal form", async () => {
        // SQLite's lower() folds ASCII letters only (ADR 0058). An address outside ASCII that
        // upsert stored would be missed in another case, so both actions must refuse it.
        const t = setUp();
        for (const email of ["José@example.test", "ada@exämple.test"]) {
          for (const [name, input] of [
            ["customers.upsert", { id: "accented", email }],
            ["customers.getByEmail", { email }],
          ] as const) {
            await expect(t.client.call(name, input), `${name} ${email}`).rejects.toMatchObject({
              code: "validation_error",
              issues: [expect.objectContaining({ path: "email" })],
            });
          }
        }
      });
    });

    // The port method send-time rendering reads the run's trigger event with (ADR 0072).
    describe("ProjectTx.events.get", () => {
      const ingest = async (t: ReturnType<typeof setUp>, scope = t.scope) => {
        await t.h.executor.execute(scope, "upsertCustomer", { id: "ann" });
        const result = await t.h.executor.execute(scope, "ingestEvent", {
          customerId: "ann",
          name: "signup",
          properties: { plan: "pro", seats: 3, trial: false, note: null, "a key": "é😀" },
          idempotencyKey: "k-1",
        });
        if (result.status !== "accepted") throw new Error("expected the event to be accepted");
        return result.eventId;
      };

      it("reads an event by its ID as it was stored", async () => {
        const t = setUp();
        const id = await ingest(t);
        expect(await t.h.executor.execute(t.scope, "contractEvent", { id })).toEqual({
          id,
          customerId: "ann",
          name: "signup",
          properties: { plan: "pro", seats: 3, trial: false, note: null, "a key": "é😀" },
          idempotencyKey: "k-1",
          receivedAt: t.h.clock.now(),
        });
      });

      it("answers null for an unknown ID and for another project's event", async () => {
        const t = setUp();
        const id = await ingest(t);
        const other = t.h.newProject();
        expect(await t.h.executor.execute(t.scope, "contractEvent", { id: "evt_unknown" })).toBe(
          null,
        );
        expect(await t.h.executor.execute(other, "contractEvent", { id })).toBeNull();
        // The other project's own event of the same customer and key has its own ID.
        const otherId = await ingest(t, other);
        expect(otherId).not.toBe(id);
        expect(await t.h.executor.execute(t.scope, "contractEvent", { id: otherId })).toBeNull();
      });
    });

    describe("events.list", () => {
      it("lists the newest received first, a page at a time, of every customer or of one", async () => {
        const t = setUp();
        for (const id of ["ann", "bob"]) await t.customer(id);
        for (const [customerId, name] of [
          ["ann", "signup"],
          ["bob", "signup"],
          ["ann", "upgrade"],
          ["ann", "login"],
        ] as const) {
          await t.track(customerId, name);
          t.h.clock.advance(1_000);
        }

        const all = await walk((i) => t.events(i), { limit: 3 });
        expect(all.map((p) => p.map((e) => [e.customerId, e.name]))).toEqual([
          [
            ["ann", "login"],
            ["ann", "upgrade"],
            ["bob", "signup"],
          ],
          [["ann", "signup"]],
        ]);
        const ann = await walk((i) => t.events(i), { customerId: "ann", limit: 2 });
        expect(ann.map((p) => p.map((e) => e.name))).toEqual([["login", "upgrade"], ["signup"]]);
        expect(await t.events({ customerId: "nobody" })).toEqual({ items: [], nextCursor: null });
      });

      it("shows an event's ID, customer, name, properties, and time, but not its idempotency key", async () => {
        const t = setUp();
        await t.customer("ann");
        const tracked = (await t.client.call("events.track", {
          customerId: "ann",
          name: "signup",
          properties: { plan: "pro", seats: 3 },
          idempotencyKey: "signup-ann",
        })) as { eventId: string };
        expect((await t.events()).items).toEqual([
          {
            id: tracked.eventId,
            customerId: "ann",
            name: "signup",
            properties: { plan: "pro", seats: 3 },
            propertiesOmitted: false,
            receivedAt: t.h.clock.now(),
          },
        ]);
      });

      it("omits properties whose JSON is longer than the limit, and says so", async () => {
        const t = setUp();
        await t.customer("ann");
        // {"p":"…"} is 8 characters around the value.
        const within = { p: "x".repeat(EVENT_PROPERTIES_VIEW_LIMIT - 8) };
        const over = { p: "x".repeat(EVENT_PROPERTIES_VIEW_LIMIT - 7) };
        expect(JSON.stringify(within)).toHaveLength(EVENT_PROPERTIES_VIEW_LIMIT);
        await t.track("ann", "within", within);
        t.h.clock.advance(1_000);
        await t.track("ann", "over", over);
        expect((await t.events()).items).toEqual([
          expect.objectContaining({ name: "over", properties: null, propertiesOmitted: true }),
          expect.objectContaining({ name: "within", properties: within, propertiesOmitted: false }),
        ]);
      });

      it("keeps a cursor's place while events arrive, and orders ties by ID, descending", async () => {
        const t = setUp();
        await t.customer("ann");
        for (const name of ["a", "b", "c"]) await t.track("ann", name);
        const first = await t.events({ limit: 2 });
        t.h.clock.advance(1_000);
        await t.track("ann", "newer");
        const rest = await t.events({ limit: 2, cursor: first.nextCursor });
        const ids = [...first.items, ...rest.items].map((e) => e.id);
        expect(ids).toEqual([...ids].sort().reverse());
        expect([...first.items, ...rest.items].map((e) => e.name).sort()).toEqual(["a", "b", "c"]);
        expect(rest.nextCursor).toBeNull();
      });

      it("lists nothing of another project, also with a cursor of that project or its customer's ID", async () => {
        const t = setUp();
        await t.customer("ann");
        for (const name of ["a", "b"]) {
          await t.track("ann", name);
          t.h.clock.advance(1_000);
        }
        const foreign = (await t.events({ limit: 1 })).nextCursor;
        const other = approvalClient(t.h, t.h.newProject());
        for (const input of [{}, { customerId: "ann" }, { cursor: foreign }]) {
          expect(await t.events(input, other)).toEqual({ items: [], nextCursor: null });
        }
      });
    });

    it("refuses a cursor that is not one the list answered, and a limit out of range", async () => {
      const t = setUp();
      for (const name of ["customers.list", "events.list"]) {
        const other = name === "customers.list" ? "events" : "customers";
        // Empty, not hex, a position as plain text, the other list's cursor, and a time that is not a number.
        const list = name === "customers.list" ? "customers" : "events";
        const hexOf = (text: string) =>
          [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
        for (const cursor of [
          "",
          "zz",
          '["customers",1,"a"]',
          hexOf(JSON.stringify([list, "1", "a"])),
          encodeCursor(other, { at: 1, id: "a" }),
        ]) {
          await expect(t.client.call(name, { cursor }), `${name} ${cursor}`).rejects.toMatchObject({
            code: "validation_error",
            issues: [expect.objectContaining({ path: "cursor" })],
          });
        }
        for (const limit of [0, 101]) {
          await expect(t.client.call(name, { limit }), `${name} ${limit}`).rejects.toMatchObject({
            code: "validation_error",
          });
        }
        await expect(t.client.call(name, { limit: 100 })).resolves.toBeDefined();
      }
    });
  });
}
