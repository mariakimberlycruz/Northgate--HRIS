import { useMemo } from "react";
import { request } from "../lib/api";
import { SelectField, useLoad } from "./kit";

// Things several staff screens need (same as apps/web/src/staff/shared.tsx): organisation lists as id-to-name lookups, the people the
// signed-in person may see, and the payroll rules-status check behind the "unverified" banner.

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
  category?: string | null;
}
export type OrgKindPath = "companies" | "branches" | "departments" | "cost-centers" | "job-grades" | "positions";
export const ORG_KIND_PATHS: OrgKindPath[] = ["companies", "branches", "departments", "cost-centers", "job-grades", "positions"];
export type OrgLists = Record<OrgKindPath, OrgItem[]>;
export const orgLabel = (i: OrgItem): string => (i.title ?? i.name ?? i.code) + (i.code ? ` (${i.code})` : "");
export const orgOpts = (list: OrgItem[]) => list.map((i) => ({ value: i.id, label: orgLabel(i) }));

/** All six organisation lists. A person without `org.read` gets empty lists, not an error screen. */
export function useOrg(enabled = true) {
  return useLoad<OrgLists>(async () => {
    const out: OrgLists = { companies: [], branches: [], departments: [], "cost-centers": [], "job-grades": [], positions: [] };
    if (!enabled) return out;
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

export interface PersonLite {
  id: string;
  employeeNo: string;
  firstName: string;
  lastName: string;
  status?: string;
  dateHired?: string;
  separatedOn?: string | null;
}
/** The people the signed-in person may see (the API decides), capped at 200 as the list API is. */
export function usePeople(enabled = true) {
  const people = useLoad(() => (enabled ? request<{ items: PersonLite[]; total?: number }>("GET", "/v1/employees?limit=200") : Promise.resolve({ items: [] as PersonLite[], total: 0 })), [enabled]);
  const list = people.data?.items ?? [];
  const name = useMemo(() => new Map(list.map((p) => [p.id, `${p.firstName} ${p.lastName}`])), [list]);
  return { ...people, list, nameOf: (id: string | null | undefined) => (id ? (name.get(id) ?? "") : "") };
}

/** Names from the directory (anyone with directory.read), for screens that only have employee ids. */
export function useDirectoryNames() {
  const d = useLoad(() => request<{ items: Array<{ id: string; name: string }> }>("GET", "/v1/directory?limit=200").catch(() => ({ items: [] })), []);
  const map = useMemo(() => new Map((d.data?.items ?? []).map((p) => [p.id, p.name])), [d.data]);
  return (id: string | null | undefined) => (id ? (map.get(id) ?? "") : "");
}

export function EmployeePicker({ value, onChange, label = "Employee", people }: { value: string; onChange: (id: string) => void; label?: string; people: PersonLite[] }) {
  return <SelectField label={label} value={value} onChange={onChange} options={people.map((p) => ({ value: p.id, label: `${p.firstName} ${p.lastName} (${p.employeeNo})` }))} empty="Choose an employee" />;
}

let rulesCache: { at: number; unverified: string[] | null } | null = null;
/** Rule keys in use that no payroll specialist has verified (cached 20 s). null: could not be checked. */
export function useRulesStatus(enabled: boolean) {
  return useLoad<string[] | null>(async () => {
    if (!enabled) return [];
    if (rulesCache && Date.now() - rulesCache.at < 20_000) return rulesCache.unverified;
    let u: string[] | null;
    try {
      u = (await request<{ unverified: string[] }>("GET", "/v1/payroll/rules-status")).unverified;
    } catch {
      u = null;
    }
    rulesCache = { at: Date.now(), unverified: u };
    return u;
  }, [enabled]);
}
