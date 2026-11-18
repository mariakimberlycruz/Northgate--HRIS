// Dark (the UI concept's own) or light. The choice is kept in this browser only; the page reads it before the first paint (main.tsx).
export type Theme = "dark" | "light";
const KEY = "ng.theme";
export function savedTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "dark" || v === "light") return v;
  } catch {
    /* private mode */
  }
  return "dark";
}
export function applyTheme(t: Theme): void {
  document.documentElement.dataset["theme"] = t;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* optional */
  }
}
