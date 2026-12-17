// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  definitionHash,
  sha256Hex,
  workflowDefinitionSchema,
  type WorkflowDefinition,
} from "../src/index";

// The definition hash is SHA-256 over the RFC 8785 (JCS) canonical JSON of a
// definition (ADR 0033). The vectors are the RFC's own examples.
describe("canonicalJson (RFC 8785)", () => {
  it("serializes primitives and numbers as section 3.2.2 shows", () => {
    const input = {
      // The RFC's literal, which rounds to the nearest double as the RFC intends.
      // eslint-disable-next-line no-loss-of-precision
      numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 0.000000000000000000000000001],
      string: "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"/",
      literals: [null, true, false],
    };
    expect(canonicalJson(input)).toBe(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],' +
        '"string":"\u20ac$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
    );
  });

  it("sorts object keys by UTF-16 code units, as section 3.2.3 shows", () => {
    const input = {
      "€": "Euro Sign",
      "\r": "Carriage Return",
      דּ: "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      "😀": "Emoji: Grinning Face",
      "\u0080": "Control",
      ö: "Latin Small Letter O With Diaeresis",
    };
    expect(canonicalJson(input)).toBe(
      '{"\\r":"Carriage Return","1":"One","\u0080":"Control","ö":"Latin Small Letter O With Diaeresis",' +
        '"€":"Euro Sign","😀":"Emoji: Grinning Face","דּ":"Hebrew Letter Dalet With Dagesh"}',
    );
  });

  it("serializes numbers as appendix B shows", () => {
    expect(canonicalJson([-0, 1e21, 5e-324, 9007199254740992, 1e-7, 0.1])).toBe(
      "[0,1e+21,5e-324,9007199254740992,1e-7,0.1]",
    );
  });

  it("refuses values JSON cannot represent", () => {
    expect(() => canonicalJson([Number.NaN])).toThrow();
    expect(() => canonicalJson({ a: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => canonicalJson([undefined])).toThrow();
  });

  it("leaves out object properties whose value is undefined, as JSON.stringify does", () => {
    expect(canonicalJson({ b: 1, a: undefined })).toBe('{"b":1}');
  });
});

describe("definitionHash", () => {
  /** The hash of `definition` below, computed before send steps had an html. */
  const HASH = "49726db2da0a7a54703a6cfddcc284cc01339e117a27614f7048f97bf1ade531";
  const definition: WorkflowDefinition = {
    trigger: { type: "event", event: "signup" },
    steps: [
      {
        id: "welcome",
        type: "send_email",
        from: "team@example.test",
        subject: "Hi",
        body: "Hello",
      },
    ],
  };

  it("is the SHA-256 hex of the canonical JSON", () => {
    expect(definitionHash(definition)).toBe(sha256Hex(canonicalJson(definition)));
    expect(definitionHash(definition)).toBe(HASH);
  });

  // ADR 0054: a send step without html saves as it did before steps had one, so no stored
  // version, approval, or confirmation changes.
  it("is unchanged for a text-only send step read through the schema that has html", () => {
    const parsed = workflowDefinitionSchema.parse(definition);
    expect(parsed).toStrictEqual(definition);
    expect(definitionHash(parsed)).toBe(HASH);
  });

  it("does not depend on key order", () => {
    const reordered = JSON.parse(
      '{"steps":[{"type":"send_email","body":"Hello","subject":"Hi","from":"team@example.test","id":"welcome"}],' +
        '"trigger":{"event":"signup","type":"event"}}',
    ) as WorkflowDefinition;
    expect(definitionHash(reordered)).toBe(definitionHash(definition));
  });
});
