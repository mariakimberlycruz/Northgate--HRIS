// The 201 file (D269, D272): the employee's personnel-file checklist. Pure helpers (no React Native) shared by the employee's own
// "My 201 file" screen and HR's "201 file" tab on the employee profile, so they are unit tested with `npm test`.

export type File201Status = "missing" | "uploaded" | "verified" | "expiring" | "expired";
export type Tone = "accent" | "ok" | "warn" | "danger" | "info" | "muted";

export interface File201Item {
  documentTypeId: string;
  code: string;
  name: string;
  category: string;
  required: boolean;
  sensitive: boolean;
  hasExpiry: boolean;
  status: File201Status;
  documentId: string | null;
  title: string | null;
  currentVersion: number | null;
  expiresOn: string | null;
  verifiedAt: string | null;
  verifiedByName: string | null;
  requestId: string | null;
}
export interface File201 {
  employeeId: string;
  required: number;
  complete: number;
  percent: number;
  items: File201Item[];
}
export interface DocRequest {
  id: string;
  documentTypeId: string;
  documentTypeCode: string;
  documentTypeName: string;
  note: string | null;
  dueOn: string | null;
  status: "open" | "fulfilled" | "cancelled";
  documentId: string | null;
  createdAt: string;
}

/** The API's category order (CATEGORIES_201 in platform/documents). */
export const CATEGORY_ORDER = ["hiring", "identity", "government_tax", "education", "medical", "family", "employment", "discipline", "separation", "other"];
const CATEGORY_LABEL: Record<string, string> = {
  hiring: "Hiring",
  identity: "Identity",
  government_tax: "Government and tax",
  education: "Education",
  medical: "Medical",
  family: "Family",
  employment: "Employment",
  discipline: "Discipline",
  separation: "Separation",
  other: "Other",
};
export const categoryLabel = (c: string): string => CATEGORY_LABEL[c] ?? (c ? c.replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase()) : "Other");

/** The checklist grouped by category, in the API's category order (unknown categories last), keeping the items' own order. */
export function groupByCategory<T extends { category: string }>(items: T[]): Array<{ category: string; label: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const it of items) groups.set(it.category, [...(groups.get(it.category) ?? []), it]);
  const rank = (c: string) => {
    const i = CATEGORY_ORDER.indexOf(c);
    return i < 0 ? CATEGORY_ORDER.length : i;
  };
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([category, list]) => ({ category, label: categoryLabel(category), items: list }));
}

const STATUS: Record<File201Status, { label: string; tone: Tone }> = {
  missing: { label: "Missing", tone: "danger" },
  uploaded: { label: "Waiting for HR to verify", tone: "info" },
  verified: { label: "Verified", tone: "ok" },
  expiring: { label: "Expiring soon", tone: "warn" },
  expired: { label: "Expired", tone: "danger" },
};
export const statusText = (s: string): string => STATUS[s as File201Status]?.label ?? s;
export const statusToneOf = (s: string): Tone => STATUS[s as File201Status]?.tone ?? "muted";

/** "3 of 5 verified" (only verified and expiring-soon documents count, and only required ones). */
export const completionLine = (f: Pick<File201, "required" | "complete">): string =>
  f.required === 0 ? "Nothing is required yet" : `${f.complete} of ${f.required} verified`;

/** HR may verify an uploaded document, never one in their own 201 file (the API refuses that too). */
export const canVerify = (item: Pick<File201Item, "status" | "documentId">, ownFile: boolean): boolean => !ownFile && item.status === "uploaded" && item.documentId !== null;

/** HR may ask for a missing or expired document when nothing is asked for yet. */
export const canRequest = (item: Pick<File201Item, "status" | "requestId">): boolean => item.requestId === null && (item.status === "missing" || item.status === "expired");

/** Open requests, oldest due date first (no due date last). */
export const openRequests = (list: DocRequest[]): DocRequest[] =>
  list.filter((r) => r.status === "open").sort((a, b) => (a.dueOn ?? "9999-12-31").localeCompare(b.dueOn ?? "9999-12-31") || a.createdAt.localeCompare(b.createdAt));

/** The warning text a regularization may come back with when the 201 file is incomplete (D269). */
export const file201Warning = (r: unknown): string | null => {
  const w = (r as { warnings?: Array<{ code?: string; message?: string }> } | null)?.warnings;
  return w?.find((x) => x.code === "file201_incomplete")?.message ?? null;
};
