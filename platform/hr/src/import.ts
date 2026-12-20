import { recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden } from "@northgate/validation";
import { businessDate, CURRENT_EMPLOYMENT, loadScope } from "./access.js";
import { CsvError, parseCsv } from "./csv.js";
import type { EmployeeService } from "./employees.js";
import { LEVEL_WORDS, parseLevel, type JobLevel } from "./org.js";
import { EMPLOYMENT_TYPES } from "./validation.js";

export interface ImportRowReport {
  /** 1-based line in the uploaded file. */
  line: number;
  employeeNo?: string;
  /** The person's name as the file gives it (D237), so HR sees who a problem is about, not only a line number. */
  name?: string;
  errors: string[];
}

export interface ImportReport {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  /** One entry per rejected row. */
  rows: ImportRowReport[];
  /**
   * Department and position codes in the file that are not on file yet, with the lines that use them (D233). HR chooses for each:
   * add it as new, or use one that exists; the choices come back as `resolve`.
   */
  newCodes?: { department: NewCode[]; position: NewCode[] };
}
export interface NewCode {
  code: string;
  lines: number[];
}

/** What HR chose for a new department or position code (D233): add it, or use an existing one instead. */
export type CodeChoice = { action: "create"; name: string } | { action: "use"; id: string };
export type CodeChoices = { department?: Record<string, CodeChoice>; position?: Record<string, CodeChoice> };
const NEW_KINDS = ["department", "position"] as const;

/** Adds a department or position inside the import's transaction (OrgService), when HR chose "add it as new". */
export interface OrgCreator {
  assertManage(tx: Tx, principal: Principal): Promise<void>;
  createIn(tx: Tx, tenantId: string, principal: Principal, kind: "department" | "position" | "job_grade", input: unknown): Promise<Record<string, any>>;
}

/** Reads `resolve` from the request: { department?: { CODE: { action: "create", name } | { action: "use", id } }, position?: … }. */
function parseChoices(v: unknown, bad: (m: string) => DomainError): CodeChoices {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw bad("resolve must be an object with department and position choices.");
  const out: CodeChoices = {};
  for (const [kind, map] of Object.entries(v as Record<string, unknown>)) {
    if (!(NEW_KINDS as readonly string[]).includes(kind)) throw bad(`resolve: unknown part "${kind}" (department or position).`);
    if (typeof map !== "object" || map === null || Array.isArray(map)) throw bad(`resolve.${kind} must map each code to a choice.`);
    const got: Record<string, CodeChoice> = {};
    for (const [code, c] of Object.entries(map as Record<string, unknown>)) {
      const o = (c ?? {}) as Record<string, unknown>;
      if (o["action"] === "create" && typeof o["name"] === "string" && o["name"].trim().length > 0 && o["name"].trim().length <= 200) got[code] = { action: "create", name: o["name"].trim() };
      else if (o["action"] === "use" && typeof o["id"] === "string" && /^[0-9a-f-]{36}$/i.test(o["id"])) got[code] = { action: "use", id: o["id"] };
      else throw bad(`resolve.${kind}.${code}: choose "create" with a name, or "use" with an existing ${kind}.`);
    }
    out[kind as (typeof NEW_KINDS)[number]] = got;
  }
  return out;
}

/** The row's name from the file, for the report (D237). */
const whoOf = (rec: Record<string, string>): { name?: string } => {
  const n = [rec["first_name"], rec["last_name"]].filter(Boolean).join(" ").trim();
  return n ? { name: n.slice(0, 200) } : {};
};

/** A name compared for duplicates: any case, spaces at the ends and doubled spaces ignored. */
const nameKey = (first: string | undefined, last: string | undefined, birth: string | undefined): string | null =>
  first && last && birth ? `${first.trim().replace(/\s+/g, " ").toLowerCase()}|${last.trim().replace(/\s+/g, " ").toLowerCase()}|${birth.trim()}` : null;

const MAX_BYTES = 5 * 1024 * 1024;
const REQUIRED = ["first_name", "last_name", "birth_date", "sex", "email_work", "date_hired", "employment_type"];
const OPTIONAL = [
  "employee_no", "middle_name", "civil_status", "mobile", "company_code", "department_code", "position_code", "branch_code", "cost_center_code",
  "job_grade_code", "manager_employee_no", "sss_no", "philhealth_no", "pagibig_no", "tin", "clocks_in_out", "shift_code", "shift_effective_from", "create_login",
  "biometric_id", "level", "approver_1", "approver_2", "approver_3", "approver_4", "approver_5",
];

/**
 * Gives a newly hired person their shift (D225): their time in and out and their rest days. Attendance provides it; HR stays free of
 * attendance's tables. Both run inside the import's transaction, so a row's hire and its shift are kept or undone together.
 */
export interface ShiftAssigner {
  /** The shift's id for a code (any case), or null when there is none. */
  shiftIdByCode(tx: Tx, code: string): Promise<string | null>;
  assignIn(tx: Tx, tenantId: string, actorUserId: string, employeeId: string, shiftId: string, effectiveFrom: string): Promise<string>;
}

/** Sets a new hire's approvers in order (D242, D253). The workflow service provides it, inside the import's transaction. */
export interface ApproverChains {
  setChainIn(tx: Tx, tenantId: string, actorUserId: string, input: unknown): Promise<unknown>;
}
const APPROVER_COLS = ["approver_1", "approver_2", "approver_3", "approver_4", "approver_5"] as const;
const GRADE_PREFIX: Record<JobLevel, string> = { rank_and_file: "RF", supervisory: "SUP", managerial: "MGR", executive: "EXE" };
const levelWords = (category: JobLevel | null, rank: number): string => [category ? LEVEL_WORDS[category] : null, `Level ${rank}`].filter(Boolean).join(" · ");
const fileError = (msg: string) => new DomainError(400, "bad_row", msg);

/**
 * The order rows are added in (D253): a row whose manager or approver is another row of the file comes after that row, wherever it is
 * written, so HR need not sort the file. Otherwise the file's order. A circle (two people approving each other) is left in file order;
 * the row that comes first then says its approver is not on file.
 */
