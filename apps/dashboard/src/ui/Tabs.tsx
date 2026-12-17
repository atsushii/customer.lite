// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Link, type To } from "react-router";

/** A tab: the ID it is known by, its words, and where its link goes. */
export interface TabLink<Id extends string> {
  id: Id;
  label: string;
  to: To;
}

/** The ID of a tab's element, and of its panel's, for `aria-controls` and `aria-labelledby`. */
export function tabElementId(prefix: string, id: string): string {
  return `${prefix}-tab-${id}`;
}
export function tabPanelId(prefix: string, id: string): string {
  return `${prefix}-panel-${id}`;
}

/**
 * A page's tabs (DESIGN.md, "Workflows and Workflow"), the ARIA tabs pattern with manual
 * activation: each tab is a link, so its view has an address and opens in a new browser tab too.
 * Only the selected tab is in the tab order; Left and Right move the focus between tabs, Home and
 * End to the first and the last, and Enter or Space follows the focused one. The line scrolls
 * inside itself when the tabs are wider than the page.
 */
export function Tabs<Id extends string>({
  label,
  prefix,
  tabs,
  selected,
}: {
  label: string;
  /** Prefixes the IDs of the tabs and their panels, unique on the page. */
  prefix: string;
  tabs: readonly TabLink<Id>[];
  selected: Id;
}) {
  const links = useRef<(HTMLAnchorElement | null)[]>([]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // With Alt, Ctrl or Meta held, the keys are the browser's, such as Alt+Left for Back.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = links.current.findIndex((link) => link === document.activeElement);
    if (at === -1) return;
    const last = tabs.length - 1;
    if (event.key === " ") {
      // A link follows on Enter only: Space would scroll the page.
      event.preventDefault();
      links.current[at]?.click();
      return;
    }
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (at - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    links.current[next]?.focus();
  }

  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab, index) => {
        const isSelected = tab.id === selected;
        return (
          <Link
            key={tab.id}
            ref={(element) => {
              links.current[index] = element;
            }}
            id={tabElementId(prefix, tab.id)}
            role="tab"
            to={tab.to}
            aria-selected={isSelected}
            // Only the selected tab's panel is sure to be rendered.
            aria-controls={isSelected ? tabPanelId(prefix, tab.id) : undefined}
            tabIndex={isSelected ? 0 : -1}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}

/**
 * A tab's panel, hidden unless its tab is selected. The page that uses it should render a panel
 * from the time its tab is first selected, so its reads wait until then, and keep it, so what it
 * holds, such as a change made in it or a confirmation under way, outlives a visit to another tab
 * (WorkflowDetail.tsx). `Tabs` points only the selected tab at its panel, which is then rendered.
 */
export function TabPanel({
  prefix,
  id,
  selected,
  children,
}: {
  prefix: string;
  id: string;
  selected: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="tab-panel"
      role="tabpanel"
      id={tabPanelId(prefix, id)}
      aria-labelledby={tabElementId(prefix, id)}
      hidden={!selected}
    >
      {children}
    </div>
  );
}
