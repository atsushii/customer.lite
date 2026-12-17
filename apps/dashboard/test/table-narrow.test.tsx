// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import componentsCss from "../src/ui/components.css?raw";
import { Table } from "../src/ui/Table";
import { containerDeclarationsOf, declarationsOf, TOUCH } from "./css";

// A settings table whose columns do not fit a phone stacks each row instead of scrolling it
// sideways: the first cell over the others, each of them after its column's name.
const NARROW = "table-stack (max-width: 40rem)";
const narrow = (selector: string) => containerDeclarationsOf(componentsCss, selector, NARROW);

function stackedTable() {
  render(
    <Table
      caption="API keys of Acme"
      columns={["Name", "Status", "Actions"]}
      rows={[
        ["Production server", "Active", <button type="button">Revoke</button>],
        ["Old worker", "Revoked", null],
      ]}
      empty={null}
      stackWhenNarrow
    />,
  );
  return screen.getByRole("table", { name: "API keys of Acme" });
}

describe("a table that stacks on a narrow screen", () => {
  it("names each cell after the first with its column, for the stacked layout to show", () => {
    const table = stackedTable();
    const [first] = within(table).getAllByRole("row").slice(1);
    const cells = within(first!).getAllByRole("cell");
    expect(cells[0]).not.toHaveAttribute("data-label");
    expect(cells[1]).toHaveAttribute("data-label", "Status");
    expect(cells[2]).toHaveAttribute("data-label", "Actions");
    // The label is not text of the cell, so a screen reader and a test read the value alone.
    expect(cells[1]).toHaveTextContent(/^Active$/);
  });

  it("puts each labelled value in a box of its own, beside its label, and leaves an empty one empty", () => {
    const table = stackedTable();
    const [, revoked] = within(table).getAllByRole("row").slice(1);
    const cells = within(revoked!).getAllByRole("cell");
    expect(cells[0]!.querySelector(".table-cell-value")).toBeNull();
    expect(cells[1]!.querySelector(":scope > .table-cell-value")).toHaveTextContent(/^Revoked$/);
    // A revoked key's Actions: the cell has nothing to show, so the stacked row leaves it out.
    expect(cells[2]).toBeEmptyDOMElement();
  });

  it("keeps its table, header and cell roles when CSS changes how they are laid out", () => {
    const table = stackedTable();
    expect(table).toHaveAttribute("role", "table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Name", "Status", "Actions"]);
    for (const row of within(table).getAllByRole("row")) expect(row).toHaveAttribute("role", "row");
    expect(within(table).getAllByRole("cell")[1]).toHaveAttribute("role", "cell");
  });

  it("measures its frame, not the window, so it stacks beside the sidebar too", () => {
    const frame = stackedTable().closest(".table-wrap")!;
    expect(frame).toHaveClass("table-stack");
    expect(declarationsOf(componentsCss, ".table-stack")).toMatch(
      /container:\s*table-stack\s*\/\s*inline-size;/,
    );
  });

  it("on a narrow frame shows each row as a block, its labels hidden from screen readers", () => {
    // One column that may shrink below its content, so no value widens the row past the frame.
    expect(narrow(".table-stack tr")).toMatch(/display:\s*grid;/);
    expect(narrow(".table-stack tr")).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    expect(narrow(".table-stack thead")).toMatch(/clip-path:\s*inset\(50%\);/);
    const label = narrow(".table-stack td[data-label]::before");
    // The fallback, then the same text with empty alternative text for assistive technology.
    expect(label).toMatch(
      /content:\s*attr\(data-label\);\s*content:\s*attr\(data-label\)\s*\/\s*"";/,
    );
    expect(label).toMatch(/overflow-wrap:\s*anywhere;/);
    expect(label).not.toMatch(/position:\s*absolute;/);
    expect(narrow(".table-stack td[data-label]")).toMatch(/display:\s*grid;/);
    // An empty last cell, such as a revoked key's Actions, leaves no label behind; an empty
    // cell before it stays, so the cells after it stay under their own headers.
    expect(narrow(".table-stack td:last-child:empty")).toMatch(/display:\s*none;/);
    // A cell whose value renders nothing, in any column, shows no label with nothing beside it,
    // but stays for a screen reader, so the cells after it keep their headers.
    const emptyValue = narrow(".table-stack td[data-label]:has(> .table-cell-value:empty)");
    expect(emptyValue).toMatch(/clip-path:\s*inset\(50%\);/);
    expect(emptyValue).not.toMatch(/display:\s*none;/);
  });

  it("on a narrow frame wraps what kept a column wide, so nothing scrolls sideways", () => {
    // An ID or a name with no break wraps inside the cell instead of widening it.
    for (const value of [".table-stack td .author-text-mono", ".table-stack td .author-id"])
      expect(narrow(value)).toMatch(/white-space:\s*pre-wrap;\s*overflow-wrap:\s*anywhere;/);
    // An address breaks between words where it can (overflow-wrap: break-word, as in any
    // table), and inside a word only when the word alone is wider than the row.
    // Buttons and a confirmation's question wrap in the cell.
    for (const selector of [".table-stack .row-actions", ".table-stack .row-confirm"])
      expect(narrow(selector)).toMatch(/flex-wrap:\s*wrap;\s*white-space:\s*normal;/);
    // What was bounded to fit a column takes the row's width.
    for (const selector of [".table-stack .member", ".table-stack .endpoint-cell"])
      expect(narrow(selector)).toMatch(/max-width:\s*none;/);
    expect(narrow(".table-stack .revoke-confirm-question")).toMatch(/min-width:\s*0;/);
  });

  it("gives a row's buttons a 44px width on touch, as their height", () => {
    expect(declarationsOf(componentsCss, ".row-actions .button", TOUCH)).toMatch(
      /min-width:\s*2\.75rem;/,
    );
  });

  it("is a plain table without the option", () => {
    render(<Table caption="Plain" columns={["A", "B"]} rows={[["1", "2"]]} empty={null} />);
    const table = screen.getByRole("table", { name: "Plain" });
    expect(table.closest(".table-wrap")).not.toHaveClass("table-stack");
    expect(within(table).getAllByRole("cell")[1]).not.toHaveAttribute("data-label");
  });
});
