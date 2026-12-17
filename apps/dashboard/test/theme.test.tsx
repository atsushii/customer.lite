// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseTheme, currentTheme, followOtherTabs, THEMES } from "../src/ui/theme";
// Read as text, to run it as the page does.
import bootScript from "../public/theme.js?raw";
import { renderAt } from "./render";

// The theme a person chooses (DESIGN.md, "Theme"): System, Light or Dark, remembered in this
// browser. public/theme.js applies it before the first paint; the dashboard reads and
// changes it afterwards. Both must agree on where it is kept and how it is shown.

/** Runs public/theme.js as the page's `<head>` does, before anything else. */
function runBootScript() {
  new Function(bootScript)();
}

const root = document.documentElement;

// As src/main.tsx does once when the dashboard starts.
followOtherTabs();

beforeEach(() => {
  localStorage.clear();
  delete root.dataset.theme;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete root.dataset.theme;
});

describe("the theme", () => {
  it("is System when nothing was chosen in this browser", () => {
    runBootScript();
    expect(root.dataset.theme).toBeUndefined();
    expect(currentTheme()).toBe("system");
  });

  it.each(THEMES.filter((theme) => theme !== "system"))(
    "is restored on the next page load as it was chosen last time: %s",
    (theme) => {
      chooseTheme(theme);
      delete root.dataset.theme; // a new page load

      runBootScript();

      expect(root.dataset.theme).toBe(theme);
      expect(currentTheme()).toBe(theme);
    },
  );

  it("goes back to following the system when System is chosen", () => {
    chooseTheme("light");
    chooseTheme("system");
    delete root.dataset.theme;

    runBootScript();

    expect(root.dataset.theme).toBeUndefined();
    expect(currentTheme()).toBe("system");
  });

  it("ignores a stored value that is not a theme", () => {
    localStorage.setItem("customer-lite.theme", "sepia");
    runBootScript();
    expect(root.dataset.theme).toBeUndefined();
    expect(currentTheme()).toBe("system");
  });

  it("follows the system when storage cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage is off");
    });
    expect(runBootScript).not.toThrow();
    expect(root.dataset.theme).toBeUndefined();
  });

  it("still changes the page when storage cannot be written, until the next load", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage is full");
    });
    expect(() => chooseTheme("dark")).not.toThrow();
    expect(root.dataset.theme).toBe("dark");
  });
});

describe("the theme in a tab without the sidebar", () => {
  it("follows a choice made in another tab, and shows it once the sidebar appears", async () => {
    act(() => {
      localStorage.setItem("customer-lite.theme", "dark");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "customer-lite.theme", newValue: "dark" }),
      );
    });
    expect(root.dataset.theme).toBe("dark");

    renderAt("/");
    const group = await screen.findByRole("group", { name: "Theme" });
    expect(within(group).getByRole("radio", { name: "Dark" })).toBeChecked();
  });

  it("reads the choice again when the page comes back from the back/forward cache", () => {
    localStorage.setItem("customer-lite.theme", "light");
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(root.dataset.theme).toBe("light");
  });
});

describe("the theme choice in the sidebar", () => {
  it("follows a choice made in another tab of this browser", async () => {
    renderAt("/");
    const group = await screen.findByRole("group", { name: "Theme" });

    act(() => {
      localStorage.setItem("customer-lite.theme", "dark");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "customer-lite.theme", newValue: "dark" }),
      );
    });
    expect(root.dataset.theme).toBe("dark");
    // The sidebar can be on screen before it subscribes to the theme: useSyncExternalStore
    // subscribes in an effect, which can run after findByRole returns, and then reads the theme
    // again. It is subscribed from here on, so the steps below check right after each change.
    await waitFor(() => expect(within(group).getByRole("radio", { name: "Dark" })).toBeChecked());

    act(() => {
      localStorage.removeItem("customer-lite.theme");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "customer-lite.theme", newValue: null }),
      );
    });
    expect(root.dataset.theme).toBeUndefined();
    expect(within(group).getByRole("radio", { name: "System" })).toBeChecked();

    // Another tab chose Light, then cleared the whole storage.
    act(() => {
      localStorage.setItem("customer-lite.theme", "light");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "customer-lite.theme", newValue: "light" }),
      );
    });
    expect(root.dataset.theme).toBe("light");
    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
    });
    expect(root.dataset.theme).toBeUndefined();
    expect(within(group).getByRole("radio", { name: "System" })).toBeChecked();
  });

  it("offers System, Light and Dark, with System chosen until another is", async () => {
    renderAt("/");
    const group = await screen.findByRole("group", { name: "Theme" });
    const options = within(group).getAllByRole("radio");
    expect(options.map((option) => option.getAttribute("value"))).toEqual([
      "system",
      "light",
      "dark",
    ]);
    const system = within(group).getByRole("radio", { name: "System" });
    expect(system).toBeChecked();
    // The radios are hidden from sight only, so the keyboard reaches them.
    system.focus();
    expect(system).toHaveFocus();
  });

  it("changes the theme at once and remembers it in this browser", async () => {
    const user = userEvent.setup();
    const view = renderAt("/");
    const group = await screen.findByRole("group", { name: "Theme" });

    await user.click(within(group).getByRole("radio", { name: "Dark" }));

    expect(root.dataset.theme).toBe("dark");
    expect(localStorage.getItem("customer-lite.theme")).toBe("dark");
    view.unmount();

    // A new page load: the attribute is gone until public/theme.js sets it again.
    delete root.dataset.theme;
    runBootScript();
    renderAt("/");
    const again = await screen.findByRole("group", { name: "Theme" });
    expect(within(again).getByRole("radio", { name: "Dark" })).toBeChecked();
  });

  it("is kept after signing out: it belongs to the browser, not the user", async () => {
    const user = userEvent.setup();
    renderAt("/");
    const group = await screen.findByRole("group", { name: "Theme" });
    await user.click(within(group).getByRole("radio", { name: "Light" }));

    await user.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(screen.queryByRole("group", { name: "Theme" })).toBeNull());
    expect(localStorage.getItem("customer-lite.theme")).toBe("light");
    expect(root.dataset.theme).toBe("light");
  });
});
