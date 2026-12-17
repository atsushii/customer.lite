// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
// Read as text: vitest.config.ts keeps this stylesheet's content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";
import { SummaryItem } from "../src/ui/layout";
import { Table } from "../src/ui/Table";
import { AuthorId, AuthorText, RawJson } from "../src/workflows";
import { ADA, customerProject } from "./customer-fixtures";
import { renderAt } from "./render";
import { PROJECT, TRIAL, WELCOME, definition, withProject } from "./workflow-fixtures";
import { cellUnder } from "./table-cell";
import { createFakeProjectClient } from "../src/project/fake-project-client";

// DESIGN.md, Author text: tinted wherever it shares a place with the dashboard's own words;
// plain only in a place that holds author values alone and is labelled so.

/** How the author text holding `text` is marked: "tinted", "plain", or null when it is not author text. */
function markOf(text: string, container: HTMLElement = document.body): string | null {
  const element = within(container).getByText(text).closest("[data-author-text]");
  return element?.getAttribute("data-author-text") ?? null;
}

describe("AuthorText", () => {
  it("is tinted among the dashboard's words, which is the default", () => {
    render(
      <p>
        No workflow <AuthorText>None</AuthorText> here.
      </p>,
    );
    expect(markOf("None")).toBe("tinted");
  });

  it("is plain among author values in a table column and in a summary item's value", () => {
    render(
      <>
        <Table
          caption="Things"
          columns={["Name"]}
          rows={[[<AuthorText among="author-values">in a column</AuthorText>]]}
          empty={null}
        />
        <ul>
          <SummaryItem label="Email">
            <AuthorText among="author-values">in a summary</AuthorText>
          </SummaryItem>
        </ul>
      </>,
    );
    for (const text of ["in a column", "in a summary"]) {
      expect(markOf(text)).toBe("plain");
    }
  });

  it("is tinted even when it says author values, outside a labelled place", () => {
    render(
      <>
        <p>
          Sent to <AuthorText among="author-values">Delivered</AuthorText>
        </p>
        <Table
          caption="Things"
          columns={["Name"]}
          rows={[]}
          empty={<AuthorText among="author-values">No rows yet</AuthorText>}
        />
        <ul>
          <li>
            <span>Label</span>
            <AuthorText among="author-values">beside a label</AuthorText>
          </li>
        </ul>
      </>,
    );
    for (const text of ["Delivered", "No rows yet", "beside a label"]) {
      expect(markOf(text)).toBe("tinted");
    }
  });

  it("stays tinted in a labelled place unless the call site says author values", () => {
    render(
      <Table
        caption="Attributes"
        columns={["Value"]}
        rows={[
          [<AuthorText>null</AuthorText>],
          // A block is always tinted: plain, it would lose its edge among the rows.
          [
            <AuthorText among="author-values" block>
              a body
            </AuthorText>,
          ],
        ]}
        empty={null}
      />,
    );
    expect(markOf("null")).toBe("tinted");
    expect(markOf("a body")).toBe("tinted");
  });

  it("isolates every piece for bidirectional text, tinted or plain, and never renders HTML", () => {
    const markup = '<img src=x onerror="alert(1)">‮detrevni';
    const { container } = render(
      <>
        <AuthorText>{markup}</AuthorText>
        <Table
          caption="Things"
          columns={["Name"]}
          rows={[[<AuthorText among="author-values">{markup}</AuthorText>]]}
          empty={null}
        />
        <AuthorText block>{markup}</AuthorText>
        <AuthorId>{markup}</AuthorId>
        <RawJson summary="Raw" value={{ note: markup }} />
      </>,
    );
    expect(container.querySelector("img")).toBeNull();
    // JSON says what it is, so it is not marked as author text; it is isolated all the same.
    const json = container.querySelector("details > :not(summary)")!;
    expect(json).not.toHaveAttribute("data-author-text");
    const pieces = [...container.querySelectorAll("[data-author-text], [data-author-id]"), json];
    expect(pieces).toHaveLength(5);
    for (const piece of pieces) {
      expect(piece.tagName === "BDI" || piece.getAttribute("dir") === "auto").toBe(true);
    }
  });

  it("shows what would not show in a machine value, plain or tinted, and in an ID", () => {
    render(
      <>
        <AuthorText mono>{"signup​"}</AuthorText>
        <Table
          caption="Things"
          columns={["Event"]}
          rows={[
            [
              <AuthorText among="author-values" mono>
                {"sign‮up "}
              </AuthorText>,
            ],
          ]}
          empty={null}
        />
        <AuthorId>{"wf 1"}</AuthorId>
      </>,
    );
    expect(markOf("signup⟨U+200B⟩")).toBe("tinted");
    expect(markOf("sign⟨U+202E⟩up⟨U+0020⟩")).toBe("plain");
    expect(screen.getByText("wf⟨U+00A0⟩1").tagName).toBe("BDI");
  });

  it("shows the characters of a value with nothing to see, so its place and its link are not empty", () => {
    render(
      <Table
        caption="Things"
        columns={["Name"]}
        rows={[
          [<AuthorText among="author-values"> </AuthorText>],
          [<AuthorText>{"\u200B\u3164"}</AuthorText>],
          [<AuthorText>{"\uFE0F\u2800"}</AuthorText>],
          [<AuthorText among="author-values">a name</AuthorText>],
        ]}
        empty={null}
      />,
    );
    expect(markOf("⟨U+0020⟩")).toBe("plain");
    expect(markOf("⟨U+200B⟩⟨U+3164⟩")).toBe("tinted");
    expect(markOf("⟨U+FE0F⟩⟨U+2800⟩")).toBe("tinted");
    // A name with something to see is shown as written.
    expect(markOf("a name")).toBe("plain");
  });

  it("keeps an ID and an event name on one line in a table, except a workflow's ID under its name", () => {
    const whole = componentsCss.indexOf(".table td .author-text-mono,\n.table td .author-id {");
    const wraps = componentsCss.indexOf(".table td .workflow-cell .author-id {");
    expect(whole).toBeGreaterThan(-1);
    // The exception comes later, so it wins.
    expect(wraps).toBeGreaterThan(whole);
    const rule = (start: number) => componentsCss.slice(start, componentsCss.indexOf("}", start));
    expect(rule(whole)).toMatch(/white-space:\s*pre;/);
    expect(rule(wraps)).toMatch(/white-space:\s*pre-wrap;/);
    expect(rule(wraps)).toMatch(/overflow-wrap:\s*anywhere;/);
  });

  it("keeps an edge on the tint that forced colours paint, so the tint is not the only mark", () => {
    const tinted =
      /\.author-text\[data-author-text="tinted"\]\s*\{([^}]*)\}/.exec(componentsCss)?.[1] ?? "";
    expect(tinted).toMatch(/background:\s*var\(--surface-muted\)/);
    expect(tinted).toMatch(/border:\s*1px solid transparent/);
  });
});

