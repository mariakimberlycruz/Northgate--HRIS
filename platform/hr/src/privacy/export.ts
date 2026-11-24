import { newId, recordAudit, type Tx } from "@northgate/platform-db";
import { fieldVisible, type Principal } from "@northgate/platform-identity";
import { DomainError, notFound, parse } from "@northgate/validation";
import { z } from "zod";
import type { EmployeeService } from "../employees.js";
import { ConsentService } from "./consent.js";
import { fail, iso, need, uuidOr404, type PrivacyDeps } from "./common.js";

// Export of a person's own data, in a form a person can read (JSON or plain text), logged. Two paths:
//  - the person's own: government numbers, bank account and salary are read through the logged reader AS THAT PERSON (reason recorded),
//    because they are entitled to see their own;
//  - a staff member's, for an access request: those values are shown only as "on file", never read, and the file says so.
// Neither contains anyone else's data.

const GOV = ["sss_no", "philhealth_no", "pagibig_no", "tin"] as const;
const SENSITIVE = [...GOV, "salary", "bank_account"] as const;
const SECTIONS = ["profile", "employment", "compensation", "governmentIds", "documents", "leave", "attendance", "payslips", "notices", "consent", "privacyRequests", "certificates", "kpi", "account"] as const;

const formatSchema = z.object({ format: z.enum(["json", "text"]).default("json"), requestId: z.string().uuid().optional() }).strict();
const bodySchema = z.object({ format: z.enum(["json", "text"]).default("json") }).strict();

export interface ExportFile {
  format: "json" | "text";
  filename: string;
  content: string;
  note?: string;
}

type Sections = Record<(typeof SECTIONS)[number], unknown>;

const ENC_COL: Record<(typeof GOV)[number], string> = { sss_no: "sss_no_enc", philhealth_no: "philhealth_no_enc", pagibig_no: "pagibig_no_enc", tin: "tin_enc" };

export interface ExportDeps extends PrivacyDeps {
  employees: EmployeeService;
}

export class ExportService {
  constructor(private readonly d: ExportDeps) {}

