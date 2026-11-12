import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "../api";
import { useLoad } from "../ui";

// Things several staff screens need: the organisation lists as id-to-name lookups, a debounced value, and reading a file in the browser.

export interface OrgItem {
  id: string;
  code: string;
  name?: string;
  title?: string;
  companyId?: string | null;
  parentId?: string | null;
  headEmployeeId?: string | null;
  departmentId?: string | null;
  jobGradeId?: string | null;
  headcount?: number | null;
  status?: string;
  rank?: number;
}
export type OrgKindPath = "companies" | "branches" | "departments" | "cost-centers" | "job-grades" | "positions";
export const ORG_KIND_PATHS: OrgKindPath[] = ["companies", "branches", "departments", "cost-centers", "job-grades", "positions"];

export type OrgLists = Record<OrgKindPath, OrgItem[]>;
export const orgLabel = (i: OrgItem): string => (i.title ?? i.name ?? i.code) + (i.code ? ` (${i.code})` : "");

/** Loads all six organisation lists once. A person without `org.read` gets empty lists, not an error screen. */
export function useOrg(enabled = true) {
  return useLoad<OrgLists>(async () => {
    const empty: OrgLists = { companies: [], branches: [], departments: [], "cost-centers": [], "job-grades": [], positions: [] };
    if (!enabled) return empty;
    const out = { ...empty };
    await Promise.all(
      ORG_KIND_PATHS.map(async (k) => {
        try {
          out[k] = (await request<{ items: OrgItem[] }>("GET", `/v1/org/${k}`)).items;
        } catch {
          out[k] = [];
        }
      }),
    );
    return out;
  }, [enabled]);
}

export const nameIn = (list: OrgItem[] | undefined, id: string | null | undefined): string => {
  if (!id) return "";
  const i = list?.find((x) => x.id === id);
  return i ? (i.title ?? i.name ?? i.code) : "";
};

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** The text of a chosen file. */
export function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsText(file);
  });
}

/** The bytes of a chosen file as base64 text, for the upload calls. */
export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? "").replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });
}

/** Runs `fn` after `ms` unless cancelled; used to clear a revealed value on a timer. */
export function useTimeout(): { set: (fn: () => void, ms: number) => void; clear: () => void } {
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (t.current) clearTimeout(t.current);
    t.current = null;
  }, []);
  useEffect(() => clear, [clear]);
  return {
    clear,
    set: (fn, ms) => {
      clear();
      t.current = setTimeout(fn, ms);
    },
  };
}
