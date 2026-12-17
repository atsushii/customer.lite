// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useSyncExternalStore } from "react";
import { chooseTheme, currentTheme, THEME_LABEL, THEMES, watchTheme } from "../ui/theme";

/** System, Light or Dark, as radios: one tab stop, arrow keys between them, and the choice announced. */
export function ThemeChoice() {
  const theme = useSyncExternalStore(watchTheme, currentTheme);
  const name = useId();
  return (
    <fieldset className="theme-choice">
      <legend>Theme</legend>
      <div className="theme-options">
        {THEMES.map((choice) => (
          <label key={choice} className="theme-option">
            <input
              className="visually-hidden"
              type="radio"
              name={name}
              value={choice}
              checked={theme === choice}
              onChange={() => chooseTheme(choice)}
            />
            {THEME_LABEL[choice]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