  /** Everything the product holds about one person, as readable sections. `values` is the hidden values the person may see (empty for staff). */
  private async gather(tx: Tx, employeeId: string, values: Record<string, string> | null): Promise<{ sections: Sections; employeeNo: string }> {
    const [e] = await tx.query(
      `SELECT e.*, to_char(e.birth_date,'YYYY-MM-DD') AS birth_s, to_char(e.date_hired,'YYYY-MM-DD') AS hired_s, to_char(e.separated_on,'YYYY-MM-DD') AS sep_s FROM employee e WHERE e.id = $1`,
      [employeeId],
    );
    if (!e) throw notFound("Employee");
    const changes = await tx.query(
      `SELECT action, occurred_at, actor_role, (SELECT array_agg(k) FROM jsonb_object_keys(COALESCE(after, '{}'::jsonb)) k) AS fields
         FROM audit_log WHERE entity IN ('employee', 'employee_compensation') AND entity_id = $1 ORDER BY seq DESC LIMIT 200`,
      [employeeId],
    );
    const employment = await tx.query(
      `SELECT m.event_type, to_char(m.effective_from,'YYYY-MM-DD') AS f, to_char(m.effective_to,'YYYY-MM-DD') AS t, m.employment_type, m.reason, d.name AS department, p.title AS position
         FROM employment m LEFT JOIN department d ON d.id = m.department_id LEFT JOIN position p ON p.id = m.position_id
        WHERE m.employee_id = $1 AND m.deleted_at IS NULL ORDER BY m.effective_from`,
      [employeeId],
    );
    const comp = await tx.query(
      `SELECT pay_basis, daily_rate_factor, is_minimum_wage_earner, to_char(effective_from,'YYYY-MM-DD') AS f, to_char(effective_to,'YYYY-MM-DD') AS t, reason,
              (basic_rate_enc IS NOT NULL) AS has_salary, (bank_account_enc IS NOT NULL) AS has_bank
         FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY effective_from`,
      [employeeId],
    );
    const latest = comp[comp.length - 1];
    const payItems = await tx.query(
      `SELECT c.name, c.kind, i.amount::text AS amount, to_char(i.start_date,'YYYY-MM-DD') AS s, to_char(i.end_date,'YYYY-MM-DD') AS e, to_char(i.stopped_from,'YYYY-MM-DD') AS stop, i.note
         FROM employee_pay_item i JOIN pay_component c ON c.id = i.component_id WHERE i.employee_id = $1 AND i.deleted_at IS NULL ORDER BY i.start_date`,
      [employeeId],
    );
    const certificates = await tx.query(
      `SELECT c.certificate_name, c.purpose, c.include_salary, c.status, c.reference_no, c.created_at, c.decided_at,
              (SELECT array_agg(a.label ORDER BY a.position) FROM certificate_attachment a WHERE a.request_id = c.id AND a.role = 'requirement' AND a.deleted_at IS NULL) AS attached
         FROM coe_request c WHERE c.employee_id = $1 AND c.deleted_at IS NULL ORDER BY c.created_at`,
      [employeeId],
    );
    // KPI scorecards (D304-D312): the person's KPIs, their own evaluation, and the manager's once the scorecard is final
    const kpiCards = await tx.query(
      `SELECT s.id, c.name AS cycle, to_char(c.period_start,'YYYY-MM-DD') AS ps, to_char(c.period_end,'YYYY-MM-DD') AS pe, s.status, s.overall_score::text AS overall, s.rating_label,
              s.manager_comment, s.employee_comment, s.acknowledged_at
         FROM perf_scorecard s JOIN perf_cycle c ON c.id = s.cycle_id WHERE s.employee_id = $1 AND s.deleted_at IS NULL ORDER BY c.period_start`,
      [employeeId],
    );
    const kpiItems = kpiCards.length
      ? await tx.query(
          `SELECT scorecard_id, title, description, how_measured, measure_type, unit, weight::text AS weight, target::text AS target, actual::text AS actual, achievement_pct::text AS pct,
                  self_score::text AS self_score, self_comment, manager_score::text AS manager_score, manager_comment
             FROM perf_item WHERE scorecard_id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY sort, created_at`,
          [kpiCards.map((k) => k["id"])],
        )
      : [];
    const docs = await tx.query(
      `SELECT d.title, d.doc_type, d.status, to_char(d.expires_on,'YYYY-MM-DD') AS exp, (SELECT count(*)::int FROM document_version v WHERE v.document_id = d.id) AS versions FROM document d WHERE d.employee_id = $1 AND d.deleted_at IS NULL ORDER BY d.created_at`,
      [employeeId],
    );
    const leaves = await tx.query(
      `SELECT t.name AS leave_type, to_char(r.start_date,'YYYY-MM-DD') AS s, to_char(r.end_date,'YYYY-MM-DD') AS e, r.days::text AS days, r.status, r.reason FROM leave_request r JOIN leave_type t ON t.id = r.leave_type_id WHERE r.employee_id = $1 AND r.deleted_at IS NULL ORDER BY r.start_date`,
      [employeeId],
    );
    const ledger = await tx.query(`SELECT t.name AS leave_type, l.entry_type, l.days::text AS days, to_char(l.effective_date,'YYYY-MM-DD') AS eff, l.reason FROM leave_ledger l JOIN leave_type t ON t.id = l.leave_type_id WHERE l.employee_id = $1 ORDER BY l.effective_date, l.created_at`, [employeeId]);
    const days = await tx.query(
      `SELECT to_char(work_date,'YYYY-MM-DD') AS d, status, day_type, worked_minutes, late_minutes, undertime_minutes FROM attendance_day WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY work_date DESC LIMIT 366`,
      [employeeId],
    );
    const punches = await tx.query(`SELECT punched_at, direction, source FROM time_log WHERE employee_id = $1 ORDER BY punched_at DESC LIMIT 1000`, [employeeId]);
    const slips = await tx.query(
      `SELECT to_char(r.period_start,'YYYY-MM-DD') AS ps, to_char(r.period_end,'YYYY-MM-DD') AS pe, to_char(r.pay_date,'YYYY-MM-DD') AS pd, r.status, x.gross::text AS gross, x.net::text AS net
         FROM payroll_run_employee x JOIN payroll_run r ON r.id = x.run_id WHERE x.employee_id = $1 AND r.status IN ('locked','paid','posted') AND x.status = 'computed' ORDER BY r.period_end`,
      [employeeId],
    );
    const [acct] = e["user_id"] ? await tx.query(`SELECT email, status, (mfa_enrolled_at IS NOT NULL) AS mfa FROM app_user WHERE id = $1`, [e["user_id"]]) : [];
    const notices = e["user_id"] ? await tx.query(`SELECT title, created_at, read_at FROM notification WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`, [e["user_id"]]) : [];
    const consent = await ConsentService.history(tx, employeeId);
    const requests = await tx.query(`SELECT request_type, status, channel, to_char(received_on,'YYYY-MM-DD') AS recv, to_char(due_on,'YYYY-MM-DD') AS due, decision FROM privacy_request WHERE employee_id = $1 ORDER BY created_at`, [employeeId]);

    const shown = (key: string, present: boolean): string => (values ? (present ? (values[key] ?? "hidden for your role") : "not on file") : present ? "on file" : "not on file");
    const govIds: Record<string, string> = {};
    for (const k of GOV) govIds[k] = shown(k, Boolean(e[ENC_COL[k]]));
    const sections: Sections = {
      profile: {
        employeeNo: e["employee_no"], firstName: e["first_name"], middleName: e["middle_name"], lastName: e["last_name"], birthDate: e["birth_s"], sex: e["sex"], civilStatus: e["civil_status"],
        workEmail: e["email_work"], mobile: e["mobile"], status: e["status"], dateHired: e["hired_s"], separatedOn: e["sep_s"],
        changeHistory: changes.map((c) => ({ action: c["action"], at: iso(c["occurred_at"]), byRole: c["actor_role"], fields: c["fields"] ?? [] })),
      },
      employment: employment.map((m) => ({ event: m["event_type"], from: m["f"], to: m["t"], employmentType: m["employment_type"], department: m["department"], position: m["position"], reason: m["reason"] })),
      compensation: {
        salary: shown("salary", Boolean(latest?.["has_salary"])),
        bank_account: shown("bank_account", Boolean(latest?.["has_bank"])),
        history: comp.map((c) => ({ payBasis: c["pay_basis"], dailyRateFactor: c["daily_rate_factor"], minimumWageEarner: c["is_minimum_wage_earner"], from: c["f"], to: c["t"], reason: c["reason"] })),
        payItems: payItems.map((i) => ({ item: i["name"], kind: i["kind"], from: i["s"], to: i["e"], stoppedFrom: i["stop"], note: i["note"], ...(values ? { amountPerPay: i["amount"] } : {}) })),
      },
      governmentIds: govIds,
      documents: docs.map((x) => ({ title: x["title"], type: x["doc_type"], status: x["status"], expiresOn: x["exp"], versions: x["versions"] })),
      leave: { requests: leaves.map((r) => ({ type: r["leave_type"], from: r["s"], to: r["e"], days: r["days"], status: r["status"], reason: r["reason"] })), ledger: ledger.map((l) => ({ type: l["leave_type"], entry: l["entry_type"], days: l["days"], on: l["eff"], reason: l["reason"] })) },
      attendance: { days: days.map((a) => ({ date: a["d"], status: a["status"], dayType: a["day_type"], workedMinutes: a["worked_minutes"], lateMinutes: a["late_minutes"], undertimeMinutes: a["undertime_minutes"] })), punches: punches.map((p) => ({ at: iso(p["punched_at"]), direction: p["direction"], source: p["source"] })) },
      payslips: slips.map((s) => ({ periodStart: s["ps"], periodEnd: s["pe"], payDate: s["pd"], status: s["status"], ...(values ? { gross: s["gross"], net: s["net"] } : {}) })),
      notices: notices.map((n) => ({ title: n["title"], at: iso(n["created_at"]), readAt: iso(n["read_at"]) })),
      consent: consent.map((c) => ({ purpose: c.purposeLabel, legalBasis: c.legalBasis, status: c.status, source: c.source, effectiveOn: c.effectiveOn, recordedAt: c.recordedAt })),
      certificates: certificates.map((c) => ({ certificate: c["certificate_name"] ?? "Certificate of employment", purpose: c["purpose"], documentsAttached: c["attached"] ?? [], salaryStated: c["include_salary"], status: c["status"], referenceNo: c["reference_no"], requestedAt: iso(c["created_at"]), decidedAt: iso(c["decided_at"]) })),
      kpi: kpiCards.map((k) => {
        const final = k["status"] === "finalized";
        return {
          review: k["cycle"], period: `${k["ps"]} to ${k["pe"]}`, status: k["status"], ...(final ? { overallScore: k["overall"], rating: k["rating_label"], managerComment: k["manager_comment"] } : {}),
          yourComment: k["employee_comment"], acknowledgedAt: iso(k["acknowledged_at"]),
          kpis: kpiItems.filter((i) => i["scorecard_id"] === k["id"]).map((i) => ({
            kpi: i["title"], details: i["description"], howMeasured: i["how_measured"], type: i["measure_type"], unit: i["unit"], weightPct: i["weight"], target: i["target"], actual: i["actual"],
            achievedPct: i["pct"], yourScore: i["self_score"], yourComment: i["self_comment"], ...(final ? { managerScore: i["manager_score"], managerComment: i["manager_comment"] } : {}),
          })),
        };
      }),
      privacyRequests: requests.map((r) => ({ type: r["request_type"], status: r["status"], channel: r["channel"], receivedOn: r["recv"], dueOn: r["due"], decision: r["decision"] })),
      account: acct ? { email: acct["email"], status: acct["status"], twoStepEnrolled: Boolean(acct["mfa"]) } : null,
    };
    return { sections, employeeNo: e["employee_no"] };
  }

