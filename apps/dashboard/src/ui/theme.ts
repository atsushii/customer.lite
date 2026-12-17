// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The theme a person chooses (DESIGN.md, "Theme"), remembered in this browser. A chosen
 * theme is `data-theme` on the root, which sets `color-scheme` in tokens.css, so every
 * `light-dark()` token follows it; System is no attribute. public/theme.js applies the
 * stored choice before the first paint, with the same key and values as this file.
 */
export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_LABEL: Record<Theme, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

const STORAGE_KEY = "customer-lite.theme";

const isTheme = (value: string | undefined): value is Theme =>
  (THEMES as readonly (string | undefined)[]).includes(value);

/** The theme the page shows now, as public/theme.js or the last choice left it. */
export function currentTheme(): Theme {
  const theme = document.documentElement.dataset.theme;
  return isTheme(theme) ? theme : "system";
}

const watchers = new Set<() => void>();

/** Calls `onChange` whenever the page's theme changes, until the returned function is called. */
export function watchTheme(onChange: () => void): () => void {
  watchers.add(onChange);
  return () => {
    watchers.delete(onChange);
  };
}

/** Shows `theme` on this page. */
function show(theme: Theme): void {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
  for (const onChange of watchers) onChange();
}

/** Shows the choice stored in this browser, or System. */
function showStored(): void {
  let stored: string | undefined;
  try {
    stored = localStorage.getItem(STORAGE_KEY) ?? undefined;
  } catch {
    stored = undefined;
  }
  show(isTheme(stored) ? stored : "system");
}

/** Shows `choice` at once and remembers it in this browser. */
export function chooseTheme(choice: Theme): void {
  show(choice);
  try {
    if (choice === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // The page shows the choice, but the next load shows what was stored before.
  }
}

/**
 * Follows a choice made in another tab of this browser, on every page, so a tab left open
 * neither shows the old theme nor stores it back. Called once, when the dashboard starts.
 * A page restored from the back/forward cache missed those changes, so it reads the choice again.
 */
export function followOtherTabs(): void {
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY || event.key === null) showStored();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) showStored();
  });
}
