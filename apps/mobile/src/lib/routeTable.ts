import type { ReactNode } from "react";
import type { Gate, Me } from "./access";

// The route table type, and the table itself (filled in by src/screens/registry.tsx when the app starts). Kept apart from the
// registry so the shell can read it without importing every screen.

export type Section = "ess" | "people" | "time" | "payroll" | "admin";
export const SECTION_LABEL: Record<Section, string> = { ess: "My work", people: "People", time: "Time and leave", payroll: "Payroll", admin: "Administration" };

export interface RouteArgs {
  me: Me;
  params: Record<string, string>;
  query: Record<string, string>;
}
export interface RouteDef {
  pattern: string;
  label: string;
  section: Section;
  /** Shown in the menu (otherwise it is a screen reached from another). */
  menu?: boolean;
  /** Ionicons name for the menu. */
  icon?: string;
  gate: Gate;
  render: (a: RouteArgs) => ReactNode;
}

export const table: { routes: RouteDef[] } = { routes: [] };

export const parseQuery = (path: string): Record<string, string> => {
  const q = path.split("?")[1] ?? "";
  const out: Record<string, string> = {};
  for (const part of q.split("&").filter(Boolean)) {
    const [k = "", v = ""] = part.split("=");
    out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " "));
  }
  return out;
};