  private render(format: "json" | "text", scope: "self" | "request", masked: boolean, employeeNo: string, sections: Sections, now: Date): ExportFile {
    const stamp = now.toISOString().slice(0, 10);
    if (format === "json") {
      const content = JSON.stringify({ generatedAt: now.toISOString(), scope, masked, subject: { employeeNo }, sections }, null, 2);
      return { format, filename: `${scope === "self" ? "my-data" : "data-export"}-${employeeNo}-${stamp}.json`, content };
    }
    const lines: string[] = [scope === "self" ? "Your personal data" : `Personal data held about employee ${employeeNo}`, `Produced ${now.toISOString()}`, ""];
    if (masked) lines.push("Government numbers, bank account and salary are shown only as 'on file'. The person sees the values in their own export when signed in.", "");
    const put = (title: string, value: unknown, indent = 0) => {
      const pad = "  ".repeat(indent);
      if (value === null || value === undefined || value === "") lines.push(`${pad}${title}: -`);
      else if (Array.isArray(value)) {
        lines.push(`${pad}${title}: ${value.length === 0 ? "none" : value.length}`);
        value.forEach((v, i) => (typeof v === "object" && v !== null ? lines.push(`${pad}  ${i + 1}. ${Object.entries(v as object).map(([k, x]) => `${k}: ${Array.isArray(x) ? x.join("/") : (x ?? "-")}`).join("; ")}`) : lines.push(`${pad}  ${i + 1}. ${v}`)));
      } else if (typeof value === "object") {
        lines.push(`${pad}${title}`);
        Object.entries(value as object).forEach(([k, x]) => put(label(k), x, indent + 1));
      } else lines.push(`${pad}${title}: ${value}`);
    };
    const heads: Record<string, string> = {
      profile: "Profile", employment: "Employment history", compensation: "Pay", governmentIds: "Government numbers", documents: "Documents", leave: "Leave", attendance: "Time and attendance", payslips: "Payslips",
      notices: "Notices sent to you", consent: "Consent and legal basis", privacyRequests: "Privacy requests", certificates: "Certificates", kpi: "KPI scorecards", account: "Sign-in account",
    };
    for (const k of SECTIONS) {
      lines.push(`== ${heads[k]} ==`);
      const v = sections[k];
      if (k === "profile") {
        const p = v as Record<string, unknown>;
        put("Employee number", p["employeeNo"]);
        for (const [key, x] of Object.entries(p)) if (key !== "employeeNo") put(label(key), x);
      } else if (v && typeof v === "object" && !Array.isArray(v)) Object.entries(v as object).forEach(([key, x]) => put(label(key), x));
      else put(heads[k]!, v);
      lines.push("");
    }
    return { format, filename: `${scope === "self" ? "my-data" : "data-export"}-${employeeNo}-${stamp}.txt`, content: lines.join("\n") };
  }

