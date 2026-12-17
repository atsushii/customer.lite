// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";

/**
 * The structure of `schema`: the same objects, fields, literals, enums, unions,
 * and optional or nullable values, without the checks and refinements. An output
 * schema derived this way reads back everything its input schema once accepted,
 * so tightening input validation never turns a read into an internal error, and
 * a field added to the input is in the output without a second edit. Descriptions
 * are kept.
 *
 * Dropped by design, because they are checks: lengths, ranges, `int`, string
 * formats (email, URL), patterns, and `.refine`. Removing a step type, a literal,
 * or an enum value, or making an optional field required, changes the structure,
 * so it also stops older saved data from being read back; such a change needs a
 * migration.
 *
 * It throws, naming the field, for a schema type it does not know how to loosen
 * (including `default`, `unknown`, and `date`) and for an object that
 * keeps unknown keys, so a new kind of field fails at module load instead of
 * being published wrongly. `.brand()` is not handled: a branded string would be
 * read back unchecked but still typed as branded.
 */
export function structuralSchema<T extends z.ZodType>(
  schema: T,
): z.ZodType<z.output<T>, z.input<T>> {
  return structureOf(schema, []) as z.ZodType<z.output<T>, z.input<T>>;
}

type Path = (string | number)[];

function structureOf(schema: z.ZodType, path: Path): z.ZodType {
  const structure = looseCopy(schema, path);
  // A registry ID names one schema in generated JSON Schema, so the copy does not take it.
  const { id: _id, ...meta } = z.globalRegistry.get(schema) ?? {};
  return Object.keys(meta).length > 0 ? structure.meta(meta) : structure;
}

function looseCopy(schema: z.ZodType, path: Path): z.ZodType {
  const def = (schema as unknown as z.core.$ZodTypes)._zod.def;
  const at = path.length > 0 ? path.join(".") : "(root)";
  switch (def.type) {
    case "string":
      return z.string();
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "literal":
      return z.literal(def.values);
    case "enum":
      return z.enum(def.entries);
    case "optional":
      return z.optional(structureOf(def.innerType as z.ZodType, path));
    case "nullable":
      return z.nullable(structureOf(def.innerType as z.ZodType, path));
    case "array":
      return z.array(structureOf(def.element as z.ZodType, [...path, "[]"]));
    case "record":
      return z.record(
        // The record already constrains this to property keys. Loosening preserves the key type.
        structureOf(def.keyType as z.ZodType, [...path, "(key)"]) as z.core.$ZodRecordKey,
        structureOf(def.valueType as z.ZodType, [...path, "[]"]),
      );
    case "object":
      // A strict object loosens to a stripping one; one that keeps unknown keys would lose them.
      if (def.catchall && def.catchall._zod.def.type !== "never") {
        throw new Error(`structuralSchema does not support objects that keep unknown keys (${at})`);
      }
      return z.object(
        Object.fromEntries(
          Object.entries(def.shape).map(([key, field]) => [
            key,
            structureOf(field as z.ZodType, [...path, key]),
          ]),
        ),
      );
    case "union": {
      const options = def.options.map((option, i) =>
        structureOf(option as z.ZodType, [...path, `option${i}`]),
      );
      return "discriminator" in def && typeof def.discriminator === "string"
        ? z.discriminatedUnion(def.discriminator, options as [z.ZodObject, ...z.ZodObject[]])
        : z.union(options);
    }
    default:
      throw new Error(`structuralSchema does not support "${def.type}" schemas (${at})`);
  }
}
