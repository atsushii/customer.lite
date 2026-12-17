// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import componentsCss from "../src/ui/components.css?raw";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Message, MessagesQuery } from "../src/project/project-client";
import { ADA, BEN, DELIVERED, SKIPPED } from "./customer-fixtures";
import { declarationsOf, TOUCH } from "./css";
import { deferred, precedes, renderAt, stubWorkspaces } from "./render";
import { DAY, PROJECT, T0, withProject } from "./workflow-fixtures";

// The Messages page (DESIGN.md, "Customers, Customer, Message and Events"): the project's
// messages a link's filters name, newest first, a page at a time on Load more.

// 22 Nov 2026, noon UTC: the last 30 days in UTC are 24 Oct to 22 Nov.
const NOW = Date.UTC(2026, 10, 22, 12);
const FROM = Date.UTC(2026, 9, 24);
const TO = Date.UTC(2026, 10, 23);

// The browser is in Auckland (UTC+13 in November), so a period said in the browser's zone, and
// one said in the link's, read differently.
const BROWSER_ZONE = "Pacific/Auckland";

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...resolvedOptions.call(this), timeZone: BROWSER_ZONE };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** Bounced: Ben's message of wf_welcome v3. */
const BOUNCED: Message = {
  ...DELIVERED,
  id: "msg_3",
  customerId: BEN.id,
  workflowId: "wf_welcome",
  version: 3,
  deliveryStatus: "bounced",
  facts: { ...DELIVERED.facts, deliveredAt: null, bouncedAt: T0 + 4 * DAY },
  createdAt: T0 + 4 * DAY,
  updatedAt: T0 + 4 * DAY,
};

/** Of no known workflow: its run was gone when workflows were first recorded. */
const ORPHAN: Message = {
  ...DELIVERED,
  id: "msg_4",
  workflowId: null,
  version: null,
  createdAt: T0 + 5 * DAY,
  updatedAt: T0 + 5 * DAY,
};

/** The fake with PROJECT holding `messages`, and every query listMessages was asked. */
function seeded(messages: Message[] = [DELIVERED, SKIPPED, BOUNCED, ORPHAN], scanLimit?: number) {
  const project = createFakeProjectClient({
    messages: { [PROJECT.id]: messages },
    ...(scanLimit === undefined ? {} : { messageScanLimit: scanLimit }),
  });
  const listMessages = vi.spyOn(project, "listMessages");
  const asked = () => listMessages.mock.calls.map(([, query]) => query);
  return { project, asked, listMessages };
}

const table = () => screen.findByRole("table", { name: "Messages" });

/** The line of the filters in words, once the list is read. */
async function filterLine() {
  return (await screen.findByRole("link", { name: "Show all messages" })).closest("p")!;
}

/** The text of the filter line before its link to all messages. */
async function filterWords() {
  return (await filterLine()).textContent!.replace(/ · Show all messages$/, "");
}

function rows(of: HTMLElement) {
  return within(of).getAllByRole("row").slice(1);
}

