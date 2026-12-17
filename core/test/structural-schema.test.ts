// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { structuralSchema } from "../src/actions/structural-schema";

describe("structuralSchema", () => {
  const input = z
    .object({
      id: z.string().regex(/^[a-z]+$/),
      email: z.email(),
      count: z.number().int().positive().max(10),
      kind: z.enum(["a", "b"]),
      note: z.string().min(1).optional().describe("A note."),
      parent: z.string().min(1).nullable(),
      tags: z.array(z.string().min(1)).min(1).max(2),
      step: z.discriminatedUnion("type", [
        z.object({ type: z.literal("wait"), seconds: z.number().positive() }),
        z.object({ type: z.literal("stop"), flag: z.boolean() }),
      ]),
      value: z.union([z.string().min(1), z.number()]),
    })
    .refine((o) => o.count > 5, { message: "count must be over 5" });
  const structure = structuralSchema(input);

  it("accepts what the input's checks and refinements refuse", () => {
    const refused = {
      id: "NOT LOWERCASE",
      email: "not an email",
      count: 0.5,
      kind: "a",
      parent: "",
      tags: [],
      step: { type: "wait", seconds: -1 },
      value: "",
    };
    expect(input.safeParse(refused).success).toBe(false);
    expect(structure.parse(refused)).toEqual(refused);
  });

  const valid = {
    id: "x",
    email: "a@example.test",
    count: 6,
    kind: "b",
    note: "n",
    parent: null,
    tags: ["t"],
    step: { type: "stop", flag: true },
    value: 1,
  };

  it("reads back every declared field and drops undeclared ones", () => {
    expect(structure.parse({ ...valid, extra: 1 })).toEqual(valid);
  });

  it("keeps enum values", () => {
    expect(structure.safeParse({ ...valid, kind: "c" }).success).toBe(false);
  });

  it("keeps the fields of each union option", () => {
    expect(structure.safeParse({ ...valid, step: { type: "stop" } }).success).toBe(false);
  });

  it("keeps the discriminator's values", () => {
    expect(structure.safeParse({ ...valid, step: { type: "jump" } }).success).toBe(false);
  });

  it("keeps field types", () => {
    expect(structure.safeParse({ ...valid, count: "6" }).success).toBe(false);
  });

  it("keeps optional fields optional", () => {
    const { note: _note, ...withoutNote } = valid;
    expect(structure.safeParse(withoutNote).success).toBe(true);
  });

  it("keeps a discriminated union discriminated in JSON Schema", () => {
    const json = z.toJSONSchema(structure, { io: "output" });
    expect(json.properties?.step).toHaveProperty("oneOf");
  });

  it("keeps descriptions", () => {
    const json = z.toJSONSchema(structure, { io: "output" });
    expect(json.properties?.note).toMatchObject({ description: "A note." });
  });

  it("does not copy a registry ID, which names only the input schema", () => {
    const named = z.object({ a: z.string() }).meta({ id: "Named", title: "Named" });
    expect(z.globalRegistry.get(structuralSchema(named))).toEqual({ title: "Named" });
  });

  it("loosens a strict object, and refuses one that keeps unknown keys", () => {
    expect(structuralSchema(z.strictObject({ a: z.string() })).parse({ a: "x", b: 1 })).toEqual({
      a: "x",
    });
    expect(() => structuralSchema(z.looseObject({ a: z.string() }))).toThrow(/unknown keys/);
  });

  it("refuses a schema type it cannot loosen, instead of publishing it wrongly", () => {
    expect(() => structuralSchema(z.object({ at: z.date() }))).toThrow(/"date" schemas \(at\)/);
  });
});
