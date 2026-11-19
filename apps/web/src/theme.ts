// Light (concept 03, the default) or dark. The choice is kept in this browser only; the page reads it before the first paint (main.tsx).
export type Theme = "dark" | "light";
const KEY = "ng.theme";
export function savedTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "dark" || v === "light") return v;
  } catch {
    /* private mode */
  }
  return "light";
}
export function applyTheme(t: Theme): void {
  document.documentElement.dataset["theme"] = t;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* optional */
  }
}
