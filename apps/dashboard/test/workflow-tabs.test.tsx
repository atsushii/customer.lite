// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readWorkflowTab,
  workflowDeliveryPath,
  workflowVersionPath,
} from "../src/pages/workflows/paths";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { renderAt } from "./render";
import { PENDING, PROJECT, WELCOME, withProject } from "./workflow-fixtures";

// The workflow page's tabs (DESIGN.md, "Workflows and Workflow"): Overview, Steps, Metrics,
// Versions and Settings, each with an address, and the earlier links to its sections.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = `/workflows/${WELCOME.id}`;

function open(workflow = WELCOME, path = PAGE) {
  return renderAt(path, {
    workspaces: withProject(),
    project: createFakeProjectClient({ workflows: { [PROJECT.id]: [workflow] } }),
  });
}

// The first render of a file reads the whole workflow page, which under load can take longer than
// the default second.
const tabList = () => screen.findByRole("tablist", { name: "Workflow" }, { timeout: 5000 });

/** Each tab's words, where it goes, and whether it is selected. */
function tabsOf(list: HTMLElement): [string, string, string | null][] {
  return within(list)
    .getAllByRole("tab")
    .map((tab) => [tab.textContent!, tab.getAttribute("href")!, tab.getAttribute("aria-selected")]);
}

const selectedTab = async () =>
  within(await tabList())
    .getAllByRole("tab")
    .find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent;

describe("readWorkflowTab", () => {
  const read = (search: string, hash = "") => readWorkflowTab(new URLSearchParams(search), hash);
  it.each([
    ["", "", "overview"],
    ["tab=steps", "", "steps"],
    ["tab=metrics", "#versions", "metrics"],
    ["tab=nonsense", "#steps", "overview"],
    ["version=2&step=send", "", "steps"],
    ["step=send", "", "steps"],
    ["version=2", "#delivery", "steps"],
    ["", "#pending-approval", "overview"],
    ["", "#steps", "steps"],
    ["", "#versions", "versions"],
    ["period=30d&interval=day&tz=UTC", "#delivery", "metrics"],
    ["", "#settings", "settings"],
    ["", "#elsewhere", "overview"],
    ["", "#constructor", "overview"],
    ["", "#__proto__", "overview"],
    ["tab=constructor", "", "overview"],
  ])("reads ?%s%s as %s", (search, hash, tab) => {
    expect(read(search, hash)).toBe(tab);
  });
});