  /** The person's own export, signed in as themselves. */
  async own(tenantId: string, principal: Principal, query: Record<string, unknown>): Promise<ExportFile> {
    const q = parse(formatSchema, query);
    const now = this.d.clock.now();
    const head = await this.d.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id, employee_no FROM employee WHERE user_id = $1 AND deleted_at IS NULL AND erased_at IS NULL`, [principal.userId]);
      if (!e) throw fail(404, "no_employee_record", "There is no employee record linked to your sign-in.");
      if (q.requestId) {
        const [r] = await tx.query(`SELECT employee_id, request_type, status FROM privacy_request WHERE id = $1`, [q.requestId]);
        if (!r || r["employee_id"] !== e["id"]) throw notFound("Request");
        if (r["request_type"] !== "access") throw fail(409, "not_an_access_request", "That request is not an access request.");
      }
      return { empId: e["id"] as string };
    });
    // hidden values: read through the logged reader, as the person, with a reason that names the export (and the request when there is one)
    const want = SENSITIVE.filter((k) => fieldVisible(principal, k));
    let values: Record<string, string> = {};
    if (want.length > 0) {
      try {
        const r = await this.d.employees.reveal(tenantId, principal, head.empId, { fields: [...want], reason: `Data subject export of my own data${q.requestId ? ` (request ${q.requestId})` : ""}` });
        values = r.values;
      } catch (e) {
        if (!(e instanceof DomainError) || e.code !== "no_data") throw e;
      }
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { sections, employeeNo } = await this.gather(tx, head.empId, values);
      const file = this.render(q.format, "self", false, employeeNo, sections, now);
      await recordAudit(tx, { tenantId, action: "privacy.export", entity: "employee", entityId: head.empId, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { format: q.format, scope: "self", sections: [...SECTIONS], ...(q.requestId ? { requestId: q.requestId } : {}) }, occurredAt: now });
      if (q.requestId) await this.requestEvent(tx, tenantId, q.requestId, principal.userId, "Export produced by the person themselves", q.format, "self");
      return file;
    });
  }

  private async requestEvent(tx: Tx, tenantId: string, requestId: string, actor: string, note: string, format: string, scope: string): Promise<void> {
    await tx.query(
      `INSERT INTO privacy_request_event (id, tenant_id, request_id, event_type, note, data, actor_user_id, occurred_at) VALUES ($1,$2,$3,'export_produced',$4,$5,$6,$7)`,
      [newId(), tenantId, requestId, note, JSON.stringify({ format, scope }), actor, this.d.clock.now()],
    );
  }

  /** An export staff produce for an access request: masked. */
  async forRequest(tenantId: string, principal: Principal, requestId: string, input: unknown): Promise<ExportFile> {
    need(principal, "privacy.manage", tenantId);
    uuidOr404(requestId, "Request");
    const now = this.d.clock.now();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(`SELECT * FROM privacy_request WHERE id = $1 FOR UPDATE`, [requestId]);
      if (!r) throw notFound("Request");
      const v = parse(bodySchema, input);
      if (!["received", "in_progress"].includes(r["status"])) throw fail(409, "request_closed", "This request is closed. It can be read but not changed.");
      if (r["request_type"] !== "access") throw fail(409, "not_an_access_request", "A data export is produced for access requests only.");
      const { sections, employeeNo } = await this.gather(tx, r["employee_id"], null);
      const file = this.render(v.format, "request", true, employeeNo, sections, now);
      await recordAudit(tx, { tenantId, action: "privacy.export", entity: "employee", entityId: r["employee_id"], actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { format: v.format, scope: "request", masked: true, requestId, sections: [...SECTIONS] }, occurredAt: now });
      await this.requestEvent(tx, tenantId, requestId, principal.userId, "Masked export produced for the request", v.format, "request");
      if (r["status"] === "received") await tx.query(`UPDATE privacy_request SET status = 'in_progress', updated_by = $2 WHERE id = $1`, [requestId, principal.userId]);
      return { ...file, note: "Numbers, bank account and salary are shown only as 'on file'. The person gets the values in their own export, signed in (My data), which is logged as read by them." };
    });
  }
}

const label = (k: string): string => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
