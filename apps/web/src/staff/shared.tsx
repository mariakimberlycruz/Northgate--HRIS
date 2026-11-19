import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { request } from "../api";
import { SelectField } from "../kit";
import { Field, useLoad } from "../ui";
import { readSpreadsheet, SPREADSHEET_ACCEPT } from "../sheet";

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
  /** A job grade's level group (D249). */
  category?: JobLevel | null;
}

/** A job grade's level group (D249); the grade's rank is the level number. */
export type JobLevel = "rank_and_file" | "supervisory" | "managerial" | "executive";
export const JOB_LEVELS: Array<{ value: JobLevel; label: string }> = [
  { value: "rank_and_file", label: "Rank and file" },
  { value: "supervisory", label: "Supervisory" },
  { value: "managerial", label: "Managerial" },
  { value: "executive", label: "Executive" },
];
/** "Supervisory · Level 3"; "Level 3" when the group is not set. */
export const levelLabel = (category: JobLevel | null | undefined, rank: number | null | undefined): string =>
  [JOB_LEVELS.find((l) => l.value === category)?.label, rank !== null && rank !== undefined ? `Level ${rank}` : null].filter(Boolean).join(" · ");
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

/**
 * A file picker for the bulk uploads (D229): Excel (.xlsx, .xlsm), OpenDocument (.ods), CSV or tab-separated text. The file is turned into CSV
 * text in the browser and handed to `onText`; a file that cannot be read is said under the field.
 */
export function SpreadsheetField({ label, hint, onText }: { label: string; hint?: string; onText: (csv: string, fileName: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <Field label={label} hint={hint ?? "Excel (.xlsx), OpenDocument (.ods) or CSV. Nothing changes until you have checked it."} error={error}>
      {(p) => (
        <input
          {...p}
          type="file"
          accept={SPREADSHEET_ACCEPT}
          onChange={async (e) => {
            const input = e.currentTarget;
            const f = input.files?.[0];
            if (!f) return;
            setError(null);
            try {
              onText(await readSpreadsheet(f), f.name);
            } catch (err) {
              setError(err instanceof Error ? err.message : "The file could not be read.");
              input.value = "";
            }
          }}
        />
      )}
    </Field>
  );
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

export interface PersonLite {
  id: string;
  employeeNo: string;
  firstName: string;
  lastName: string;
  /** Their sign-in account, when they have one. */
  userId?: string | null;
}

/** The people the signed-in person may see (the API decides), as options for a picker and a name lookup. Capped at 200, as the list API is. */
export function usePeople() {
  const people = useLoad(() => request<{ items: PersonLite[] }>("GET", "/v1/employees?limit=200"), []);
  const list = people.data?.items ?? [];
  const name = useMemo(() => new Map(list.map((p) => [p.id, `${p.firstName} ${p.lastName}`])), [list]);
  return { ...people, list, nameOf: (id: string | null | undefined) => (id ? (name.get(id) ?? "") : "") };
}

export function EmployeePicker({ value, onChange, label = "Employee", people }: { value: string; onChange: (id: string) => void; label?: string; people: PersonLite[] }) {
  return <SelectField label={label} value={value} onChange={onChange} options={people.map((p) => ({ value: p.id, label: `${p.firstName} ${p.lastName} (${p.employeeNo})` }))} empty="Choose an employee" />;
}