describe("Author text that imitates the dashboard's words", () => {
  const IMITATIONS = ["Workflow not found", "None", "Live"];

  function workflowProject(name: string, event = "signup.completed") {
    return createFakeProjectClient({
      workflows: {
        [PROJECT.id]: [
          {
            ...WELCOME,
            name,
            versions: [{ createdAt: 0, definition: definition(event, "Welcome") }],
            liveVersion: null,
            status: "draft",
          },
          TRIAL,
        ],
      },
    });
  }

  it.each(IMITATIONS)("is tinted as a workflow's page heading: %s", async (name) => {
    renderAt("/workflows/wf_welcome", {
      workspaces: withProject(),
      project: workflowProject(name),
    });
    const heading = await screen.findByRole("heading", { level: 1, name });
    expect(markOf(name, heading)).toBe("tinted");
  });

  it("differs from the dashboard's own heading of the same words", async () => {
    renderAt("/workflows/wf_missing", {
      workspaces: withProject(),
      project: workflowProject("x"),
    });
    const heading = await screen.findByRole("heading", { level: 1, name: "Workflow not found" });
    expect(heading.querySelector("[data-author-text]")).toBeNull();
    // The ID in the sentence under it is the address bar's, so it is tinted too.
    expect(markOf("wf_missing")).toBe("tinted");
  });

  it.each(IMITATIONS)("is tinted in the editor's heading sentence: %s", async (name) => {
    renderAt("/workflows/wf_welcome/edit", {
      workspaces: withProject(),
      project: workflowProject(name),
    });
    const heading = await screen.findByRole("heading", { level: 1, name: `Edit ${name}` });
    expect(markOf(name, heading)).toBe("tinted");
  });

  it("is tinted in the sentences of In short and of the flow", async () => {
    renderAt("/workflows/wf_welcome", {
      workspaces: withProject(),
      project: workflowProject("Welcome series", "None"),
    });
    const inShort = await screen.findByRole("region", { name: "In short" });
    expect(markOf("None", inShort)).toBe("tinted");
    fireEvent.click(screen.getByRole("tab", { name: "Workflow" }));
    const flow = await screen.findByRole("list", { name: "Workflow steps" });
    expect(markOf("None", flow)).toBe("tinted");
  });

  it("is plain in its column of the Workflows table, where the dashboard's None is muted", async () => {
    renderAt("/workflows", {
      workspaces: withProject(),
      project: workflowProject("None", "None"),
      settings: { sendApprovalRequired: true },
    });
    const table = await screen.findByRole("table", { name: "Workflows" });
    const row = (await within(table).findByText("wf_welcome")).closest("tr")!;
    // The name, the dashboard's nothing pending, the trigger event, then its no live version.
    const nones = ["Workflow", "Pending approval", "Trigger event", "Live version"].map((header) =>
      within(cellUnder(row, header)).getByText("None"),
    );
    expect(nones.map((none) => none.getAttribute("data-author-text"))).toEqual([
      "plain",
      null,
      "plain",
      null,
    ]);
    expect([nones[1], nones[3]].every((none) => none!.classList.contains("muted"))).toBe(true);
  });

  it("is tinted as a string attribute, which shares its column with the dashboard's JSON", async () => {
    renderAt(`/customers/${ADA.id}`, {
      workspaces: withProject(),
      project: customerProject({
        customers: [{ ...ADA, email: "No email", attributes: { text: "null", json: null } }],
      }),
    });
    const summary = await screen.findByRole("list", { name: "Summary" });
    const email = within(summary).getByText("No email");
    expect(email).toHaveAttribute("data-author-text", "plain");
    expect(email).not.toHaveClass("muted");
    fireEvent.click(screen.getByRole("tab", { name: "Attributes" }));
    const table = await screen.findByRole("table", { name: "Attributes" });
    const [string, json] = within(table).getAllByText("null");
    expect(string).toHaveAttribute("data-author-text", "tinted");
    expect(json!.closest("[data-author-text]")).toBeNull();
  });

  it("is tinted as a customer's page heading", async () => {
    const id = "Customer not found";
    renderAt(`/customers/${encodeURIComponent(id)}`, {
      workspaces: withProject(),
      project: customerProject({ customers: [{ ...ADA, id }] }),
    });
    const heading = await screen.findByRole("heading", { level: 1, name: id });
    expect(markOf(id, heading)).toBe("tinted");
  });

  it("is tinted under the heading while the page it names is still loading", async () => {
    const never = () => new Promise<never>(() => {});
    renderAt("/customers/Customer%20not%20found", {
      workspaces: withProject(),
      project: { ...customerProject(), getCustomer: never },
    });
    await screen.findByRole("heading", { level: 1, name: "Customer" });
    expect(markOf("Customer not found")).toBe("tinted");
  });

  it("is tinted under the heading while the workflow it names is still loading", async () => {
    const never = () => new Promise<never>(() => {});
    renderAt("/workflows/None", {
      workspaces: withProject(),
      project: { ...workflowProject("x"), getWorkflow: never },
    });
    await screen.findByRole("heading", { level: 1, name: "Workflow" });
    expect(markOf("None")).toBe("tinted");
  });

  it("is tinted in the sentence that says no customer has the ID", async () => {
    renderAt("/customers/None", { workspaces: withProject(), project: customerProject() });
    const heading = await screen.findByRole("heading", { level: 1, name: "Customer not found" });
    expect(heading.querySelector("[data-author-text]")).toBeNull();
    expect(markOf("None")).toBe("tinted");
  });
});
