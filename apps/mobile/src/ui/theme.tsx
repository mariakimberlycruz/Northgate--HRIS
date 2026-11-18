import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform, useColorScheme, useWindowDimensions, type TextStyle } from "react-native";
import { prefs } from "../lib/api";

// Design system "Adaptive Split" (UI concept 07, chosen 2026-11-18): slate neutrals, one blue action colour, status colours used only
// for status. One set of tokens for iOS, Android and the web; the layout adapts to the window (see useLayout below).

export interface Palette {
  mode: "dark" | "light";
  bg: string;
  surface: string;
  surface2: string;
  border: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;
  info: string;
  infoSoft: string;
  ok: string;
  okSoft: string;
  bar: string;
  /** The sidebar on tablets and the web: dark slate in both themes. */
  side: string;
  sideText: string;
  sideMuted: string;
  sideActive: string;
  sideHover: string;
  focus: string;
}

export const LIGHT: Palette = {
  mode: "light",
  bg: "#F6F8FB",
  surface: "#FFFFFF",
  surface2: "#F1F5F9",
  border: "#E2E8F0",
  text: "#0F172A",
  muted: "#5B6B82",
  faint: "#8492A6",
  accent: "#2563EB",
  accentText: "#FFFFFF",
  accentSoft: "#EFF6FF",
  warn: "#B45309",
  warnSoft: "#FEF3C7",
  danger: "#B91C1C",
  dangerSoft: "#FEE2E2",
  info: "#4338CA",
  infoSoft: "#E0E7FF",
  ok: "#15803D",
  okSoft: "#DCFCE7",
  bar: "#E2E8F0",
  side: "#0F172A",
  sideText: "#E2E8F0",
  sideMuted: "#94A3B8",
  sideActive: "#1E3A8A",
  sideHover: "#1E293B",
  focus: "#2563EB",
};
export const DARK: Palette = {
  mode: "dark",
  bg: "#0B1220",
  surface: "#111A2E",
  surface2: "#17233A",
  border: "#25334D",
  text: "#E5EBF5",
  muted: "#9AA8BE",
  faint: "#6E7D96",
  accent: "#60A5FA",
  accentText: "#0B1220",
  accentSoft: "rgba(96,165,250,0.14)",
  warn: "#FBBF24",
  warnSoft: "rgba(251,191,36,0.14)",
  danger: "#F87171",
  dangerSoft: "rgba(248,113,113,0.14)",
  info: "#A5B4FC",
  infoSoft: "rgba(165,180,252,0.16)",
  ok: "#4ADE80",
  okSoft: "rgba(74,222,128,0.14)",
  bar: "#25334D",
  side: "#080D18",
  sideText: "#E5EBF5",
  sideMuted: "#8A98AF",
  sideActive: "#1E3A8A",
  sideHover: "#141D30",
  focus: "#60A5FA",
};

/** Code-like text only (audit actions, keys). Figures use the normal font with tabular digits (NUM). */
export const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" });
// Text uses each platform's own UI font (SF Pro on iOS, Roboto on Android, the system UI font in the browser): no font files to ship.
/** Digits that line up in columns. */
export const NUM: TextStyle = { fontVariant: ["tabular-nums"] };

// ---------------------------------------------------------------------------------------------------------------------
// Layout: phone (< 768), tablet (768–1199: icon rail), desktop (≥ 1200: full sidebar). Same screens at every size.
// ---------------------------------------------------------------------------------------------------------------------

export type Size = "phone" | "tablet" | "desktop";
export const sizeOf = (width: number): Size => (width >= 1200 ? "desktop" : width >= 768 ? "tablet" : "phone");
export function useLayout() {
  const { width, height } = useWindowDimensions();
  const size = sizeOf(width);
  return { width, height, size, wide: size !== "phone", desktop: size === "desktop" };
}

type Choice = "system" | "dark" | "light";
const Ctx = createContext<{ c: Palette; choice: Choice; setChoice: (c: Choice) => void; toggle: () => void }>({ c: LIGHT, choice: "system", setChoice: () => {}, toggle: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [choice, setChoiceState] = useState<Choice>("system");
  useEffect(() => {
    void prefs.get("theme").then((v) => {
      if (v === "dark" || v === "light" || v === "system") setChoiceState(v);
    });
  }, []);
  const value = useMemo(() => {
    const mode = choice === "system" ? (system === "dark" ? "dark" : "light") : choice;
    const setChoice = (v: Choice) => {
      setChoiceState(v);
      void prefs.set("theme", v);
    };
    return { c: mode === "light" ? LIGHT : DARK, choice, setChoice, toggle: () => setChoice(mode === "light" ? "dark" : "light") };
  }, [choice, system]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useTheme = () => useContext(Ctx);
