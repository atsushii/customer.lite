// SPDX-License-Identifier: AGPL-3.0-only
// Applies the theme chosen in this browser before the first paint (DESIGN.md, "Theme").
// Keeps the key and values of src/ui/theme.ts, which cannot be imported here.
try {
  const theme = localStorage.getItem("customer-lite.theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {
  // Storage is off: the dashboard follows the system.
}