function processingOrder(header: string[], rows: string[][]): number[] {
  const col = (name: string) => header.indexOf(name);
  const keys = [col("employee_no"), col("email_work")].filter((c) => c >= 0);
  const refs = [col("manager_employee_no"), ...APPROVER_COLS.map(col)].filter((c) => c >= 0);
  const owner = new Map<string, number>();
  rows.forEach((r, i) => {
    for (const c of keys) {
      const v = r[c]?.trim().toLowerCase();
      if (v && !owner.has(v)) owner.set(v, i);
    }
  });
  const deps = rows.map((r, i) => {
    const out = new Set<number>();
    for (const c of refs) {
      const v = r[c]?.trim().toLowerCase();
      const j = v ? owner.get(v) : undefined;
      if (j !== undefined && j !== i) out.add(j);
    }
    return [...out].sort((a, b) => a - b);
  });
  const order: number[] = [];
  const done = new Set<number>();
  const visiting = new Set<number>();
  const visit = (i: number) => {
    if (done.has(i) || visiting.has(i)) return;
    visiting.add(i);
    for (const j of deps[i]!) visit(j);
    visiting.delete(i);
    done.add(i);
    order.push(i);
  };
  rows.forEach((_, i) => visit(i));
  return order;
}
const ALLOWED = new Set([...REQUIRED, ...OPTIONAL]);

const CAMEL_TO_COLUMN: Record<string, string> = {
  firstName: "first_name", middleName: "middle_name", lastName: "last_name", birthDate: "birth_date", civilStatus: "civil_status", emailWork: "email_work",
  dateHired: "date_hired", employmentType: "employment_type", employeeNo: "employee_no", sssNo: "sss_no", philhealthNo: "philhealth_no", pagibigNo: "pagibig_no",
};
/** yes / no (also true / false, 1 / 0, y / n), any case. Undefined when the cell says something else. */
export function yesNo(v: string): boolean | undefined {
  const t = v.trim().toLowerCase();
  if (["yes", "y", "true", "1"].includes(t)) return true;
  if (["no", "n", "false", "0"].includes(t)) return false;
  return undefined;
}
const YES_NO_ERROR = "clocks_in_out: write yes or no";

const camelToColumns = (msg: string): string => msg.replace(/\b[a-z]+(?:[A-Z][a-z]+)+\b/g, (w) => CAMEL_TO_COLUMN[w] ?? w);

/** What a DomainError means in the language of the file's columns. */
function describe(err: DomainError): string[] {
  switch (err.code) {
    case "validation_error":
      return err.message.replace(/^Invalid request:\s*/, "").split("; ").map(camelToColumns);
    case "duplicate_employee_no": return ["employee_no: that employee number is already in use (duplicate)"];
    case "duplicate_email": return ["email_work: another employee already has that work email (duplicate)"];
    case "possible_duplicate": {
      // name who it looks like (D233), so HR can tell at once whether it is the same person
      const matches = (err as DomainError & { matches?: Array<{ employeeNo: string; name: string }> }).matches ?? [];
      const who = matches.map((m) => `${m.name} (${m.employeeNo})`).join(", ");
      return [`possible duplicate: ${who ? `looks like ${who}, already on file` : "this looks like someone who is already on file"} (same name and birth date, or the same government ID)`];
    }
    case "position_full": return [`position_code: ${err.message}`];
    case "position_closed": return [`position_code: ${err.message}`];
    default: return [err.message];
  }
}

/** A refused salary row, in the language of the file's columns. */
function describePay(err: DomainError): string[] {
  if (err.code === "before_hire") return [`effective_from: ${err.message}`];
  if (err.code === "first_row_must_start_at_hire") return ["effective_from: this person has no salary yet, so the first one must start on the hire date (leave effective_from empty to use it)"];
  const cols: Record<string, string> = { basicRate: "basic_rate", bankAccount: "bank_account", effectiveFrom: "effective_from", payBasis: "pay_basis", dailyRateFactor: "working_days_per_year" };
  return err.message
    .replace(/^Invalid request:\s*/, "")
    .split("; ")
    .map((m) => m.replace(/\b(basicRate|bankAccount|effectiveFrom|payBasis|dailyRateFactor)\b/g, (w) => cols[w] ?? w).replace(/^allowances\.\d+\.(amount|component)/, "allowance $1"));
}

class DryRunDone extends Error {
  constructor(readonly report: ImportReport) {
    super("dry run");
  }
}

/**
 * Bulk employee import from CSV (BRS C7). One bad row never aborts the file: each row runs in its own savepoint through the
 * same code as a single hire, so every rule (duplicates, seat limit, headcount, validation, encryption) applies. A dry run
 * does all of it and rolls back, so it reports exactly what a real run would.
 */