function cells(row: HTMLElement) {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

describe("Messages", () => {
  it("lists the project's messages newest first, with the customer, workflow, step, state and delivery", async () => {
    const { project, asked } = seeded();
    renderAt("/messages", { workspaces: withProject(), project });
    const list = await table();
    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
      // The outcome first, so it stays in view where the table scrolls, and first under the time where it stacks.
    ).toEqual(["Created", "State", "Delivery", "Customer", "Workflow", "Step"]);
    // On a narrow frame each message is a block, its values after their column's name.
    expect(list.closest(".table-wrap")).toHaveClass("table-stack");
    expect(within(list).getAllByRole("cell")[1]).toHaveAttribute("data-label", "State");
    expect(rows(list).map((row) => cells(row).slice(1))).toEqual([
      // A message whose run had ended before workflows were recorded has no workflow; a step's
      // link also says, to a screen reader, which workflow and version it opens.
      ["Accepted", "Delivered", ADA.id, "Not recorded", "send-welcome"],
      ["Accepted", "Bounced", BEN.id, "wf_welcome v3", "send-welcome, in wf_welcome v3"],
      ["Skipped: unsubscribed", "None", ADA.id, "welcome v1", "send-reminder, in welcome v1"],
      ["Accepted", "Delivered", ADA.id, "welcome v1", "send-welcome, in welcome v1"],
    ]);
    expect(asked()).toEqual([{}]);
  });

  it("links each message, its customer and its workflow, with names that say what they open", async () => {
    const { project } = seeded();
    renderAt("/messages", { workspaces: withProject(), project });
    const second = rows(await table())[1]!;
    const links = within(second).getAllByRole("link");
    expect(links).toHaveLength(4);
    const [message, customer, workflow, step] = links;
    expect(message).toHaveAttribute("href", `/messages/${BOUNCED.id}`);
    // Two messages of the same minute and step to two customers have different names.
    expect(message).toHaveAccessibleName(/^Message of \S.*, step send-welcome, to user_ben$/);
    expect(customer).toHaveAttribute("href", `/customers/${BEN.id}`);
    expect(workflow).toHaveAttribute("href", "/workflows/wf_welcome?version=3");
    expect(step).toHaveAttribute("href", "/workflows/wf_welcome?version=3&step=send-welcome");
    // The workflow and its version stay on one line, so the column is not ragged on a phone.
    expect(workflow).toHaveClass("workflow-version");
    expect(workflow).toHaveTextContent("wf_welcome v3");
    expect(declarationsOf(componentsCss, ".workflow-version")).toMatch(/white-space:\s*nowrap;/);
  });

  describe("engagement in the Delivery column", () => {
    const at = T0 + DAY;
    /** DELIVERED with the given first-time engagement facts, as its own message. */
    function engaged(id: string, facts: Partial<Message["facts"]>, created: number): Message {
      return {
        ...DELIVERED,
        id,
        runId: `run_${id}`,
        facts: { ...DELIVERED.facts, ...facts },
        createdAt: created,
        updatedAt: created,
      };
    }

    // Newest first, so the rows come in this order.
    const MESSAGES = [
      engaged(
        "msg_all",
        { firstOpenAt: at, firstHumanOpenAt: at, firstClickAt: at, firstHumanClickAt: at },
        T0 + 9 * DAY,
      ),
      // A person's open outranks a machine's click.
      engaged(
        "msg_human_open",
        { firstOpenAt: at, firstHumanOpenAt: at, firstClickAt: at },
        T0 + 8 * DAY,
      ),
      engaged("msg_machine_click", { firstOpenAt: at, firstClickAt: at }, T0 + 7 * DAY),
      engaged("msg_machine_open", { firstOpenAt: at }, T0 + 6 * DAY),
      // Opened before the provider reported a delivery.
      {
        ...engaged("msg_no_result", { firstOpenAt: at, firstHumanOpenAt: at }, T0 + 5 * DAY),
        deliveryStatus: null,
      },
      engaged("msg_none", {}, T0 + 4 * DAY),
    ];

    /** The Delivery cell of each row. */
    async function deliveryCells() {
      return rows(await table()).map((row) => within(row).getAllByRole("cell")[2]!);
    }

    /** What a sighted reader sees in a Delivery cell: the delivery, then the line under it. */
    function seen(cell: HTMLElement) {
      const copy = cell.cloneNode(true) as HTMLElement;
      copy.querySelectorAll(".visually-hidden").forEach((hidden) => hidden.remove());
      const engagement = copy.querySelector(".engagement");
      engagement?.remove();
      return [copy.textContent, engagement?.textContent ?? null];
    }

    /** What a screen reader hears in a Delivery cell. */
    function heard(cell: HTMLElement) {
      const copy = cell.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[aria-hidden='true']").forEach((hidden) => hidden.remove());
      return copy.textContent;
    }

    it("adds the strongest engagement after the delivery, a person's before a machine's, each an estimate", async () => {
      const { project } = seeded(MESSAGES);
      renderAt("/messages", { workspaces: withProject(), project });
      const cellsOf = await deliveryCells();
      expect(cellsOf.map(seen)).toEqual([
        ["Delivered", "clicked (human, est.)"],
        ["Delivered", "opened (human, est.)"],
        ["Delivered", "clicked (machine, est.)"],
        ["Delivered", "opened (machine, est.)"],
        ["None", "opened (human, est.)"],
        // No recorded open is not evidence that no one read it: nothing is said.
        ["Delivered", null],
      ]);
      // The engagement is a muted line of its own under the delivery, so a row that has one is
      // not ragged beside a row that has none, and no other column is squeezed.
      expect(cellsOf[0]!.querySelector(".engagement")).toHaveClass("muted");
      expect(declarationsOf(componentsCss, ".engagement")).toMatch(/display:\s*block;/);
      expect(declarationsOf(componentsCss, ".engagement")).toMatch(/white-space:\s*nowrap;/);
      // A screen reader hears it after a comma, and the word for the abbreviation.
      expect(heard(cellsOf[0]!)).toBe("Delivered, clicked (human, estimate)");
      expect(screen.queryByText(/not opened/i)).toBeNull();
    });

    it("says under the table why engagement is an estimate, only when a row shows one", async () => {
      const { project } = seeded(MESSAGES);
      renderAt("/messages", { workspaces: withProject(), project });
      await table();
      expect(
        screen.getByText(
          "\"est.\" marks an estimate. Opens are estimates: Apple Mail with its privacy protections on loads the image whether or not the email is read, so those opens count as a machine's, and human opens undercount Apple Mail readers. Mail apps that block images record no open. A quick open or click during the prefetch window (60 seconds by default after acceptance) can count as a machine's even when a person acted. Human clicks are estimates too: some link scanners cannot be told from a person yet, so their clicks count as a person's. Each message shows its strongest: a human click, a human open, a machine click, then a machine open.",
        ),
      ).toBeInTheDocument();
    });

    it("explains open estimates on a filtered page even when no row matches", async () => {
      const { project } = seeded([]);
      renderAt("/messages?engagement=sent_human_opened", { workspaces: withProject(), project });
      await screen.findByText("No messages match these filters");
      expect(screen.getByText(/60 seconds by default/)).toBeInTheDocument();
    });

    it("says nothing of estimates when no row shows engagement", async () => {
      const { project } = seeded([DELIVERED, SKIPPED]);
      renderAt("/messages", { workspaces: withProject(), project });
      await table();
      expect(screen.queryByText(/are estimates/)).toBeNull();
    });
  });

  it("says there are no messages yet when the project has none", async () => {
    const { project } = seeded([]);
    renderAt("/messages", { workspaces: withProject(), project });
    expect(await screen.findByText("No messages yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Load more/ })).toBeNull();
  });

  describe("filtered by its link", () => {
    const LINK = `/messages?engagement=bounced&workflowId=wf_welcome&version=3&from=${FROM}&to=${TO}&tz=UTC`;

    it("asks messages.list for the link's filters", async () => {
      const { project, asked } = seeded();
      renderAt(LINK, { workspaces: withProject(), project });
      await table();
      expect(asked()).toEqual([
        { engagement: "bounced", workflowId: "wf_welcome", version: 3, from: FROM, to: TO },
      ]);
    });

    it("says the filters in words above the list, with a link to all messages", async () => {
      const { project } = seeded();
      renderAt(LINK, { workspaces: withProject(), project });
      const list = await table();
      const all = screen.getByRole("link", { name: "Show all messages" });
      expect(all).toHaveAttribute("href", "/messages");
      const words = all.closest("p")!;
      expect(words).toHaveTextContent(
        "Bounced · from wf_welcome (v3) · Oct 24 to Nov 22, 2026 · Show all messages",
      );
      expect(within(words).getByText("wf_welcome")).toHaveAttribute("data-author-text", "tinted");
      expect(precedes(words, list)).toBe(true);
    });

    it("leaves out the workflow column when the link names the workflow", async () => {
      const { project } = seeded();
      renderAt(LINK, { workspaces: withProject(), project });
      const list = await table();
      expect(
        within(list)
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual(["Created", "State", "Delivery", "Customer", "Step"]);
      expect(rows(list).map((row) => cells(row)[3])).toEqual([BEN.id]);
    });

    it("keeps each message's version when the link names the workflow but no version", async () => {
      const { project } = seeded();
      renderAt("/messages?workflowId=welcome", { workspaces: withProject(), project });
      const list = await table();
      expect(
        within(list)
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual(["Created", "State", "Delivery", "Customer", "Version", "Step"]);
      expect(rows(list).map((row) => cells(row)[4])).toEqual(["v1", "v1"]);
    });

    it("says a version was not recorded, as it says of a workflow", async () => {
      const { project, listMessages } = seeded();
      listMessages.mockResolvedValue({
        items: [{ ...DELIVERED, version: null }],
        nextCursor: null,
      });
      renderAt("/messages?workflowId=welcome", { workspaces: withProject(), project });
      const list = await table();
      expect(rows(list).map((row) => cells(row)[4])).toEqual(["Not recorded"]);
    });

    // Each link to the words above its list. Codes this build does not know are shown as given.
    it.each([
      [
        "a step",
        "workflowId=wf_welcome&stepId=send-welcome",
        "from wf_welcome · step send-welcome",
      ],
      ["a reason with no state", "reason=unsubscribed", "Any state: unsubscribed"],
      ["an unknown state and reason", "state=paused&reason=new_reason", "paused: new_reason"],
      ["an unknown engagement", "engagement=converted", "converted"],
      ["a customer", `customerId=${ADA.id}`, `to ${ADA.id}`],
      // ADR 0012: a message whose outcome is unknown is never said to be not sent.
      ["an unknown outcome", "state=unknown", "Outcome unknown (may have been sent)"],
      [
        "a failure of unknown outcome",
        "state=failed&reason=outcome_unknown",
        "Failed: the outcome stayed unknown (may have been sent)",
      ],
      ["another failure", "state=failed&reason=rejected", "Failed: it was rejected"],
    ])("says %s in words", async (_, query, words) => {
      const { project, listMessages } = seeded();
      // As a newer server would answer, one that knows codes this build does not.
      listMessages.mockResolvedValue({ items: [BOUNCED], nextCursor: null });
      renderAt(`/messages?${query}`, { workspaces: withProject(), project });
      expect(await filterWords()).toBe(words);
    });

    it("says a period's days in the zone the link names, across a change of clock", async () => {
      const { project } = seeded();
      // Berlin's last 30 days to 22 Nov: summer time ends on 25 Oct, inside them.
      const from = Date.UTC(2026, 9, 23, 22);
      const to = Date.UTC(2026, 10, 22, 23);
      renderAt(`/messages?from=${from}&to=${to}&tz=Europe/Berlin`, {
        workspaces: withProject(),
        project,
      });
      expect(await filterWords()).toBe("Oct 24 to Nov 22, 2026");
    });

    it("says a period's days in the browser's zone when the link names none", async () => {
      const { project } = seeded();
      renderAt(`/messages?from=${FROM}&to=${TO}`, { workspaces: withProject(), project });
      // 24 Oct 00:00 to 23 Nov 00:00 UTC is 24 Oct 13:00 to 23 Nov 13:00 in Auckland.
      expect(await filterWords()).toBe("Oct 24 to Nov 23, 2026");
    });

    // A link changed by hand: its period is not an instant a page can say in days. The page says
    // it as the link names it, and leaves the refusal to the server.
    it.each([
      ["not numbers", "abc", "abc"],
      ["past the dates a browser has", "0", "9000000000000000"],
      ["far past them", "1e300", "2e300"],
    ])(
      "says a period whose bounds are %s as the link names it, and stays usable",
      async (_, from, to) => {
        const { project } = seeded();
        renderAt(`/messages?state=skipped&from=${from}&to=${to}`, {
          workspaces: withProject(),
          project,
        });
        expect(await filterWords()).toBe(
          `Skipped · the period from ${from} to ${to}, as the link names it`,
        );
        expect(screen.getByRole("group", { name: "Filters" })).toBeInTheDocument();
        expect(
          (screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement)
            .selectedOptions[0]!.textContent,
        ).toBe("As the link names it");
      },
    );

    it("says a version that is not a number as the link names it", async () => {
      const { project } = seeded();
      renderAt("/messages?workflowId=wf_welcome&version=abc", {
        workspaces: withProject(),
        project,
      });
      expect(await filterWords()).toBe("from wf_welcome (version abc)");
    });

    it("reads an empty tz as none, and says the days in the browser's zone", async () => {
      const { project } = seeded();
      renderAt(`/messages?from=${FROM}&to=${TO}&tz=`, { workspaces: withProject(), project });
      expect(await filterWords()).toBe("Oct 24 to Nov 23, 2026");
    });

    // ADR 0012: a message whose outcome is unknown is never shown as not sent.
    it("says a listed message of unknown outcome may have been sent", async () => {
      const { project } = seeded([
        { ...DELIVERED, id: "msg_u", state: "unknown", deliveryStatus: null },
        { ...SKIPPED, id: "msg_f", state: "failed", reason: "outcome_unknown" },
      ]);
      renderAt("/messages", { workspaces: withProject(), project });
      expect(rows(await table()).map((row) => cells(row)[1])).toEqual([
        "Failed: the outcome stayed unknown (may have been sent)",
        "Outcome unknown (may have been sent)",
      ]);
    });

    it("says a period's days in UTC, and that it does, when the link's zone is not one it knows", async () => {
      const { project } = seeded();
      renderAt(`/messages?from=${FROM}&to=${TO}&tz=Not/AZone`, {
        workspaces: withProject(),
        project,
      });
      expect(await filterWords()).toBe(
        "Oct 24 to Nov 22, 2026 (in UTC: the link's time zone is not known)",
      );
    });

    it("says a state with its reason, and a customer, in words", async () => {
      const { project } = seeded();
      renderAt(`/messages?state=skipped&reason=unsubscribed&customerId=${ADA.id}`, {
        workspaces: withProject(),
        project,
      });
      await table();
      expect(
        screen.getByRole("link", { name: "Show all messages" }).closest("p"),
      ).toHaveTextContent(`Skipped: unsubscribed · to ${ADA.id}`);
    });

    it("says no message matches, apart from a project with none, and offers all messages", async () => {
      const { project } = seeded();
      renderAt("/messages?engagement=complained", { workspaces: withProject(), project });
      expect(await screen.findByText("No messages match these filters")).toBeInTheDocument();
      expect(screen.queryByText("No messages yet")).toBeNull();
      expect(screen.getByRole("link", { name: "Show all messages" })).toHaveAttribute(
        "href",
        "/messages",
      );
    });

    it("says which filters the server refuses, keeps the line of filters, and offers all messages", async () => {
      const { project } = seeded();
      renderAt(`/messages?engagement=converted&from=${TO}&to=${FROM}`, {
        workspaces: withProject(),
        project,
      });
      expect(await screen.findByText("The list does not take these filters")).toBeInTheDocument();
      expect(screen.queryByRole("table")).toBeNull();
      const issues = screen.getByRole("list", { name: "What the server refused" });
      expect(
        within(issues)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual(["engagement: Invalid option", "to: must be after from"]);
      expect(await filterLine()).toHaveTextContent(/^converted · /);
      expect(screen.getAllByRole("link", { name: "Show all messages" })).toHaveLength(1);
      // The description does not say these filters select messages: they select none.
      expect(
        screen.getByText("The project's messages, newest first, and what happened to each."),
      ).toBeInTheDocument();
    });

    it("keeps Show all messages on one line, and 44px tall on touch", () => {
      expect(declarationsOf(componentsCss, ".message-filters a")).toMatch(/white-space:\s*nowrap;/);
      expect(declarationsOf(componentsCss, ".message-filters a", TOUCH)).toMatch(
        /min-height:\s*2\.75rem;/,
      );
    });
  });

  describe("a page at a time", () => {
    /** Six bounced messages under 20 delivered ones, newest first, read 10 at a time. */
    const many: Message[] = Array.from({ length: 26 }, (_, n) => ({
      ...DELIVERED,
      id: `msg_${String(n).padStart(3, "0")}`,
      ...(n < 6
        ? {
            deliveryStatus: "bounced" as const,
            facts: { ...DELIVERED.facts, bouncedAt: T0 + n },
          }
        : {}),
      createdAt: T0 + n,
      updatedAt: T0 + n,
    }));

    // While nothing is listed, the empty state says the result, and the status only what a click did.
    it("says when the pages read matched none, and Load more reads one older page a click", async () => {
      const user = userEvent.setup();
      const { project, listMessages } = seeded(many, 10);
      renderAt("/messages?engagement=bounced", { workspaces: withProject(), project });
      expect(
        await screen.findByText("None of the messages read so far match these filters"),
      ).toBeInTheDocument();
      expect(
        screen.getByText("Older messages may match. Load more reads them."),
      ).toBeInTheDocument();
      // It never reads on by itself.
      expect(listMessages).toHaveBeenCalledTimes(1);
      const more = screen.getByRole("button", { name: "Load more messages" });

      await user.click(more);
      expect(await screen.findByText("Read the next older messages.")).toHaveAttribute(
        "role",
        "status",
      );
      expect(screen.getAllByText(/none|None/)).toHaveLength(1);
      expect(listMessages).toHaveBeenCalledTimes(2);

      await user.click(more);
      await waitFor(() =>
        expect(rows(screen.getByRole("table", { name: "Messages" }))).toHaveLength(6),
      );
      expect(listMessages).toHaveBeenCalledTimes(3);
      expect(screen.getByText("All 6 messages shown.")).toHaveAttribute("role", "status");
      expect(listMessages.mock.calls.map(([, query]) => query.cursor)).toEqual([
        undefined,
        "fake:10",
        "fake:20",
      ]);
    });

    it("says when the last page read added none, and hands the focus to that line", async () => {
      const user = userEvent.setup();
      // The six bounced are the newest, so the pages after the first match none.
      const newestBounced = many.map((message, n) => ({
        ...message,
        facts: { ...DELIVERED.facts, bouncedAt: n >= 20 ? T0 + n : null },
      }));
      const { project } = seeded(newestBounced, 10);
      renderAt("/messages?engagement=bounced", { workspaces: withProject(), project });
      const more = await screen.findByRole("button", { name: "Load more messages" });
      await user.click(more);
      await screen.findByText(
        /None of the next messages read matched\. Load more reads older ones\./,
      );
      await user.click(more);
      const line = await screen.findByText(
        "All 6 messages shown. None of the next messages read matched, and there are no older ones.",
      );
      expect(screen.queryByRole("button", { name: /Load more/ })).toBeNull();
      await waitFor(() => expect(line).toHaveFocus());
    });

    it("says no message matches once it has read to the oldest one, and the status what the click did", async () => {
      const user = userEvent.setup();
      const { project } = seeded(many, 10);
      renderAt("/messages?engagement=complained", { workspaces: withProject(), project });
      const more = await screen.findByRole("button", { name: "Load more messages" });
      await user.click(more);
      await screen.findByText("Read the next older messages.");
      await user.click(more);
      const line = await screen.findByText("Read to the oldest message.");
      expect(screen.getByText("No messages match these filters")).toBeInTheDocument();
      expect(screen.getAllByText(/none|None|No messages/)).toHaveLength(1);
      await waitFor(() => expect(line).toHaveFocus());
    });

    it("sends the link's filters with each page's cursor", async () => {
      const user = userEvent.setup();
      const { project, asked } = seeded(many, 10);
      renderAt("/messages?engagement=bounced", { workspaces: withProject(), project });
      await user.click(await screen.findByRole("button", { name: "Load more messages" }));
      await waitFor(() => expect(asked()).toHaveLength(2));
      expect(asked()[1]).toEqual({
        engagement: "bounced",
        cursor: "fake:10",
      } satisfies MessagesQuery);
    });

    it("reads afresh from the first page on another link, and drops the rows and words of the last", async () => {
      const user = userEvent.setup();
      // Bounced: the 5th and 15th newest of 30, so each of the first two pages has one.
      const some = many.map((message, n) => ({
        ...message,
        facts: { ...DELIVERED.facts, bouncedAt: n === 24 || n === 14 ? T0 + n : null },
      }));
      const { project, asked } = seeded(some, 10);
      renderAt("/messages?engagement=bounced", { workspaces: withProject(), project });
      await user.click(await screen.findByRole("button", { name: "Load more messages" }));
      await waitFor(() =>
        expect(rows(screen.getByRole("table", { name: "Messages" }))).toHaveLength(2),
      );
      expect(screen.getByText("Showing 2 messages.")).toBeInTheDocument();

      await user.click(screen.getByRole("link", { name: "Show all messages" }));
      await waitFor(() => expect(asked()).toHaveLength(3));
      expect(asked()[2]).toEqual({});
      await waitFor(() =>
        expect(rows(screen.getByRole("table", { name: "Messages" }))).toHaveLength(10),
      );
      expect(screen.getByText("Showing 10 messages.")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Show all messages" })).toBeNull();
      expect(screen.queryByText("Bounced", { selector: ".message-filters *" })).toBeNull();
      expect(screen.getByRole("combobox", { name: "Delivery or engagement" })).toHaveValue("");
    });
  });

  describe("its states", () => {
    it("says it is loading, politely", async () => {
      const { project } = seeded();
      const late = deferred<never>();
      vi.spyOn(project, "listMessages").mockReturnValue(late.promise);
      renderAt("/messages", { workspaces: withProject(), project });
      expect(await screen.findByText("Loading the messages…")).toBeInTheDocument();
      expect(screen.getByText("Loading the messages…").closest("[role=status]")).toHaveAttribute(
        "aria-live",
        "polite",
      );
    });

    it("says it could not load, and Try again reads again", async () => {
      const user = userEvent.setup();
      const { project, listMessages } = seeded();
      listMessages.mockRejectedValueOnce(new Error("offline"));
      renderAt("/messages", { workspaces: withProject(), project });
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not load the messages");
      await user.click(within(alert).getByRole("button", { name: "Try again" }));
      expect(await table()).toBeInTheDocument();
    });

    it("says the workspace has no project yet", async () => {
      renderAt("/messages", {
        workspaces: stubWorkspaces({ listProjects: () => Promise.resolve([]) }),
        project: seeded().project,
      });
      expect(await screen.findByText("No project yet")).toBeInTheDocument();
    });

    it("reads in the workspace's project, and a forbidden read says why", async () => {
      const { project, listMessages } = seeded();
      listMessages.mockRejectedValue(new ProjectError("forbidden"));
      renderAt("/messages", { workspaces: withProject(), project });
      expect(await screen.findByRole("alert")).toHaveTextContent(/Your role in this workspace/);
      expect(listMessages.mock.calls[0]![0]).toBe(PROJECT.id);
    });
  });

  // On touch a linked figure can be pressed over a button's height. In a table the link is that
  // tall; among the Delivery figures only its press area grows, so it stays level with the others.
  it("gives a figure linked to its messages a 44px press area on touch", () => {
    expect(declarationsOf(componentsCss, ".table .figure-link", TOUCH)).toMatch(
      /min-height:\s*2\.75rem;/,
    );
    const figure = declarationsOf(componentsCss, ".delivery-figures .figure-link", TOUCH);
    expect(figure).toMatch(/position:\s*relative;/);
    expect(figure).not.toMatch(/display:|min-height:/);
    expect(declarationsOf(componentsCss, ".delivery-figures .figure-link::after", TOUCH)).toMatch(
      /height:\s*2\.75rem;/,
    );
  });

  // DESIGN.md: a linked figure is underlined, with its count in the text colour, so it does not
  // outweigh the figures beside it.
  it("keeps a linked figure in the text colour, underlined", () => {
    const link = declarationsOf(componentsCss, ".figure-link");
    expect(link).toMatch(/color:\s*inherit;/);
    expect(link).toMatch(/text-decoration-line:\s*underline;/);
  });
});
