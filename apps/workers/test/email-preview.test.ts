// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, expect, it } from "vitest";
import { callAction, seedIsolationFixture, type TestProject } from "./fixture";

let project: TestProject;
beforeAll(async () => {
  ({ p1: project } = await seedIsolationFixture());
});

it.each(["rest", "mcp"] as const)("renders draft and stored data through %s", async (surface) => {
  const preview = (input: Record<string, unknown>) =>
    callAction(surface, project, "emails.preview", input);
  const content = { subject: "{{ customer.email }}", body: "{{ event.value }} {{ bad.tag }}" };
  const sample = { email: "sample@example.test", event: { value: 0 } };
  expect(await preview({ content, sample })).toMatchObject({
    ok: true,
    body: {
      subject: sample.email,
      text: "0 {{ bad.tag }}",
      html: null,
      problems: [{ part: "body", tag: "{{ bad.tag }}" }],
      variables: expect.arrayContaining([
        { expression: "event.value", parts: ["body"], state: "filled" },
      ]),
    },
  });
  for (const source of [{}, { sample, customerId: "owner-only" }, { sample, eventId: "unknown" }]) {
    expect(await preview({ content, ...source })).toMatchObject({
      ok: false,
      body: { error: { code: "validation_error" } },
    });
  }
  const first = "{{ customer.name }}";
  const second = "{{ customer['name'] | default: 'Friend' }}";
  const body = "🙂" + first + "\r\n" + second;
  const html = '<span class="' + first + '">' + first + "</span>";
  const located = await preview({
    content: { subject: "", body, html },
    sample: {},
    includeLocations: true,
  });
  expect(located).toMatchObject({
    ok: true,
    body: {
      variables: [
        {
          expression: "customer.name",
          locations: [
            { part: "body", start: body.indexOf(first), end: body.indexOf(first) + first.length },
            { part: "body", start: body.indexOf(second), end: body.length },
            {
              part: "html",
              start: html.lastIndexOf(first),
              end: html.lastIndexOf(first) + first.length,
            },
          ],
        },
      ],
      problems: [
        {
          part: "html",
          tag: first,
          locations: [
            { part: "html", start: html.indexOf(first), end: html.indexOf(first) + first.length },
          ],
        },
      ],
    },
  });
  const customerId = "owner-only";
  for (const id of [customerId, "owner-read-only"]) {
    await callAction(surface, project, "customers.upsert", { id, email: id + "@example.test" });
  }
  const event = await callAction(surface, project, "events.track", {
    customerId,
    name: "preview-data",
    properties: { value: 5 },
  });
  expect(event.ok).toBe(true);
  expect(await preview({ content, customerId, eventId: event.body.eventId })).toMatchObject({
    ok: true,
    body: { subject: "owner-only@example.test", text: "5 {{ bad.tag }}" },
  });
  expect(await preview({ content, customerId })).toMatchObject({
    ok: true,
    body: { text: " {{ bad.tag }}" },
  });
  const missing = await preview({ content, customerId: "absent" });
  expect(missing).toMatchObject({ ok: false, body: { error: { code: "not_found" } } });
  expect(
    await preview({ content, customerId: "owner-read-only", eventId: event.body.eventId }),
  ).toEqual(missing);
  expect(await preview({ content, customerId, eventId: "absent" })).toEqual(missing);
  expect(
    await preview({
      content: { subject: "", body: "{{ customer.big }}".repeat(51) },
      sample: { attributes: { big: "a".repeat(10000) } },
    }),
  ).toMatchObject({
    ok: false,
    body: {
      error: {
        code: "validation_error",
        issues: [{ path: "content.body", message: "Filled content exceeds 500000 characters." }],
      },
    },
  });
});

it("returns identical opt-in diagnostics and default output through REST and MCP", async () => {
  const input = {
    content: { subject: "{{ customer.email }}", body: "{{ bad.tag }} {{ event.value }}" },
    sample: { email: "sample@example.test", event: { value: 1 } },
  };
  const render = (surface: "rest" | "mcp", includeLocations?: true) =>
    callAction(surface, project, "emails.preview", { ...input, includeLocations });
  const normal = await render("rest");
  const located = await render("rest", true);
  expect(normal.ok).toBe(true);
  expect(located.ok).toBe(true);
  expect((await render("mcp")).body).toEqual(normal.body);
  expect((await render("mcp", true)).body).toEqual(located.body);
  const stripped = JSON.parse(
    JSON.stringify(located.body, (key, value) => (key === "locations" ? undefined : value)),
  );
  expect(stripped).toEqual(normal.body);
});
