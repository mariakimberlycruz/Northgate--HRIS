import { recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden } from "@northgate/validation";
import { businessDate, loadScope } from "./access.js";
import { CsvError, parseCsv } from "./csv.js";
import type { EmployeeService } from "./employees.js";

export interface ImportRowReport {
  /** 1-based line in the uploaded file. */
  line: number;
  employeeNo?: string;
  errors: string[];
}

export interface ImportReport {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  /** One entry per rejected row. */
  rows: ImportRowReport[];
}

const MAX_BYTES = 5 * 1024 * 1024;
const REQUIRED = ["first_name", "last_name", "birth_date", "sex", "email_work", "date_hired", "employment_type"];
const OPTIONAL = [
  "employee_no", "middle_name", "civil_status", "mobile", "company_code", "department_code", "position_code", "branch_code", "cost_center_code",
  "job_grade_code", "manager_employee_no", "sss_no", "philhealth_no", "pagibig_no", "tin",
];
const ALLOWED = new Set([...REQUIRED, ...OPTIONAL]);

const CAMEL_TO_COLUMN: Record<string, string> = {
  firstName: "first_name", middleName: "middle_name", lastName: "last_name", birthDate: "birth_date", civilStatus: "civil_status", emailWork: "email_work",
  dateHired: "date_hired", employmentType: "employment_type", employeeNo: "employee_no", sssNo: "sss_no", philhealthNo: "philhealth_no", pagibigNo: "pagibig_no",
};
const camelToColumns = (msg: string): string => msg.replace(/\b[a-z]+(?:[A-Z][a-z]+)+\b/g, (w) => CAMEL_TO_COLUMN[w] ?? w);

/** What a DomainError means in the language of the file's columns. */
function describe(err: DomainError): string[] {
  switch (err.code) {
    case "validation_error":
      return err.message.replace(/^Invalid request:\s*/, "").split("; ").map(camelToColumns);
    case "duplicate_employee_no": return ["employee_no: that employee number is already in use (duplicate)"];
    case "duplicate_email": return ["email_work: another employee already has that work email (duplicate)"];
    case "possible_duplicate": return ["possible duplicate: this looks like someone who is already on file (same name and birth date, or the same government ID)"];
    case "position_full": return [`position_code: ${err.message}`];
    case "position_closed": return [`position_code: ${err.message}`];
    default: return [err.message];
  }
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
  ) {}

  async run(tenantId: string, principal: Principal, csv: unknown, opts: { dryRun: boolean }): Promise<ImportReport> {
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

    const report: ImportReport = { dryRun: opts.dryRun, total: parsed.rows.length, imported: 0, rejected: 0, rows: [] };
    try {
      await this.db.withTenant(tenantId, async (tx) => {
        const scope = await loadScope(tx, principal, businessDate(this.clock.now()));
        if (!authorize(principal, "employee.manage", { tenantId }, scope).allowed) throw forbidden();
        const lookups = await this.lookups(tx);

        for (const [i, cells] of parsed.rows.entries()) {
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
          if (mapped.errors.length > 0) {
            report.rejected++;
            report.rows.push({ line, ...(rec["employee_no"] ? { employeeNo: rec["employee_no"] } : {}), errors: mapped.errors });
            continue;
          }
          await tx.query("SAVEPOINT import_row");
          try {
            await this.employees.createIn(tx, tenantId, principal, mapped.input, { scope });
            await tx.query("RELEASE SAVEPOINT import_row");
            report.imported++;
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT import_row");
            report.rejected++;
            const errors = err instanceof DomainError ? describe(err) : [`could not be saved: ${err instanceof Error ? err.message : String(err)}`];
            report.rows.push({ line, ...(rec["employee_no"] ? { employeeNo: rec["employee_no"] } : {}), errors });
            if (err instanceof DomainError && err.status === 403) throw err; // not allowed at all: stop, do not report a thousand rows
          }
        }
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

  private async toInput(tx: Tx, rec: Record<string, string>, l: Awaited<ReturnType<EmployeeImportService["lookups"]>>): Promise<{ input: Record<string, unknown>; errors: string[] }> {
    const errors: string[] = [];
    const input: Record<string, unknown> = {};
    const plain: Array<[string, string]> = [
      ["employee_no", "employeeNo"], ["first_name", "firstName"], ["middle_name", "middleName"], ["last_name", "lastName"], ["birth_date", "birthDate"], ["sex", "sex"],
      ["civil_status", "civilStatus"], ["email_work", "emailWork"], ["mobile", "mobile"], ["date_hired", "dateHired"], ["employment_type", "employmentType"],
      ["sss_no", "sssNo"], ["philhealth_no", "philhealthNo"], ["pagibig_no", "pagibigNo"], ["tin", "tin"],
    ];
    for (const [col, key] of plain) if (rec[col] !== undefined) input[key] = rec[col];
    const refs: Array<[string, keyof typeof l, string, string]> = [
      ["department_code", "department", "departmentId", "department"], ["position_code", "position", "positionId", "position"], ["branch_code", "branch", "branchId", "branch"],
      ["cost_center_code", "cost_center", "costCenterId", "cost center"], ["job_grade_code", "job_grade", "jobGradeId", "job grade"], ["company_code", "company", "companyId", "company"],
    ];
    for (const [col, table, key, label] of refs) {
      const code = rec[col];
      if (code === undefined) continue;
      const id = l[table].get(code.toLowerCase());
      if (id === undefined) errors.push(`${col}: unknown ${label} "${code}"`);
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