describe("the workflow page's tabs", () => {
  it("has Overview, Steps, Metrics, Runs, Versions and Settings, each a link, Overview selected", async () => {
    open();
    expect(tabsOf(await tabList())).toEqual([
      ["Overview", PAGE, "true"],
      ["Workflow", `${PAGE}?tab=steps`, "false"],
      ["Metrics", `${PAGE}?tab=metrics`, "false"],
      ["Runs", `${PAGE}?tab=runs`, "false"],
      ["Versions", `${PAGE}?tab=versions`, "false"],
      ["Settings", `${PAGE}?tab=settings`, "false"],
    ]);
    const panel = screen.getByRole("tabpanel", { name: "Overview" });
    expect(within(panel).getByRole("region", { name: "Go live" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-controls",
      panel.id,
    );
  });

  it("puts the summary, with a pending approval's tag, above the tabs outside the editor", async () => {
    const user = userEvent.setup();
    open({ ...WELCOME, pendingApproval: PENDING });
    const list = await tabList();
    for (const name of ["Metrics", "Runs", "Versions", "Settings"]) {
      await user.click(within(list).getByRole("tab", { name }));
      const summary = screen.getByRole("list", { name: "Summary" });
      expect(summary.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(summary).getByRole("link", { name: "v3 awaiting approval" })).toHaveAttribute(
        "href",
        `${PAGE}#pending-approval`,
      );
    }
  });

  it("opens the approval on Overview from the tag, keeping the period, with no entry from Overview", async () => {
    const user = userEvent.setup();
    const view = open({ ...WELCOME, pendingApproval: PENDING }, `${PAGE}?period=7d&tab=metrics`);
    await tabList();
    const tag = () =>
      within(screen.getByRole("list", { name: "Summary" })).getByRole("link", {
        name: "v3 awaiting approval",
      });
    await user.click(tag());
    expect(view.location()).toBe(`${PAGE}?period=7d#pending-approval`);
    // Again from Overview: the same view, so no new entry, and Back returns to Metrics. The tag
    // replaces the entry only once the page is rendered on Overview.
    await waitFor(() => expect(view.renderedLocation()).toBe(`${PAGE}?period=7d#pending-approval`));
    await user.click(tag());
    expect(view.location()).toBe(`${PAGE}?period=7d#pending-approval`);
    await view.back();
    await waitFor(() => expect(view.location()).toBe(`${PAGE}?period=7d&tab=metrics`));
  });

  it.each([
    ["Workflow", "steps", "Version 3 (latest)"],
    ["Metrics", "metrics", "Delivery"],
    ["Runs", "runs", "Runs"],
    ["Versions", "versions", "Version history"],
    ["Settings", "settings", "Settings"],
  ])("shows %s's panel alone, and names it in the title", async (name, tab, heading) => {
    const view = open(WELCOME, `${PAGE}?tab=${tab}`);
    const panel = await screen.findByRole("tabpanel", { name }, { timeout: 5000 });
    expect(within(panel).getByRole("heading", { level: 2, name: heading })).toBeInTheDocument();
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Go live" })).toBeNull();
    // The title is set in an effect, after the render that shows the panel.
    await waitFor(() => expect(document.title).toContain(`${name} · ${WELCOME.name}`));
    expect(view.location()).toBe(`${PAGE}?tab=${tab}`);
  });

  it("keeps the link's period, adds a history entry for each tab, and Back goes to the last", async () => {
    const user = userEvent.setup();
    const view = renderAt("/", {
      workspaces: withProject(),
      project: createFakeProjectClient({ workflows: { [PROJECT.id]: [WELCOME] } }),
    });
    await view.navigate(`${PAGE}?period=7d&interval=day&tz=UTC`);
    await user.click(within(await tabList()).getByRole("tab", { name: "Versions" }));
    expect(view.location()).toBe(`${PAGE}?period=7d&interval=day&tz=UTC&tab=versions`);
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    expect(view.location()).toBe(`${PAGE}?period=7d&interval=day&tz=UTC`);
    await view.go(-1);
    await waitFor(async () => expect(await selectedTab()).toBe("Versions"));
    await view.go(-1);
    await waitFor(async () => expect(await selectedTab()).toBe("Overview"));
    await view.go(-1);
    expect(view.location()).toBe("/");
  });

  it("keeps a tab's panel once shown, so what was done in it stays", async () => {
    const user = userEvent.setup();
    const project = createFakeProjectClient({ workflows: { [PROJECT.id]: [WELCOME] } });
    const read = vi.spyOn(project, "getMetrics");
    renderAt(PAGE, { workspaces: withProject(), project });
    const list = await tabList();
    await user.click(within(list).getByRole("tab", { name: "Metrics" }));
    await screen.findByRole("region", { name: "Delivery" });
    const reads = read.mock.calls.length;
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await user.click(screen.getByRole("tab", { name: "Metrics" }));
    expect(screen.getByRole("region", { name: "Delivery" })).toBeInTheDocument();
    expect(read.mock.calls.length).toBe(reads);
  });

  it("moves the focus between tabs with the arrow keys, Home and End, and follows on Enter or Space", async () => {
    const user = userEvent.setup();
    const view = open();
    const list = await tabList();
    const tab = (name: string) => within(list).getByRole("tab", { name });
    // Only the selected tab is in the tab order.
    expect(tabsOf(list).map(([name]) => tab(name).tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);
    tab("Overview").focus();
    await user.keyboard("{ArrowRight}");
    expect(tab("Workflow")).toHaveFocus();
    await user.keyboard("{End}");
    expect(tab("Settings")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(tab("Overview")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(tab("Settings")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(tab("Overview")).toHaveFocus();
    expect(view.location()).toBe(PAGE);
    await user.keyboard("{ArrowRight}{Enter}");
    expect(view.location()).toBe(`${PAGE}?tab=steps`);
    await user.keyboard("{ArrowRight} ");
    expect(view.location()).toBe(`${PAGE}?tab=metrics`);
    // The focus stays on the tab followed.
    expect(tab("Metrics")).toHaveFocus();
  });

  it("leaves the arrow keys with Alt, Ctrl or Meta to the browser, such as Alt+Left for Back", async () => {
    open();
    const overview = within(await tabList()).getByRole("tab", { name: "Overview" });
    overview.focus();
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) {
      for (const modifier of ["altKey", "ctrlKey", "metaKey"] as const) {
        const event = new KeyboardEvent("keydown", {
          key,
          [modifier]: true,
          bubbles: true,
          cancelable: true,
        });
        overview.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(overview).toHaveFocus();
      }
    }
  });

  it("opens Steps on the version and step a message's link names, and keeps Steps in the address", async () => {
    const view = open(WELCOME, workflowVersionPath(WELCOME.id, 1, "send"));
    await waitFor(() => expect(view.location()).toBe(`${PAGE}?tab=steps`));
    expect(await selectedTab()).toBe("Workflow");
    // The step's panel takes the focus in an effect, after the render that shows it.
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Step 2: Send email" })).toHaveFocus(),
    );
  });

  it("shows a version from Versions on Steps, with the focus on its heading", async () => {
    const user = userEvent.setup();
    const view = open(WELCOME, `${PAGE}?tab=versions`);
    await user.click(await screen.findByRole("button", { name: "Show version 1 on Workflow" }));
    await waitFor(() => expect(view.location()).toBe(`${PAGE}?tab=steps`));
    // The heading takes the focus in an effect, once Steps is rendered with the version.
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2, name: "Version 1" })).toHaveFocus(),
    );
  });

  it.each([
    ["#pending-approval", "Overview", ""],
    ["#steps", "Workflow", "?tab=steps"],
    ["#versions", "Versions", "?tab=versions"],
    ["#delivery", "Metrics", "?tab=metrics"],
    ["#settings", "Settings", "?tab=settings"],
  ])(
    "opens an earlier link to %s on %s, and names that tab in the address",
    async (hash, name, search) => {
      const view = open({ ...WELCOME, pendingApproval: PENDING }, `${PAGE}${hash}`);
      await waitFor(() => expect(view.location()).toBe(`${PAGE}${search}${hash}`));
      expect(await selectedTab()).toBe(name);
    },
  );

  it("opens the Delivery section on Metrics from a figure's link, and keeps Metrics when the period changes", async () => {
    const user = userEvent.setup();
    const link = new URLSearchParams({ period: "30d", interval: "day", tz: "UTC" });
    const path = workflowDeliveryPath(WELCOME.id, link);
    expect(path).toBe(`${PAGE}?period=30d&interval=day&tz=UTC&tab=metrics#delivery`);
    const view = open(WELCOME, path);
    expect(await selectedTab()).toBe("Metrics");
    await user.selectOptions(await screen.findByLabelText("Period"), "7d");
    await waitFor(() =>
      expect(view.location()).toBe(`${PAGE}?period=7d&interval=day&tz=UTC&tab=metrics`),
    );
    expect(await selectedTab()).toBe("Metrics");
  });

  it("keeps Metrics when the period of an earlier #delivery link changes", async () => {
    const user = userEvent.setup();
    const view = open(WELCOME, `${PAGE}?period=30d&interval=day&tz=UTC#delivery`);
    expect(await selectedTab()).toBe("Metrics");
    // The page, not only the router, at the tidied address: the period is changed from the
    // page's render, and one still at the untidied address would drop the tab.
    await waitFor(() =>
      expect(view.renderedLocation()).toBe(
        `${PAGE}?period=30d&interval=day&tz=UTC&tab=metrics#delivery`,
      ),
    );
    await user.selectOptions(await screen.findByLabelText("Period"), "7d");
    await waitFor(() =>
      expect(view.location()).toBe(`${PAGE}?period=7d&interval=day&tz=UTC&tab=metrics`),
    );
    expect(await selectedTab()).toBe("Metrics");
  });

  describe("scrolling to a section", () => {
    let scrolled: Element[];
    beforeEach(() => {
      scrolled = [];
      // jsdom has no scrollIntoView.
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
    });
    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });

    it("scrolls to the section a link names when the page opens, leaving the focus", async () => {
      open(WELCOME, `${PAGE}#versions`);
      await tabList();
      const versions = document.getElementById("versions")!;
      await waitFor(() => expect(scrolled).toEqual([versions]));
      expect(within(versions).getByRole("heading")).not.toHaveFocus();
    });

    it("leaves the focus to the step a link opens on, though the address then forgets it", async () => {
      const page = open(WELCOME, `${workflowVersionPath(WELCOME.id, 1, "send")}#steps`);
      await waitFor(() => expect(page.location()).toBe(`${PAGE}?tab=steps#steps`));
      const steps = document.getElementById("steps")!;
      // Once on opening and once on the tidied address, which is the same entry.
      await waitFor(() => expect(scrolled).toEqual([steps, steps]));
      expect(screen.getByRole("heading", { name: "Step 2: Send email" })).toHaveFocus();
    });

    it.each([
      ["pending-approval", "v3 is awaiting approval"],
      ["steps", "Version 3 (latest)"],
      ["versions", "Version history"],
      ["delivery", "Delivery"],
      ["settings", "Settings"],
    ])(
      "opens the tab of #%s and focuses its heading when a link on the page is followed to it",
      async (id, heading) => {
        const view = open({ ...WELCOME, pendingApproval: PENDING });
        await tabList();
        await view.navigate(`${PAGE}#${id}`);
        const section = await waitFor(() => {
          const element = document.getElementById(id);
          expect(element).not.toBeNull();
          return element!;
        });
        await waitFor(() => expect(scrolled).toEqual([section]));
        expect(within(section).getByRole("heading", { name: heading })).toHaveFocus();
      },
    );

    it("leaves the scroll to the browser on Back and Forward within the page", async () => {
      const view = open(WELCOME, `${PAGE}?tab=versions#versions`);
      await tabList();
      await waitFor(() => expect(scrolled).toHaveLength(1));
      // A link elsewhere, such as the Overview's, can add an entry for the same page.
      await view.navigate(`${PAGE}#delivery`);
      await waitFor(() => expect(scrolled).toHaveLength(2));
      // Back to the entry the page opened at, then Forward again, each rendered.
      await view.go(-1);
      await waitFor(() => expect(view.renderedLocation()).toBe(`${PAGE}?tab=versions#versions`));
      expect(scrolled).toHaveLength(2);
      await view.go(1);
      await waitFor(() => expect(view.renderedLocation()).toBe(`${PAGE}#delivery`));
      expect(scrolled).toHaveLength(2);
    });

    it("scrolls to the section the address names on Back to the page, as opening it does", async () => {
      const view = open(WELCOME, `${PAGE}?tab=versions#versions`);
      await tabList();
      await waitFor(() => expect(scrolled).toHaveLength(1));
      await view.navigate("/");
      // Gone from the page, so Back opens it again.
      await screen.findByRole("heading", { level: 1, name: "Overview" });
      expect(screen.queryByRole("tablist", { name: "Workflow" })).toBeNull();
      await view.go(-1);
      await tabList();
      const versions = document.getElementById("versions")!;
      await waitFor(() => expect(scrolled).toHaveLength(2));
      expect(scrolled[1]).toBe(versions);
      expect(within(versions).getByRole("heading")).not.toHaveFocus();
    });

    describe("while the page settles", () => {
      let resized: (() => void)[];
      // The page's frames, run when a test says: the browser restores a place before the next.
      let frames: Map<number, FrameRequestCallback>;
      beforeEach(() => {
        resized = [];
        vi.stubGlobal(
          "ResizeObserver",
          class {
            constructor(callback: () => void) {
              resized.push(callback);
            }
            observe() {}
            disconnect() {}
          },
        );
        frames = new Map();
        let last = 0;
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
          frames.set(++last, callback);
          return last;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
      });
      const grow = () => act(() => resized.forEach((callback) => callback()));
      const nextFrame = () =>
        act(() => {
          const now = [...frames.values()];
          frames.clear();
          now.forEach((callback) => callback(0));
        });

      /** Where the page is scrolled to, and where the Delivery section's top is in the viewport. */
      function placed(scrollY: number, top: number) {
        vi.stubGlobal("scrollY", scrollY);
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
          this: Element,
        ) {
          return { top: this.id === "delivery" ? top : 0, bottom: 0 } as DOMRect;
        });
      }

      /** The page is scrolled, and the browser tells the page so. */
      function scrolledTo(scrollY: number, top: number) {
        placed(scrollY, top);
        fireEvent.scroll(window);
      }

      /**
       * The page opened at an earlier #delivery link: it scrolls there, and again once its
       * address is tidied, which is the same entry. Here the tidy is rendered before the next
       * frame, so it cancels the scroll the opening asked for in that frame, and the settling
       * that follows is the tidied address's. (Back to the page, below, has no tidy, and keeps
       * that frame.) Those two scrolls are then forgotten, so each test counts its own.
       */
      async function opened(scrollY = 1200, top = 36) {
        placed(scrollY, top);
        const view = open(WELCOME, `${PAGE}#delivery`);
        const delivery = await screen.findByRole("region", { name: "Delivery" });
        await waitFor(() => expect(view.renderedLocation()).toBe(`${PAGE}?tab=metrics#delivery`));
        expect(scrolled).toEqual([delivery, delivery]);
        nextFrame();
        expect(scrolled).toEqual([delivery, delivery]);
        scrolled.length = 0;
        return { delivery, view };
      }

      it("scrolls again when the page grew before its scroll was reported, without anchoring", async () => {
        const { delivery } = await opened();
        // Grown above, and the browser does not hold the section (WebKit): the page is where it
        // was scrolled to, the section lower, when the scroll is reported.
        scrolledTo(1200, 76);
        grow();
        expect(scrolled).toEqual([delivery]);
      });

      it("scrolls to the section again each time the page grows", async () => {
        const { delivery } = await opened();
        // Grown above: the section is lower.
        placed(1200, 76);
        grow();
        expect(scrolled).toEqual([delivery]);
        // At the end of a page too short to put the section in place, the browser moved the page
        // down with another part of it.
        placed(1300, 120);
        grow();
        expect(scrolled).toEqual([delivery, delivery]);
      });

      it("goes on through the scrolls that leave the section where it was put", async () => {
        const { delivery } = await opened();
        // Its own scroll, or the browser holding the section as the page grew above it.
        scrolledTo(1240, 36);
        placed(1240, 76);
        grow();
        expect(scrolled).toEqual([delivery]);
      });

      it("stops when the reader scrolls, by any means", async () => {
        await opened();
        // As by find in page, or a screen reader: no input the page sees, but a scroll.
        scrolledTo(300, 936);
        placed(300, 976);
        grow();
        expect(scrolled).toEqual([]);
      });

      it("leaves the reader where they went from the end of the page, though the page then grows", async () => {
        // Landed at the end of the page, the section short of its place.
        await opened(1200, 400);
        // The reader goes 100px up; then the page grows above, and the browser keeps their place.
        scrolledTo(1100, 500);
        placed(1400, 500);
        grow();
        expect(scrolled).toEqual([]);
      });

      it("scrolls to the section again after the place the browser restores on a popstate", async () => {
        const { delivery } = await opened();
        act(() => {
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
        // Not the reader's place: the browser's, restored before the next frame.
        scrolledTo(0, 1236);
        expect(scrolled).toEqual([]);
        nextFrame();
        expect(scrolled).toEqual([delivery]);
        // And it goes on settling.
        placed(0, 1276);
        grow();
        expect(scrolled).toEqual([delivery, delivery]);
        // Until the reader scrolls, now that the browser's frame has passed.
        scrolledTo(300, 976);
        placed(300, 1016);
        grow();
        expect(scrolled).toEqual([delivery, delivery]);
      });

      it("does not scroll after a popstate once the page is gone", async () => {
        const { view } = await opened();
        act(() => {
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
        view.unmount();
        nextFrame();
        expect(scrolled).toEqual([]);
      });

      it("scrolls to the section again after the place the browser restores on Back to the page", async () => {
        const { view } = await opened();
        await view.navigate("/");
        await screen.findByRole("heading", { level: 1, name: "Overview" });
        // Back, also once a leave guard lets it go: the router opens the page within the
        // popstate, and the browser then restores a place.
        await view.go(-1);
        const delivery = await screen.findByRole("region", { name: "Delivery" });
        await waitFor(() => expect(scrolled).toEqual([delivery]));
        scrolledTo(0, 1236);
        nextFrame();
        expect(scrolled).toEqual([delivery, delivery]);
      });

      it("stops after 10 seconds", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
        try {
          await opened();
          act(() => {
            window.dispatchEvent(new PopStateEvent("popstate"));
          });
          act(() => vi.advanceTimersByTime(10_000));
          // Neither the frame after the popstate nor a growth scrolls any more.
          nextFrame();
          placed(1200, 76);
          grow();
          expect(scrolled).toEqual([]);
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });
});