export class EmployeeImportService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly employees: EmployeeService,
    private readonly shifts: ShiftAssigner | null = null,
    private readonly org: OrgCreator | null = null,
    private readonly approvers: ApproverChains | null = null,
  ) {}

  async run(tenantId: string, principal: Principal, csv: unknown, opts: { dryRun: boolean; resolve?: unknown }): Promise<ImportReport> {
    const bad = (m: string) => new DomainError(400, "bad_file", m);
    if (!principal.grants.some((g) => g.permission === "employee.manage")) throw forbidden(); // before the file is looked at
    if (typeof csv !== "string") throw bad("The file content must be text.");
    if (Buffer.byteLength(csv) > MAX_BYTES) throw bad("The file is larger than 5 MB.");

    let parsed;
    try {
      parsed = parseCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw bad(e.message);
      throw e;
    }
    const unknown = parsed.header.filter((h) => !ALLOWED.has(h));
    if (unknown.length > 0) throw bad(`Unknown column(s): ${unknown.join(", ")}. Allowed: ${[...REQUIRED, ...OPTIONAL].join(", ")}.`);
    const missing = REQUIRED.filter((c) => !parsed.header.includes(c));
    if (missing.length > 0) throw bad(`Missing required column(s): ${missing.join(", ")}.`);
    const choices = parseChoices(opts.resolve, bad);

    const report: ImportReport = { dryRun: opts.dryRun, total: parsed.rows.length, imported: 0, rejected: 0, rows: [], newCodes: { department: [], position: [] } };
    try {
      await this.db.withTenant(tenantId, async (tx) => {
        const scope = await loadScope(tx, principal, businessDate(this.clock.now()));
        if (!authorize(principal, "employee.manage", { tenantId }, scope).allowed) throw forbidden();
        const lookups = await this.lookups(tx);
        await this.applyChoices(tx, tenantId, principal, choices, lookups, bad);
        // a shift_code column also needs the right to set shifts (attendance.manage); checked once, said on each row that uses it
        const maySetShifts = this.shifts !== null && authorize(principal, "attendance.manage", { tenantId }, scope).allowed;
        // codes not on file, collected for HR to choose about (D233); and each name with its birth date, to catch the same person twice in the file
        const fresh: Record<(typeof NEW_KINDS)[number], Map<string, NewCode>> = { department: new Map(), position: new Map() };
        const seen = new Map<string, number>();
        // D253: a level may add its job grade (organization rights); approver columns need the right to set approvers
        const mayAddGrade = this.org !== null && authorize(principal, "org.manage", { tenantId }, scope).allowed;
        const maySetApprovers = this.approvers !== null && authorize(principal, "workflow.manage", { tenantId }, scope).allowed;
        // a biometric_id column (D332) needs the right to manage devices; IDs already on file or repeated in the file are caught per row
        const maySetPins = authorize(principal, "device.manage", { tenantId }, scope).allowed;
        const pinsInFile = new Map<string, number>();
        // employee numbers and e-mails of rows that could not be added, so a row naming one as approver says why
        const failed = new Set<string>();
        const markFailed = (rec: Record<string, string>) => {
          for (const k of [rec["employee_no"], rec["email_work"]]) if (k) failed.add(k.toLowerCase());
        };

        for (const i of processingOrder(parsed.header, parsed.rows)) {
          const cells = parsed.rows[i]!;
          const line = parsed.lines[i]!;
          if (cells.length !== parsed.header.length) {
            report.rejected++;
            report.rows.push({ line, errors: [`the row has ${cells.length} columns, the header has ${parsed.header.length}`] });
            continue;
          }
          const rec: Record<string, string> = {};
          parsed.header.forEach((h, k) => {
            const v = cells[k]!.trim();
            if (v !== "") rec[h] = v;
          });
          const mapped = await this.toInput(tx, rec, lookups);
          for (const kind of NEW_KINDS) {
            const code = rec[`${kind}_code`];
            if (code === undefined || lookups[kind].get(code.toLowerCase()) !== undefined) continue;
            const k = code.toLowerCase();
            const entry = fresh[kind].get(k) ?? { code, lines: [] };
            entry.lines.push(line);
            fresh[kind].set(k, entry);
          }
          const key = nameKey(rec["first_name"], rec["last_name"], rec["birth_date"]);
          if (key !== null) {
            const first = seen.get(key);
            if (first !== undefined) mapped.errors.push(`possible duplicate: same name and birth date as line ${first} in this file`);
            else seen.set(key, line);
          }
          let shiftId: string | null = null;
          const shiftFrom = rec["shift_effective_from"] ?? rec["date_hired"];
          if (rec["shift_code"] !== undefined) {
            if (!this.shifts) mapped.errors.push("shift_code: shifts cannot be set here");
            else if (!maySetShifts) mapped.errors.push("shift_code: you may not set shifts (leave the column out)");
            else {
              shiftId = await this.shifts.shiftIdByCode(tx, rec["shift_code"]);
              if (!shiftId) mapped.errors.push(`shift_code: unknown shift "${rec["shift_code"]}"`);
            }
            if (rec["shift_effective_from"] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(rec["shift_effective_from"])) mapped.errors.push("shift_effective_from: write the date like 2025-01-06");
            else if (rec["shift_effective_from"] !== undefined && rec["date_hired"] !== undefined && rec["shift_effective_from"] < rec["date_hired"]) mapped.errors.push("shift_effective_from: before the hire date");
          } else if (rec["shift_effective_from"] !== undefined) mapped.errors.push("shift_effective_from: give a shift_code too");
          // the person's ID on the time clocks (D332)
          const pin = rec["biometric_id"];
          if (pin !== undefined) {
            if (!maySetPins) mapped.errors.push("biometric_id: you may not set biometric IDs (leave the column out)");
            else if (!/^[0-9A-Za-z]{1,24}$/.test(pin)) mapped.errors.push("biometric_id: letters and digits, 1 to 24 characters");
            else if (pinsInFile.has(pin)) mapped.errors.push(`biometric_id: ${pin} is also on line ${pinsInFile.get(pin)} of this file`);
            else {
              const [taken] = await tx.query(`SELECT employee_no FROM employee WHERE biometric_id = $1 AND deleted_at IS NULL`, [pin]);
              if (taken) mapped.errors.push(`biometric_id: ${pin} already belongs to ${taken["employee_no"]}`);
              else pinsInFile.set(pin, line);
            }
          }
          // D239: "no" keeps this person without a sign-in account when the company gives new hires one automatically
          const createLogin = rec["create_login"] === undefined ? true : yesNo(rec["create_login"]);
          if (createLogin === undefined) mapped.errors.push("create_login: write yes or no");
          // the position's level (D249, D253): "Supervisory 3"; the job grade is found, or added when it is not on file yet
          let level: { category: JobLevel | null; rank: number } | undefined;
          if (rec["level"] !== undefined) {
            level = parseLevel(rec["level"]);
            if (!level) mapped.errors.push(`level: "${rec["level"]}" is not a level; write it like Supervisory 3, Rank and file 1 or Managerial Level 5`);
            else if (rec["job_grade_code"] !== undefined) mapped.errors.push("level: give either level or job_grade_code, not both");
          }
          // approvers in order (D242, D253): employee numbers (on file or anywhere in this file) or the e-mail of a staff user
          const approverIds: string[] = [];
          const given = APPROVER_COLS.filter((c) => rec[c] !== undefined);
          if (given.length > 0) {
            const lastUsed = Math.max(...given.map((c) => APPROVER_COLS.indexOf(c)));
            const own = [rec["employee_no"], rec["email_work"]].filter(Boolean).map((x) => x!.toLowerCase());
            if (!maySetApprovers) mapped.errors.push(`${given[0]}: you may not set approvers (leave the approver columns out)`);
            else if (given.length !== lastUsed + 1) mapped.errors.push("approver_1: fill the approvers in order, approver_1 first, with no empty one in between");
            else {
              const picked = new Map<string, string>();
              for (const c of given) {
                const ref = rec[c]!;
                if (own.includes(ref.toLowerCase())) { mapped.errors.push(`${c}: a person cannot approve their own requests`); continue; }
                const found = await this.approverUser(tx, ref, failed);
                if ("error" in found) { mapped.errors.push(`${c}: ${found.error}`); continue; }
                const twice = picked.get(found.id);
                if (twice) { mapped.errors.push(`${c}: the same person as ${twice}`); continue; }
                picked.set(found.id, c);
                approverIds.push(found.id);
              }
            }
          }
          if (mapped.errors.length > 0) {
            report.rejected++;
            report.rows.push({ line, ...(rec["employee_no"] ? { employeeNo: rec["employee_no"] } : {}), ...whoOf(rec), errors: mapped.errors });
            markFailed(rec);
            continue;
          }
          await tx.query("SAVEPOINT import_row");
          try {
            if (level) mapped.input["jobGradeId"] = await this.gradeFor(tx, tenantId, principal, level, mayAddGrade, mapped.input["positionId"] as string | undefined);
            const hired = await this.employees.createIn(tx, tenantId, principal, mapped.input, { scope, createLogin: createLogin !== false });
            if (pin !== undefined) await tx.query(`UPDATE employee SET biometric_id = $2 WHERE id = $1`, [hired["id"], pin]);
            if (shiftId && this.shifts && shiftFrom) await this.shifts.assignIn(tx, tenantId, principal.userId, hired["id"] as string, shiftId, shiftFrom);
            if (approverIds.length > 0 && this.approvers) {
              try {
                await this.approvers.setChainIn(tx, tenantId, principal.userId, { employeeId: hired["id"], approverUserIds: approverIds, note: "Employee import" });
              } catch (e) {
                if (e instanceof DomainError && e.status === 400) throw fileError(`approver_1: ${e.message}`);
                throw e;
              }
            }
            await tx.query("RELEASE SAVEPOINT import_row");
            report.imported++;
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT import_row");
            markFailed(rec);
            report.rejected++;
            const errors = err instanceof DomainError ? describe(err) : [`could not be saved: ${err instanceof Error ? err.message : String(err)}`];
            report.rows.push({ line, ...(rec["employee_no"] ? { employeeNo: rec["employee_no"] } : {}), ...whoOf(rec), errors });
            if (err instanceof DomainError && err.status === 403) throw err; // not allowed at all: stop, do not report a thousand rows
          }
        }
        // rows may have been added out of file order (D253): report them in the file's order
        report.rows.sort((a, b) => a.line - b.line);
        for (const kind of NEW_KINDS) for (const c of fresh[kind].values()) c.lines.sort((a, b) => a - b);
        report.newCodes = { department: [...fresh.department.values()], position: [...fresh.position.values()] };
        // counts only: no names, emails or IDs reach the audit log
        const summary = { total: report.total, imported: report.imported, rejected: report.rejected, dryRun: opts.dryRun };
        if (opts.dryRun) throw new DryRunDone(report);
        await recordAudit(tx, { tenantId, action: "employee.import", entity: "employee_import", actorUserId: principal.userId, after: summary, occurredAt: this.clock.now() });
      });
    } catch (e) {
      if (!(e instanceof DryRunDone)) throw e;
      await this.db.withTenant(tenantId, (tx) =>
        recordAudit(tx, {
          tenantId, action: "employee.import", entity: "employee_import", actorUserId: principal.userId,
          after: { total: report.total, imported: report.imported, rejected: report.rejected, dryRun: true }, occurredAt: this.clock.now(),
        }),
      );
    }
    return report;
  }

  /**
   * Turns clocking in and out on or off for people already on file, in bulk (D194). Columns: employee_no, clocks_in_out (yes / no).
   * Same rules as the hire import: one bad row never stops the file, a dry run changes nothing, and the audit log gets counts only
   * plus one entry per person changed.
   */
  async clocking(tenantId: string, principal: Principal, csv: unknown, opts: { dryRun: boolean }): Promise<ImportReport> {
    const bad = (m: string) => new DomainError(400, "bad_file", m);
    if (!principal.grants.some((g) => g.permission === "employee.manage")) throw forbidden();
    if (typeof csv !== "string") throw bad("The file content must be text.");
    if (Buffer.byteLength(csv) > MAX_BYTES) throw bad("The file is larger than 5 MB.");
    let parsed;
    try {
      parsed = parseCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw bad(e.message);
      throw e;
    }
    const cols = ["employee_no", "clocks_in_out"];
    const unknown = parsed.header.filter((h) => !cols.includes(h));
    if (unknown.length > 0) throw bad(`Unknown column(s): ${unknown.join(", ")}. Allowed: ${cols.join(", ")}.`);
    const missing = cols.filter((c) => !parsed.header.includes(c));
    if (missing.length > 0) throw bad(`Missing required column(s): ${missing.join(", ")}.`);

    const report: ImportReport = { dryRun: opts.dryRun, total: parsed.rows.length, imported: 0, rejected: 0, rows: [] };
    await this.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, businessDate(this.clock.now()));
      if (!authorize(principal, "employee.manage", { tenantId }, scope).allowed) throw forbidden();
      const seen = new Set<string>();
      for (const [i, cells] of parsed.rows.entries()) {
        const line = parsed.lines[i]!;
        const at = (c: string) => (cells[parsed.header.indexOf(c)] ?? "").trim();
        const no = at("employee_no");
        const errors: string[] = [];
        if (cells.length !== parsed.header.length) errors.push(`the row has ${cells.length} columns, the header has ${parsed.header.length}`);
        const value = yesNo(at("clocks_in_out"));
        if (value === undefined) errors.push(YES_NO_ERROR);
        let emp: Record<string, any> | undefined;
        if (!no) errors.push("employee_no: missing");
        else if (seen.has(no)) errors.push("employee_no: appears more than once in the file");
        else {
          [emp] = await tx.query(`SELECT id, company_id, clocks_in_out FROM employee WHERE employee_no = $1 AND deleted_at IS NULL`, [no]);
          if (!emp) errors.push(`employee_no: no employee has the number "${no}"`);
          else if (!authorize(principal, "employee.manage", { tenantId, companyId: emp["company_id"], subjectId: emp["id"] }, scope).allowed) errors.push("employee_no: you may not change this person");
        }
        if (no) seen.add(no);
        if (errors.length > 0 || !emp || value === undefined) {
          report.rejected++;
          report.rows.push({ line, ...(no ? { employeeNo: no } : {}), errors });
          continue;
        }
        report.imported++;
        if (opts.dryRun || emp["clocks_in_out"] === value) continue;
        await tx.query(`UPDATE employee SET clocks_in_out = $2, updated_by = $3 WHERE id = $1`, [emp["id"], value, principal.userId]);
        await recordAudit(tx, {
          tenantId, action: "employee.update", entity: "employee", entityId: emp["id"], actorUserId: principal.userId,
          after: { changed: ["clocksInOut"], clocksInOut: value, via: "bulk" }, occurredAt: this.clock.now(),
        });
      }
      await recordAudit(tx, {
        tenantId, action: "employee.clocking_import", entity: "employee_import", actorUserId: principal.userId,
        after: { total: report.total, changed: report.imported, rejected: report.rejected, dryRun: opts.dryRun }, occurredAt: this.clock.now(),
      });
    });
    return report;
  }

  /**
   * Approvers and position levels for people already on file, in bulk (D254). Columns: employee_no (required); name (for the reader,
   * ignored); level; approver_1 to approver_5. An empty approver row keeps the person's approvers; "none" in approver_1 removes them (the
   * manager approves again). A level goes to the person's current position, the same way as in the hire upload (D253): its job grade is
   * found or added, a position with no level takes it, a different level already on the position is refused. Each row in its own
   * savepoint; a dry run does everything and rolls back. The download (approversExport) is the same format, filled in.
   */
  async approversAndLevels(tenantId: string, principal: Principal, csv: unknown, opts: { dryRun: boolean }): Promise<ImportReport> {
    const bad = (m: string) => new DomainError(400, "bad_file", m);
    if (!principal.grants.some((g) => g.permission === "employee.manage")) throw forbidden();
    if (typeof csv !== "string") throw bad("The file content must be text.");
    if (Buffer.byteLength(csv) > MAX_BYTES) throw bad("The file is larger than 5 MB.");
    let parsed;
    try {
      parsed = parseCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw bad(e.message);
      throw e;
    }
    const cols = ["employee_no", "name", "level", ...APPROVER_COLS];
    const unknown = parsed.header.filter((h) => !cols.includes(h));
    if (unknown.length > 0) throw bad(`Unknown column(s): ${unknown.join(", ")}. Allowed: ${cols.join(", ")}.`);
    if (!parsed.header.includes("employee_no")) throw bad("Missing required column(s): employee_no.");
    if (!parsed.header.some((h) => h === "level" || (APPROVER_COLS as readonly string[]).includes(h))) throw bad("Give a level column, approver columns, or both.");

    const report: ImportReport = { dryRun: opts.dryRun, total: parsed.rows.length, imported: 0, rejected: 0, rows: [] };
    try {
      await this.db.withTenant(tenantId, async (tx) => {
        const scope = await loadScope(tx, principal, businessDate(this.clock.now()));
        if (!authorize(principal, "employee.manage", { tenantId }, scope).allowed) throw forbidden();
        const mayManageOrg = this.org !== null && authorize(principal, "org.manage", { tenantId }, scope).allowed;
        const maySetApprovers = this.approvers !== null && authorize(principal, "workflow.manage", { tenantId }, scope).allowed;
        const seen = new Set<string>();
        for (const [i, cells] of parsed.rows.entries()) {
          const line = parsed.lines[i]!;
          const rec: Record<string, string> = {};
          parsed.header.forEach((h, k) => {
            const v = (cells[k] ?? "").trim();
            if (v !== "") rec[h] = v;
          });
          const no = rec["employee_no"];
          const errors: string[] = [];
          const reject = () => {
            report.rejected++;
            report.rows.push({ line, ...(no ? { employeeNo: no } : {}), ...(rec["name"] ? { name: rec["name"].slice(0, 200) } : {}), errors });
          };
          if (cells.length !== parsed.header.length) errors.push(`the row has ${cells.length} columns, the header has ${parsed.header.length}`);
          let emp: Record<string, any> | undefined;
          if (!no) errors.push("employee_no: missing");
          else if (seen.has(no)) errors.push("employee_no: appears more than once in the file");
          else {
            [emp] = await tx.query(
              `SELECT e.id, e.company_id, e.user_id, e.email_work, m.position_id FROM employee e
                 LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")}
                WHERE e.employee_no = $1 AND e.deleted_at IS NULL`, [no, businessDate(this.clock.now())]);
            if (!emp) errors.push(`employee_no: no employee has the number "${no}"`);
            else if (!authorize(principal, "employee.manage", { tenantId, companyId: emp["company_id"], subjectId: emp["id"] }, scope).allowed) errors.push("employee_no: you may not change this person");
          }
          if (no) seen.add(no);

          let level: { category: JobLevel | null; rank: number } | undefined;
          if (rec["level"] !== undefined) {
            level = parseLevel(rec["level"]);
            if (!level) errors.push(`level: "${rec["level"]}" is not a level; write it like Supervisory 3, Rank and file 1 or Managerial Level 5`);
            else if (!mayManageOrg) errors.push("level: you may not change position levels (leave the column empty)");
            else if (emp && !emp["position_id"]) errors.push("level: this person has no position; give them one first, or set their job grade on their record");
          }
          // approvers: keep (all empty), remove ("none"), or replace
          const given = APPROVER_COLS.filter((c) => rec[c] !== undefined);
          let chain: string[] | null = null;
          if (given.length > 0) {
            if (!maySetApprovers) errors.push(`${given[0]}: you may not set approvers (leave the approver columns empty)`);
            else if (given.length === 1 && given[0] === "approver_1" && /^(none|-|no one|nobody)$/i.test(rec["approver_1"]!)) chain = [];
            else if (given.length !== Math.max(...given.map((c) => APPROVER_COLS.indexOf(c))) + 1) errors.push("approver_1: fill the approvers in order, approver_1 first, with no empty one in between");
            else {
              chain = [];
              const picked = new Map<string, string>();
              const own = [no, emp?.["email_work"]].filter(Boolean).map((x) => String(x).toLowerCase());
              for (const c of given) {
                const ref = rec[c]!;
                if (own.includes(ref.toLowerCase())) { errors.push(`${c}: a person cannot approve their own requests`); continue; }
                const found = await this.approverUser(tx, ref, new Set());
                if ("error" in found) { errors.push(`${c}: ${found.error}`); continue; }
                if (found.id === emp?.["user_id"]) { errors.push(`${c}: a person cannot approve their own requests`); continue; }
                const twice = picked.get(found.id);
                if (twice) { errors.push(`${c}: the same person as ${twice}`); continue; }
                picked.set(found.id, c);
                chain.push(found.id);
              }
            }
          }
          if (errors.length > 0 || !emp) { reject(); continue; }

          await tx.query("SAVEPOINT bulk_row");
          try {
            if (level) await this.gradeFor(tx, tenantId, principal, level, mayManageOrg, emp["position_id"] as string);
            if (chain !== null && this.approvers) {
              const now = await tx.query(`SELECT approver_user_id FROM approver_override WHERE employee_id = $1 AND workflow_key IS NULL AND deleted_at IS NULL ORDER BY position`, [emp["id"]]);
              const same = now.length === chain.length && now.every((r, k) => r["approver_user_id"] === chain![k]);
              if (!same) {
                try {
                  await this.approvers.setChainIn(tx, tenantId, principal.userId, { employeeId: emp["id"], approverUserIds: chain, note: "Approvers upload" });
                } catch (e) {
                  if (e instanceof DomainError && e.status === 400) throw fileError(`approver_1: ${e.message}`);
                  throw e;
                }
              }
            }
            await tx.query("RELEASE SAVEPOINT bulk_row");
            report.imported++;
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT bulk_row");
            if (!(err instanceof DomainError)) throw err;
            errors.push(...describe(err));
            reject();
          }
        }
        await recordAudit(tx, {
          tenantId, action: "employee.approvers_import", entity: "employee_import", actorUserId: principal.userId,
          after: { total: report.total, changed: report.imported, rejected: report.rejected, dryRun: opts.dryRun }, occurredAt: this.clock.now(),
        });
        if (opts.dryRun) throw new DryRunDone(report);
      });
    } catch (e) {
      if (!(e instanceof DryRunDone)) throw e;
    }
    return report;
  }

  /** Everyone's position level and approvers in the upload's format (D254), to edit and upload back. Employee numbers where they have one. */
  async approversExport(tenantId: string, principal: Principal): Promise<{ csv: string }> {
    if (!principal.grants.some((g) => g.permission === "employee.manage")) throw forbidden();
    return this.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, businessDate(this.clock.now()));
      if (!authorize(principal, "employee.manage", { tenantId }, scope).allowed) throw forbidden();
      const people = await tx.query(
        `SELECT e.id, e.company_id, e.employee_no, e.first_name || ' ' || e.last_name AS name, g.rank, g.category FROM employee e
           LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$1")}
           LEFT JOIN position p ON p.id = m.position_id
           LEFT JOIN job_grade g ON g.id = p.job_grade_id AND g.deleted_at IS NULL
          WHERE e.deleted_at IS NULL AND e.status <> 'separated' ORDER BY e.employee_no`, [businessDate(this.clock.now())]);
      const chains = await tx.query(
        `SELECT o.employee_id, COALESCE(ae.employee_no, u.email) AS who FROM approver_override o
           JOIN app_user u ON u.id = o.approver_user_id
           LEFT JOIN employee ae ON ae.user_id = u.id AND ae.deleted_at IS NULL
          WHERE o.workflow_key IS NULL AND o.deleted_at IS NULL ORDER BY o.employee_id, o.position`);
      const byEmp = new Map<string, string[]>();
      for (const c of chains) byEmp.set(c["employee_id"], [...(byEmp.get(c["employee_id"]) ?? []), c["who"]]);
      const cell = (v: unknown) => { const s = v === null || v === undefined ? "" : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const lines = [["employee_no", "name", "level", ...APPROVER_COLS].join(",")];
      for (const p of people) {
        if (!authorize(principal, "employee.manage", { tenantId, companyId: p["company_id"], subjectId: p["id"] }, scope).allowed) continue;
        const level = p["rank"] === null || p["rank"] === undefined ? "" : p["category"] ? `${LEVEL_WORDS[p["category"] as JobLevel]} ${p["rank"]}` : String(p["rank"]);
        const appr = (byEmp.get(p["id"]) ?? []).slice(0, APPROVER_COLS.length);
        lines.push([p["employee_no"], p["name"], level, ...APPROVER_COLS.map((_, k) => appr[k] ?? "")].map(cell).join(","));
      }
      await recordAudit(tx, { tenantId, action: "employee.approvers_export", entity: "employee_import", actorUserId: principal.userId, after: { people: lines.length - 1 }, occurredAt: this.clock.now() });
      return { csv: lines.join("\n") + "\n" };
    });
  }

  /**
   * Salaries for people already on file, in bulk. One row per person; the same rules as "Set new compensation" on the profile
   * (effective-dated, encrypted, audited, first row from the hire date), run row by row in savepoints so one bad row never stops
   * the file. A row with an empty basic_rate is skipped, so the downloaded template can be filled in for some people only.
   * Columns: employee_no, basic_rate (required); effective_from, pay_basis, working_days_per_year, minimum_wage_earner, bank_account,
   * reason, allowance_<CODE> (optional); name and date_hired are for the reader and are ignored.
   * A file with no allowance_ columns keeps each person's current allowances; the bank account is always kept when left empty.
   */
  async compensation(
    tenantId: string,
    principal: Principal,
    body: { csv?: unknown; dryRun?: unknown; reason?: unknown; effectiveFrom?: unknown } | undefined,
  ): Promise<ImportReport & { skipped: number }> {
    const bad = (m: string) => new DomainError(400, "bad_file", m);
    if (!principal.grants.some((g) => g.permission === "compensation.manage")) throw forbidden(); // before the file is looked at
    const csv = body?.csv;
    const dryRun = body?.dryRun === true;
    const fileReason = typeof body?.reason === "string" ? body.reason.trim() : "";
    const fileFrom = typeof body?.effectiveFrom === "string" && body.effectiveFrom.trim() !== "" ? body.effectiveFrom.trim() : undefined;
    if (fileFrom !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(fileFrom)) throw new DomainError(400, "validation_error", "effectiveFrom: write the date like 2026-12-01.");
    if (typeof csv !== "string") throw bad("The file content must be text.");
    if (Buffer.byteLength(csv) > MAX_BYTES) throw bad("The file is larger than 5 MB.");
    let parsed;
    try {
      parsed = parseCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw bad(e.message);
      throw e;
    }
    const header = parsed.header.map((h) => (/^allowance_/i.test(h) ? `allowance_${h.slice(10).toUpperCase()}` : h.toLowerCase()));
    const known = ["employee_no", "basic_rate", "effective_from", "pay_basis", "working_days_per_year", "minimum_wage_earner", "bank_account", "reason", "name", "date_hired"];
    const unknown = header.filter((h) => !known.includes(h) && !/^allowance_[A-Z0-9_]{1,32}$/.test(h));
    if (unknown.length > 0) throw bad(`Unknown column(s): ${unknown.join(", ")}. Allowed: ${known.join(", ")}, and allowance_ followed by a pay component code (like allowance_RICE).`);
    const missing = ["employee_no", "basic_rate"].filter((c) => !header.includes(c));
    if (missing.length > 0) throw bad(`Missing required column(s): ${missing.join(", ")}.`);
    if (new Set(header).size !== header.length) throw bad("A column appears more than once.");
    const allowanceCols = header.filter((h) => h.startsWith("allowance_"));
    if (!fileReason && !header.includes("reason")) throw new DomainError(400, "validation_error", "reason: give a reason for these salaries, for the history.");

    const report: ImportReport & { skipped: number } = { dryRun, total: parsed.rows.length, imported: 0, rejected: 0, skipped: 0, rows: [] };
    try {
      await this.db.withTenant(tenantId, async (tx) => {
        const seen = new Set<string>();
        for (const [i, cells] of parsed.rows.entries()) {
          const line = parsed.lines[i]!;
          const at = (c: string) => (cells[header.indexOf(c)] ?? "").trim();
          const no = at("employee_no");
          const reject = (errors: string[]) => {
            report.rejected++;
            report.rows.push({ line, ...(no ? { employeeNo: no } : {}), errors });
          };
          if (cells.length !== header.length) {
            reject([`the row has ${cells.length} columns, the header has ${header.length}`]);
            continue;
          }
          if (at("basic_rate") === "") {
            report.skipped++;
            continue;
          }
          const errors: string[] = [];
          if (!no) errors.push("employee_no: missing");
          else if (seen.has(no)) errors.push("employee_no: appears more than once in the file");
          if (no) seen.add(no);
          let emp: Record<string, any> | undefined;
          if (no && errors.length === 0) {
            [emp] = await tx.query(
              `SELECT e.id, to_char(e.date_hired,'YYYY-MM-DD') AS hired,
                      EXISTS (SELECT 1 FROM employee_compensation c WHERE c.employee_id = e.id AND c.deleted_at IS NULL) AS has_pay
                 FROM employee e WHERE e.employee_no = $1 AND e.deleted_at IS NULL`, [no]);
            if (!emp) errors.push(`employee_no: no employee has the number "${no}"`);
          }
          const basis = (at("pay_basis") || "monthly").toLowerCase();
          if (!["monthly", "daily", "hourly"].includes(basis)) errors.push("pay_basis: write monthly, daily or hourly");
          const daysText = at("working_days_per_year") || "261";
          const days = Number(daysText);
          if (!/^\d+$/.test(daysText) || days < 1 || days > 400) errors.push("working_days_per_year: a whole number from 1 to 400");
          const mweText = at("minimum_wage_earner");
          const mwe = mweText === "" ? false : yesNo(mweText);
          if (mwe === undefined) errors.push("minimum_wage_earner: write yes or no");
          let from = at("effective_from") || fileFrom;
          if (!from && emp) {
            if (emp["has_pay"]) errors.push("effective_from: needed, because this person already has a salary on file (or set one date for the whole file)");
            else from = emp["hired"] as string;
          }
          const reason = at("reason") || fileReason;
          if (!reason) errors.push("reason: missing (fill the column or give one reason for the whole file)");
          if (errors.length > 0 || !emp || mwe === undefined) {
            reject(errors);
            continue;
          }
          const allowances = allowanceCols.map((h) => ({ component: h.slice(10), amount: at(h).replace(/,/g, "") })).filter((a) => a.amount !== "");
          const input: Record<string, unknown> = {
            effectiveFrom: from, payBasis: basis, basicRate: at("basic_rate").replace(/,/g, ""), dailyRateFactor: days, isMinimumWageEarner: mwe, reason,
            ...(at("bank_account") ? { bankAccount: at("bank_account") } : {}),
            ...(allowances.length > 0 ? { allowances } : {}),
          };
          await tx.query("SAVEPOINT pay_row");
          try {
            await this.employees.setCompensationIn(tx, tenantId, principal, emp["id"] as string, input, { keepAllowances: allowanceCols.length === 0 });
            await tx.query("RELEASE SAVEPOINT pay_row");
            report.imported++;
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT pay_row");
            if (err instanceof DomainError && err.status === 403) reject(["employee_no: you may not set this person's salary"]);
            else reject(err instanceof DomainError ? describePay(err) : [`could not be saved: ${err instanceof Error ? err.message : String(err)}`]);
          }
        }
        if (dryRun) throw new DryRunDone(report);
        // counts only: no names, numbers or amounts reach the audit log (each person's change has its own entry)
        await recordAudit(tx, {
          tenantId, action: "employee_compensation.import", entity: "employee_import", actorUserId: principal.userId,
          after: { total: report.total, imported: report.imported, rejected: report.rejected, skipped: report.skipped, dryRun: false }, occurredAt: this.clock.now(),
        });
      });
    } catch (e) {
      if (!(e instanceof DryRunDone)) throw e;
      await this.db.withTenant(tenantId, (tx) =>
        recordAudit(tx, {
          tenantId, action: "employee_compensation.import", entity: "employee_import", actorUserId: principal.userId,
          after: { total: report.total, imported: report.imported, rejected: report.rejected, skipped: report.skipped, dryRun: true }, occurredAt: this.clock.now(),
        }),
      );
    }
    return report;
  }

  /**
   * HR's choices for new department and position codes (D233), applied before the rows: "use" points the code at an existing one for
   * this file only; "create" adds it (needs org.manage) inside the import's transaction, so a check adds nothing and a refused import
   * leaves nothing behind. A code chosen for that is already on file is left as it is.
   */
  private async applyChoices(tx: Tx, tenantId: string, principal: Principal, choices: CodeChoices, l: Awaited<ReturnType<EmployeeImportService["lookups"]>>, bad: (m: string) => DomainError): Promise<void> {
    let mayCreate: boolean | null = null;
    for (const kind of NEW_KINDS) {
      for (const [code, choice] of Object.entries(choices[kind] ?? {})) {
        const k = code.toLowerCase();
        if (l[kind].get(k) !== undefined) continue;
        if (choice.action === "use") {
          const [hit] = await tx.query(`SELECT id FROM ${kind} WHERE id = $1 AND deleted_at IS NULL`, [choice.id]);
          if (!hit) throw bad(`The ${kind} chosen for "${code}" is not on file.`);
          l[kind].set(k, hit["id"]);
          continue;
        }
        if (mayCreate === null) {
          mayCreate = this.org !== null && (await this.org.assertManage(tx, principal).then(() => true, () => false));
        }
        if (!mayCreate) throw bad(`Adding a new ${kind} needs the right to manage the organization. Choose an existing ${kind} for "${code}", or ask someone who may.`);
        try {
          const made = await this.org!.createIn(tx, tenantId, principal, kind, kind === "department" ? { code, name: choice.name } : { code, title: choice.name });
          l[kind].set(k, made["id"] as string);
        } catch (err) {
          if (err instanceof DomainError) throw bad(`New ${kind} "${code}": ${err.message.replace(/^Invalid request:\s*/, "")}`);
          throw err;
        }
      }
    }
  }

  private async lookups(tx: Tx) {
    const map = async (table: string, key = "code") => {
      const rows = await tx.query(`SELECT id, ${key} AS k FROM ${table} WHERE deleted_at IS NULL`);
      const m = new Map<string, string | null>();
      for (const r of rows) m.set(String(r["k"]).toLowerCase(), m.has(String(r["k"]).toLowerCase()) ? null : r["id"]); // null = ambiguous
      return m;
    };
    return {
      department: await map("department"), position: await map("position"), branch: await map("branch"), cost_center: await map("cost_center"),
      job_grade: await map("job_grade"), company: await map("company"),
    };
  }

  /** An approver from the file (D253): an employee number, or the e-mail of a user; they must be able to sign in. */
  private async approverUser(tx: Tx, ref: string, failed: Set<string>): Promise<{ id: string } | { error: string }> {
    const key = ref.trim().toLowerCase();
    if (failed.has(key)) return { error: `"${ref}" is in this file but could not be added, so cannot approve yet` };
    const byMail = ref.includes("@");
    const rows = byMail
      ? await tx.query(`SELECT u.id, u.status FROM app_user u WHERE lower(u.email) = $1 AND u.deleted_at IS NULL`, [key])
      : await tx.query(`SELECT u.id, u.status FROM employee e LEFT JOIN app_user u ON u.id = e.user_id AND u.deleted_at IS NULL WHERE e.employee_no = $1 AND e.deleted_at IS NULL`, [ref.trim()]);
    if (rows.length === 0) return { error: byMail ? `no user has the e-mail "${ref}"` : `no employee has the number "${ref}"` };
    if (!rows[0]!["id"] || rows[0]!["status"] !== "active") return { error: `"${ref}" has no active sign-in account, so cannot approve requests` };
    return { id: rows[0]!["id"] as string };
  }

  /**
   * The job grade for a level from the file (D253): the one grade with that group and number, or a new one ("SUP-3", "Supervisory 3")
   * when there is none and the importer may change the organization. A position with no grade yet takes it, so everyone in the position
   * shows the level on the org chart; a position that already has a different level is not changed behind HR's back.
   */
  private async gradeFor(tx: Tx, tenantId: string, principal: Principal, level: { category: JobLevel | null; rank: number }, mayAdd: boolean, positionId: string | undefined): Promise<string> {
    const { category, rank } = level;
    const words = levelWords(category, rank);
    const rows = await tx.query(`SELECT id FROM job_grade WHERE rank = $1 AND ($2::text IS NULL OR category = $2) AND deleted_at IS NULL ORDER BY code`, [rank, category]);
    if (rows.length > 1) throw fileError(`level: more than one job grade is ${words}; use job_grade_code to say which`);
    let id = rows[0]?.["id"] as string | undefined;
    if (!id) {
      if (!category) throw fileError(`level: no job grade is Level ${rank}; write its group too, like Supervisory ${rank}, and it will be added`);
      if (!mayAdd || !this.org) throw fileError(`level: no job grade is ${words} yet; add it on the Organization page first`);
      let code = `${GRADE_PREFIX[category]}-${rank}`;
      for (let n = 2; (await tx.query(`SELECT 1 FROM job_grade WHERE lower(code) = lower($1) AND deleted_at IS NULL`, [code])).length > 0; n++) code = `${GRADE_PREFIX[category]}-${rank}-${n}`;
      id = (await this.org.createIn(tx, tenantId, principal, "job_grade", { code, name: `${LEVEL_WORDS[category]} ${rank}`, rank, category }))["id"] as string;
    }
    if (positionId) {
      const [p] = await tx.query(`SELECT p.title, p.job_grade_id, g.rank, g.category FROM position p LEFT JOIN job_grade g ON g.id = p.job_grade_id WHERE p.id = $1`, [positionId]);
      if (p && !p["job_grade_id"]) {
        await tx.query(`UPDATE position SET job_grade_id = $2, updated_by = $3 WHERE id = $1`, [positionId, id, principal.userId]);
        await recordAudit(tx, { tenantId, action: "org.position.update", entity: "position", entityId: positionId, actorUserId: principal.userId, after: { changed: ["jobGradeId"], via: "employee_import" }, occurredAt: this.clock.now() });
      } else if (p && p["job_grade_id"] !== id) {
        throw fileError(`level: the position ${p["title"]} is ${levelWords(p["category"] ?? null, Number(p["rank"]))}; leave level empty, or change the position's level on the Organization page`);
      }
    }
    return id;
  }

  private async toInput(tx: Tx, rec: Record<string, string>, l: Awaited<ReturnType<EmployeeImportService["lookups"]>>): Promise<{ input: Record<string, unknown>; errors: string[] }> {
    const errors: string[] = [];
    const input: Record<string, unknown> = {};
    const plain: Array<[string, string]> = [
      ["employee_no", "employeeNo"], ["first_name", "firstName"], ["middle_name", "middleName"], ["last_name", "lastName"], ["birth_date", "birthDate"], ["sex", "sex"],
      ["civil_status", "civilStatus"], ["email_work", "emailWork"], ["mobile", "mobile"], ["date_hired", "dateHired"], ["employment_type", "employmentType"],
      ["sss_no", "sssNo"], ["philhealth_no", "philhealthNo"], ["pagibig_no", "pagibigNo"], ["tin", "tin"],
    ];
    for (const [col, key] of plain) if (rec[col] !== undefined) input[key] = rec[col];
    // D231: words from a spreadsheet are matched in any case ("Regular", "MARRIED", "Male"); a value that still does not match says what the cell held
    const pick = (col: string, key: string, allowed: readonly string[], alias: Record<string, string> = {}) => {
      const v = rec[col];
      if (v === undefined) return;
      const k = v.trim().toLowerCase();
      const hit = alias[k] ?? allowed.find((a) => a.toLowerCase() === k);
      if (hit) input[key] = hit;
      else {
        delete input[key];
        errors.push(`${col}: "${v}" is not one of ${allowed.join(", ")}`);
      }
    };
    // common ways of writing the same type (D232); words that could mean more than one type, such as "permanent", are not guessed
    pick("employment_type", "employmentType", EMPLOYMENT_TYPES, {
      "project-based": "project", "project based": "project", projectbased: "project",
      contract: "contractual", "contract-based": "contractual", "contract based": "contractual",
      probation: "probationary",
      // D338: on-the-job trainees
      "on-the-job": "ojt", "on the job": "ojt", trainee: "ojt", intern: "ojt", internship: "ojt",
    });
    pick("civil_status", "civilStatus", ["single", "married", "widowed", "separated"]);
    pick("sex", "sex", ["M", "F"], { male: "M", female: "F" });
    if (rec["clocks_in_out"] !== undefined) {
      const b = yesNo(rec["clocks_in_out"]);
      if (b === undefined) errors.push(YES_NO_ERROR);
      else input["clocksInOut"] = b;
    }
    const refs: Array<[string, keyof typeof l, string, string]> = [
      ["department_code", "department", "departmentId", "department"], ["position_code", "position", "positionId", "position"], ["branch_code", "branch", "branchId", "branch"],
      ["cost_center_code", "cost_center", "costCenterId", "cost center"], ["job_grade_code", "job_grade", "jobGradeId", "job grade"], ["company_code", "company", "companyId", "company"],
    ];
    for (const [col, table, key, label] of refs) {
      const code = rec[col];
      if (code === undefined) continue;
      const id = l[table].get(code.toLowerCase());
      if (id === undefined) errors.push(table === "department" || table === "position" ? `${col}: "${code}" is a new ${label}; choose to add it or to use an existing one` : `${col}: unknown ${label} "${code}"`);
      else if (id === null) errors.push(`${col}: "${code}" matches more than one ${label}`);
      else input[key] = id;
    }
    if (rec["manager_employee_no"] !== undefined) {
      const [m] = await tx.query(`SELECT id FROM employee WHERE employee_no = $1 AND deleted_at IS NULL`, [rec["manager_employee_no"]]);
      if (!m) errors.push(`manager_employee_no: no employee has the number "${rec["manager_employee_no"]}"`);
      else input["managerEmployeeId"] = m["id"];
    }
    return { input, errors };
  }
}
