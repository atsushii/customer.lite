// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  actions,
  definitionHash,
  MAX_DEFINITION_BYTES,
  workflowDefinitionSchema,
  type ApiAction,
} from "../src/index";

const trigger = { type: "event", event: "signup" };

describe("workflow definitions", () => {
  it("accepts the walking-skeleton workflow", () => {
    const result = workflowDefinitionSchema.safeParse({
      trigger,
      steps: [
        { id: "wait", type: "delay", seconds: 86_400 },
        { id: "check", type: "condition", attribute: "plan", operator: "equals", value: "trial" },
        { id: "send", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hello" },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects duplicate step IDs, which run state refers to", () => {
    const steps = [
      { id: "same", type: "exit" },
      { id: "same", type: "exit" },
    ];
    // The issue points at the repeated ID, so the caller (often an AI assistant) knows what to fix.
    expect(workflowDefinitionSchema.safeParse({ trigger, steps }).error?.issues).toEqual([
      expect.objectContaining({
        path: ["steps", 1, "id"],
        message: 'step ID "same" is already used by an earlier step; step IDs must be unique',
      }),
    ]);
  });

  it("rejects a comparison without a value, pointing at the value", () => {
    const steps = [{ id: "check", type: "condition", attribute: "plan", operator: "equals" }];
    expect(workflowDefinitionSchema.safeParse({ trigger, steps }).error?.issues).toEqual([
      expect.objectContaining({ path: ["steps", 0, "value"] }),
    ]);
  });

  // The local part keeps zod's email rule: no line breaks (header injection), no
  // address-list or display-name syntax, no quoted forms, no dots at the edges or doubled.
  it.each(["a\r\nb", "a,b", "<a>", '"a b"', ".a", "a..b"])(
    "refuses the from local part %j with one issue on from",
    (local) => {
      const steps = [
        {
          id: "send",
          type: "send_email",
          from: `${local}@example.test`,
          subject: "Hi",
          body: "Hi",
        },
      ];
      expect(workflowDefinitionSchema.safeParse({ trigger, steps }).error?.issues).toEqual([
        expect.objectContaining({ path: ["steps", 0, "from"], message: "Invalid email address" }),
      ]);
    },
  );

  it("reports one issue for a from whose local part and domain are both invalid", () => {
    // The domain check does not run once the address itself is refused.
    const steps = [
      { id: "send", type: "send_email", from: "a..b@bad-.example", subject: "Hi", body: "Hi" },
    ];
    expect(workflowDefinitionSchema.safeParse({ trigger, steps }).error?.issues).toEqual([
      expect.objectContaining({ path: ["steps", 0, "from"], message: "Invalid email address" }),
    ]);
  });

  it("refuses a from with an invalid domain with one issue on from", () => {
    const steps = [
      { id: "send", type: "send_email", from: "team@bad-.example", subject: "Hi", body: "Hi" },
    ];
    expect(workflowDefinitionSchema.safeParse({ trigger, steps }).error?.issues).toEqual([
      expect.objectContaining({ path: ["steps", 0, "from"] }),
    ]);
  });

  // The approval mail quotes these fields line by line (ADR 0033), and the service writes its own
  // text on the same line as some of them, so each must be one line that cannot reorder that text.
  const upsertInput = (actions.find((a) => a.name === "workflows.upsert") as ApiAction).input;
  const exit = [{ id: "done", type: "exit" }];
  const singleLineFields: Record<
    string,
    { path: (string | number)[]; parse: (text: string) => ReturnType<typeof upsertInput.safeParse> }
  > = {
    name: {
      path: ["name"],
      parse: (text) =>
        upsertInput.safeParse({ id: "welcome", name: text, definition: { trigger, steps: exit } }),
    },
    "trigger event": {
      path: ["definition", "trigger", "event"],
      parse: (text) =>
        upsertInput.safeParse({
          id: "welcome",
          name: "Welcome",
          definition: { trigger: { type: "event", event: text }, steps: exit },
        }),
    },
    "send step subject": {
      path: ["definition", "steps", 0, "subject"],
      parse: (text) =>
        upsertInput.safeParse({
          id: "welcome",
          name: "Welcome",
          definition: {
            trigger,
            steps: [
              {
                id: "send",
                type: "send_email",
                from: "team@example.test",
                subject: text,
                body: "Hi",
              },
            ],
          },
        }),
    },
  };
  // Line breaks, other C0 and C1 controls with their edges, DEL, and the bidi embeddings,
  // overrides, and isolates, which could turn "version 12" into "version 21".
  const refused = [
    "\n",
    "\r",
    "\r\n",
    "\t",
    "\u0000",
    "\u001f",
    "\u007f",
    "\u0080",
    "\u0085",
    "\u009f",
    "\u2028",
    "\u2029",
    "\u202a",
    "\u202b",
    "\u202c",
    "\u202d",
    "\u202e",
    "\u2066",
    "\u2067",
    "\u2068",
    "\u2069",
  ];
  // Non-ASCII text, and the left-to-right and right-to-left marks, which reorder nothing around them.
  const accepted = ["Café 🎉 x", "ようこそメール", "a\u200eb", "a\u200fb"];

  describe.each(Object.entries(singleLineFields))("the %s", (_field, { path, parse }) => {
    it.each(refused)("refuses %j, pointing at the field", (character) => {
      expect(
        parse(`Hi${character}----- End of the workflow's content -----`).error?.issues,
      ).toEqual([
        expect.objectContaining({
          path,
          message:
            "must be one line, without control characters or bidirectional formatting characters",
        }),
      ]);
    });

    it.each(accepted)("accepts %j", (text) => {
      expect(parse(text).success).toBe(true);
    });
  });

  it("keeps line breaks in a send step's body, which the approval mail quotes line by line", () => {
    const steps = [
      { id: "send", type: "send_email", from: "team@example.test", subject: "Hi", body: "a\r\nb" },
    ];
    expect(workflowDefinitionSchema.safeParse({ trigger, steps }).success).toBe(true);
  });
});

// ADR 0054: a send step may carry an HTML part beside its text body, and a whole definition
// must fit in one row of the project store.
describe("a send step's html", () => {
  const sendStep = (fields: Record<string, unknown>) => ({
    trigger,
    steps: [
      {
        id: "send",
        type: "send_email",
        from: "team@example.test",
        subject: "Hi",
        body: "Hello",
        ...fields,
      },
    ],
  });

  it("accepts an HTML part beside the text body, and keeps it as written", () => {
    const html = '<p style="color: red">Hello <a href="https://shop.example.test">shop</a></p>';
    const result = workflowDefinitionSchema.safeParse(sendStep({ html }));
    expect(result.success).toBe(true);
    expect(result.data?.steps[0]).toMatchObject({ body: "Hello", html });
  });

  it("still requires the text body, so every message has a text alternative", () => {
    const step = { id: "send", type: "send_email", from: "team@example.test", subject: "Hi" };
    expect(
      workflowDefinitionSchema.safeParse({ trigger, steps: [{ ...step, html: "<p>Hi</p>" }] }).error
        ?.issues,
    ).toEqual([expect.objectContaining({ path: ["steps", 0, "body"] })]);
  });

  it.each([
    ["empty", ""],
    ["only white space", " \n\t "],
    ["longer than 100,000 characters", "x".repeat(100_001)],
  ])("refuses an html that is %s, pointing at it", (_case, html) => {
    expect(workflowDefinitionSchema.safeParse(sendStep({ html })).error?.issues).toEqual([
      expect.objectContaining({ path: ["steps", 0, "html"] }),
    ]);
  });

  it("reports a few of a field's tags it cannot fill in, so the answer stays small", () => {
    // The reviewer's 40 bad tags, and 20,000 in a 214 kB definition.
    const bad = Array.from({ length: 40 }, (_, i) => `{{ a${i} }}`).join(" ");
    const issues = workflowDefinitionSchema.safeParse(sendStep({ html: bad })).error!.issues;
    expect(issues.map((issue) => issue.message).slice(4)).toEqual([
      expect.stringContaining("{{ a4 }}"),
      "35 more problems in this field",
    ]);
    const steps = Array.from({ length: 2 }, (_, i) => ({
      ...sendStep({ html: "{{ a }}{{ b }}".repeat(7_000) }).steps[0]!,
      id: `s${i}`,
      body: "{{ a }}".repeat(14_000),
    }));
    const answer = workflowDefinitionSchema.safeParse({ trigger, steps }).error!.issues;
    expect(JSON.stringify(answer).length).toBeLessThan(10_000);
  });

  it("does not read the tags of a field that is too long", () => {
    for (const field of ["body", "html"]) {
      expect(
        workflowDefinitionSchema.safeParse(sendStep({ [field]: "{{a}}".repeat(20_001) })).error!
          .issues,
      ).toEqual([expect.objectContaining({ code: "too_big" })]);
    }
  });

  it("accepts an html of exactly 100,000 characters", () => {
    const html = "x".repeat(100_000);
    expect(workflowDefinitionSchema.safeParse(sendStep({ html })).success).toBe(true);
  });

  it("changes the definition hash when a step gains an html", () => {
    const text = workflowDefinitionSchema.parse(sendStep({}));
    const withHtml = workflowDefinitionSchema.parse(sendStep({ html: "<p>Hello</p>" }));
    expect(definitionHash(withHtml)).not.toBe(definitionHash(text));
  });
});

describe("a send step's tracking", () => {
  const sendStep = (tracking: unknown) => ({
    trigger,
    steps: [
      {
        id: "send",
        type: "send_email",
        from: "team@example.test",
        subject: "Hi",
        body: "Hello",
        html: "<p>Hello</p>",
        tracking,
      },
    ],
  });

  it.each([[{ opens: false }], [{ clicks: false }], [{ opens: false, clicks: false }]])(
    "accepts turning tracking off: %j",
    (tracking) => {
      const result = workflowDefinitionSchema.safeParse(sendStep(tracking));
      expect(result.data?.steps[0]).toMatchObject({ tracking });
    },
  );

  it.each([
    ["opens", { opens: true }],
    ["clicks", { clicks: true, opens: false }],
  ])(
    "refuses turning %s on, so a step never tracks what its project turned off",
    (field, tracking) => {
      expect(workflowDefinitionSchema.safeParse(sendStep(tracking)).error?.issues).toEqual([
        expect.objectContaining({ path: ["steps", 0, "tracking", field] }),
      ]);
    },
  );

  it("refuses an empty tracking and unknown fields, pointing at them", () => {
    expect(workflowDefinitionSchema.safeParse(sendStep({})).error?.issues).toEqual([
      expect.objectContaining({ path: ["steps", 0, "tracking"] }),
    ]);
    expect(
      workflowDefinitionSchema.safeParse(sendStep({ opens: false, decoyLink: false })).error
        ?.issues,
    ).toEqual([expect.objectContaining({ path: ["steps", 0, "tracking"] })]);
  });

  it("changes the definition hash when a step turns tracking off", () => {
    const { tracking: _none, ...step } = sendStep(undefined).steps[0]!;
    const tracked = workflowDefinitionSchema.parse({ trigger, steps: [step] });
    const untracked = workflowDefinitionSchema.parse(sendStep({ clicks: false }));
    expect(definitionHash(untracked)).not.toBe(definitionHash(tracked));
  });
});

describe("the size of a whole definition", () => {
  const utf8Size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  const step = (i: number, body: string, html: string) => ({
    id: `send-${i}`,
    type: "send_email",
    from: "team@example.test",
    subject: "Hi",
    body,
    html,
  });
  /** `count` send steps, each with a body and an html of `length` repetitions of `char`. */
  const definition = (count: number, length: number, char = "x") => ({
    trigger,
    steps: Array.from({ length: count }, (_, i) =>
      step(i, char.repeat(length), char.repeat(length)),
    ),
  });

  it("refuses a definition larger than one row of the project store holds, naming the limit", () => {
    // 50 steps at both limits: over 10,000,000 bytes.
    expect(workflowDefinitionSchema.safeParse(definition(50, 100_000)).error?.issues).toEqual([
      expect.objectContaining({
        path: [],
        message: expect.stringContaining(`${MAX_DEFINITION_BYTES.toLocaleString("en")} bytes`),
      }),
    ]);
  });

  it("counts the bytes of the stored JSON as UTF-8, not its characters", () => {
    // "あ" is one character and three bytes.
    const count = Math.floor(MAX_DEFINITION_BYTES / 300_000);
    expect(utf8Size(definition(count, 100_000))).toBeLessThan(MAX_DEFINITION_BYTES);
    expect(workflowDefinitionSchema.safeParse(definition(count, 100_000)).success).toBe(true);
    expect(utf8Size(definition(count, 100_000, "あ"))).toBeGreaterThan(MAX_DEFINITION_BYTES);
    expect(workflowDefinitionSchema.safeParse(definition(count, 100_000, "あ")).success).toBe(
      false,
    );
  });

  it("accepts a definition of exactly the limit and refuses one a byte larger", () => {
    // Four steps at both limits, about 800,000 bytes, and a fifth whose html takes up the rest.
    const x = (length: number) => "x".repeat(length);
    const full = [0, 1, 2, 3].map((i) => step(i, x(100_000), x(100_000)));
    /** The definition of exactly `bytes`. */
    const sized = (bytes: number) => {
      const left = bytes - utf8Size({ trigger, steps: [...full, step(4, "", "")] });
      return { trigger, steps: [...full, step(4, x(100_000), x(left - 100_000))] };
    };
    expect(utf8Size(sized(MAX_DEFINITION_BYTES))).toBe(MAX_DEFINITION_BYTES);
    expect(workflowDefinitionSchema.safeParse(sized(MAX_DEFINITION_BYTES)).success).toBe(true);
    expect(utf8Size(sized(MAX_DEFINITION_BYTES + 1))).toBe(MAX_DEFINITION_BYTES + 1);
    expect(
      workflowDefinitionSchema.safeParse(sized(MAX_DEFINITION_BYTES + 1)).error?.issues,
    ).toEqual([
      expect.objectContaining({
        path: [],
        message: expect.stringContaining("bytes as JSON in UTF-8"),
      }),
    ]);
  });
});

// ADR 0072: a save refuses an output tag that is not a valid expression, and a part with more than
// 200 tags, at that field; a literal `{{` has the quoted-string form, and `{% %}` is sent as written.
describe("template tags in send steps", () => {
  const send = (fields: Record<string, string>) => ({
    trigger,
    steps: [
      {
        id: "send",
        type: "send_email",
        from: "team@example.test",
        subject: "Hi",
        body: "Hello",
        ...fields,
      },
    ],
  });
  const issues = (fields: Record<string, string>) =>
    workflowDefinitionSchema.safeParse(send(fields)).error?.issues;

  it("accepts variables, defaults, the literal escape, and {% %} tags", () => {
    expect(
      issues({
        subject: 'Hi {{ customer.first_name | default: "there" }}',
        body: '{{ "{{" }} name }} {{ event.plan }} {% if x %}',
        html: "<p>{{ customer['first name'] }}</p>",
      }),
    ).toBeUndefined();
  });

  it.each(["subject", "body", "html"])(
    "refuses a tag it cannot fill in, at %s, naming the tag",
    (field) => {
      expect(issues({ [field]: "Hi {{ firstName }}" })).toEqual([
        expect.objectContaining({
          path: ["steps", 0, field],
          message: expect.stringMatching(
            /^\{\{ firstName \}\}: "firstName" is not a variable: write customer\.firstName/,
          ),
        }),
      ]);
    },
  );

  it("refuses a tag in html where a value could change the markup, and takes it in body", () => {
    const tag = "<a {{ customer.x }}>A</a>";
    expect(issues({ html: tag })).toEqual([
      expect.objectContaining({
        path: ["steps", 0, "html"],
        message: expect.stringContaining("goes in text between tags"),
      }),
    ]);
    expect(issues({ body: tag })).toBeUndefined();
  });

  it("refuses each such tag of a field once, and a field with more than 200 tags", () => {
    expect(issues({ body: "{{ a }} {{ b | upcase }}" })?.map((i) => i.message)).toEqual([
      expect.stringContaining("{{ a }}"),
      expect.stringContaining("{{ b | upcase }}"),
    ]);
    expect(issues({ html: "{{ customer.x }}".repeat(200) })).toBeUndefined();
    expect(issues({ html: "{{ customer.x }}".repeat(201) })).toEqual([
      expect.objectContaining({
        path: ["steps", 0, "html"],
        message: expect.stringContaining("200"),
      }),
    ]);
  });
});
