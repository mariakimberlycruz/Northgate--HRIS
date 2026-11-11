import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { compensationInput, employeeInput, SALARY, staff, type Staff } from "./hr-helpers";

// AC-16: a back-dated promotion creates a new row with no overlap, attendance recomputation is requested, and rows that
// payroll may have used are never rewritten. Effective-dated history is append-only: only the end date of the row it
// splits may change.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let hr: Principal;
let payroll: Principal;
let P1: string;
let P2: string;
let D1: string;
let G1: string;
let G2: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("ac16", { seatLimit: 500 });
  S = await staff(ctx, T);
  hr = S.hr.principal;
  payroll = S.payroll.principal;
  const mk = async (kind: string, input: Record<string, unknown>) => (await ctx.services.org.create(T.tenantId, S.owner.principal, kind as never, input)).id as string;
  P1 = await mk("position", { code: "ANALYST", title: "Analyst" });
  P2 = await mk("position", { code: "SUPERVISOR", title: "Supervisor" });
  D1 = await mk("department", { code: "OPS", name: "Operations" });
  G1 = await mk("job_grade", { code: "G1", name: "Grade 1", rank: 1 });
  G2 = await mk("job_grade", { code: "G2", name: "Grade 2", rank: 2 });
});
afterAll(() => ctx.close());

async function newEmployee(over: Record<string, unknown> = {}) {
  const emp = await ctx.services.employees.create(T.tenantId, hr, employeeInput({ positionId: P1, departmentId: D1, jobGradeId: G1, ...over }));
  return emp.id as string;
}
const employment = async (id: string) =>
  (await ctx.admin.query(
    `SELECT id, event_type, position_id, department_id, job_grade_id, to_char(effective_from,'YYYY-MM-DD') AS "from", to_char(effective_to,'YYYY-MM-DD') AS "to",
            deleted_at IS NOT NULL AS gone, superseded_by
       FROM employment WHERE employee_id=$1 ORDER BY effective_from, created_at`, [id])).rows;
const live = async (id: string) => (await employment(id)).filter((r) => !r.gone);
const recomputes = async (id: string) => (await ctx.admin.query(`SELECT to_char(from_date,'YYYY-MM-DD') AS "from", reason, status FROM attendance_recompute_request WHERE employee_id=$1 ORDER BY created_at`, [id])).rows;

function expectGapFree(rows: Array<{ from: string; to: string | null }>): void {
  expect(rows.length).toBeGreaterThan(0);
  for (let i = 0; i < rows.length; i++) {
    const cur = rows[i]!;
    const next = rows[i + 1];
    if (next) {
      expect(cur.to, `row ${i} must end before row ${i + 1} starts`).not.toBeNull();
      const day = new Date(Date.parse(cur.to + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10);
      expect(day, `gap or overlap after ${JSON.stringify(cur)}`).toBe(next.from);
    } else {
      expect(cur.to, "the current row is open-ended").toBeNull();
    }
  }
}

describe("AC-16 effective-dated employment", () => {
  it("a back-dated promotion adds a new row, splits the old one, never overlaps, and asks for attendance to be recomputed", async () => {
    const id = await newEmployee();
    const before = (await live(id))[0]!;
    expect(before).toMatchObject({ event_type: "hire", from: "2024-02-01", to: null, position_id: P1 });
    expect(await recomputes(id)).toEqual([]); // the hire itself is not a correction of the past

    const r = await ctx.services.employees.recordEvent(T.tenantId, hr, id, {
      eventType: "promotion", effectiveFrom: "2025-06-01", positionId: P2, jobGradeId: G2, reason: "Promoted to supervisor",
    });
    expect(r).toMatchObject({ effectiveFrom: "2025-06-01", effectiveTo: null, backdated: true });

    const rows = await live(id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: before.id, event_type: "hire", from: "2024-02-01", to: "2025-05-31", position_id: P1, job_grade_id: G1 });
    expect(rows[1]).toMatchObject({ event_type: "promotion", from: "2025-06-01", to: null, position_id: P2, job_grade_id: G2, department_id: D1 }); // unchanged fields carry forward
    expectGapFree(rows);
    expect(await recomputes(id)).toEqual([{ from: "2025-06-01", reason: "employment.promotion", status: "pending" }]);
  });

  it("a future-dated change needs no recomputation", async () => {
    const id = await newEmployee();
    const r = await ctx.services.employees.recordEvent(T.tenantId, hr, id, { eventType: "transfer", effectiveFrom: "2099-01-01", departmentId: D1, reason: "Planned move" });
    expect(r.backdated).toBe(false);
    expect(await recomputes(id)).toEqual([]);
    expectGapFree(await live(id));
  });

  it("a change between two later rows splits the covering row and leaves the others alone", async () => {
    const id = await newEmployee();
    const e = ctx.services.employees;
    await e.recordEvent(T.tenantId, hr, id, { eventType: "promotion", effectiveFrom: "2025-06-01", positionId: P2, reason: "a" });
    await e.recordEvent(T.tenantId, hr, id, { eventType: "transfer", effectiveFrom: "2099-01-01", departmentId: D1, reason: "b" });
    const third = (await live(id)).at(-1)!;
    await e.recordEvent(T.tenantId, hr, id, { eventType: "correction", effectiveFrom: "2026-01-01", jobGradeId: G2, reason: "c" });
    const rows = await live(id);
    expect(rows.map((r) => [r.from, r.to])).toEqual([
      ["2024-02-01", "2025-05-31"], ["2025-06-01", "2025-12-31"], ["2026-01-01", "2098-12-31"], ["2099-01-01", null],
    ]);
    expect(rows.at(-1)!.id).toBe(third.id);
    expectGapFree(rows);
  });

  it("a correction on the first day of a row supersedes it, and the superseded row is kept as history", async () => {
    const id = await newEmployee();
    const e = ctx.services.employees;
    await e.recordEvent(T.tenantId, hr, id, { eventType: "promotion", effectiveFrom: "2025-06-01", positionId: P2, reason: "typo in position" });
    const wrong = (await live(id))[1]!;
    await e.recordEvent(T.tenantId, hr, id, { eventType: "correction", effectiveFrom: "2025-06-01", positionId: P1, reason: "wrong position was recorded" });
    const all = await employment(id);
    const old = all.find((r) => r.id === wrong.id)!;
    expect(old.gone).toBe(true);
    const current = (await live(id)).at(-1)!;
    expect(current).toMatchObject({ from: "2025-06-01", to: null, position_id: P1, event_type: "correction" });
    expect(old.superseded_by).toBe(current.id);
    expectGapFree(await live(id));
  });

  it("history is append-only: a split changes only the end date of the old row, never its content", async () => {
    const id = await newEmployee();
    const snap = (await ctx.admin.query(`SELECT position_id, department_id, job_grade_id, employment_type, event_type, reason, effective_from, created_at FROM employment WHERE employee_id=$1`, [id])).rows[0];
    await ctx.services.employees.recordEvent(T.tenantId, hr, id, { eventType: "promotion", effectiveFrom: "2025-01-01", positionId: P2, reason: "x" });
    const after = (await ctx.admin.query(`SELECT position_id, department_id, job_grade_id, employment_type, event_type, reason, effective_from, created_at FROM employment WHERE employee_id=$1 AND event_type='hire'`, [id])).rows[0];
    expect(after).toEqual(snap);

    const rowId = (await live(id))[0]!.id;
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE employment SET position_id=$2 WHERE id=$1`, [rowId, P2]))).rejects.toThrow(/history|append-only|immutable/i);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE employment SET effective_from='2020-01-01' WHERE id=$1`, [rowId]))).rejects.toThrow(/history|append-only|immutable/i);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`DELETE FROM employment WHERE id=$1`, [rowId]))).rejects.toThrow(/permission denied/i);
  });

  it("the database itself refuses overlapping rows", async () => {
    const id = await newEmployee();
    const cur = (await live(id))[0]!;
    await expect(
      ctx.admin.query(
        `INSERT INTO employment (id, tenant_id, employee_id, event_type, employment_type, effective_from, effective_to)
         VALUES (gen_random_uuid(), $1, $2, 'correction', 'regular', '2025-01-01', '2025-12-31')`, [T.tenantId, id]),
    ).rejects.toThrow(/overlap|exclusion|conflicting/i);
    expect(cur.to).toBeNull();
  });

  it("refuses dates before hire, after separation, malformed dates, unknown events, a missing reason and unknown references", async () => {
    const id = await newEmployee();
    const e = ctx.services.employees;
    const ev = (over: Record<string, unknown>) => e.recordEvent(T.tenantId, hr, id, { eventType: "transfer", effectiveFrom: "2025-01-01", departmentId: D1, reason: "r", ...over } as never);
    await expect(ev({ effectiveFrom: "2024-01-31" })).rejects.toMatchObject({ status: 400, code: "before_hire" });
    await expect(ev({ effectiveFrom: "2025-13-01" })).rejects.toMatchObject({ status: 400 });
    await expect(ev({ effectiveFrom: "yesterday" })).rejects.toMatchObject({ status: 400 });
    await expect(ev({ eventType: "demotion" })).rejects.toMatchObject({ status: 400 });
    await expect(ev({ reason: " " })).rejects.toMatchObject({ status: 400 });
    await expect(ev({ departmentId: "0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b" })).rejects.toMatchObject({ status: 400, code: "unknown_reference" });
    await expect(ev({ salary: "99999" })).rejects.toMatchObject({ status: 400 });

    await e.recordEvent(T.tenantId, hr, id, { eventType: "separation", effectiveFrom: "2025-03-01", reason: "Resigned" });
    await expect(ev({ effectiveFrom: "2025-04-01" })).rejects.toMatchObject({ status: 400, code: "after_end" });
    // the separation date is the first day the person is no longer employed: the chain ends with a one-day marker row
    const rows = await live(id);
    expect(rows.at(-1)).toMatchObject({ event_type: "separation", from: "2025-03-01", to: "2025-03-01" });
    expectGapFree(rows.map((r, i) => (i === rows.length - 1 ? { ...r, to: null } : r)));
  });

  it("only people who manage employees can record events, and they need to be able to see the employee", async () => {
    const id = await newEmployee();
    for (const who of [S.payroll.principal, S.employeeRole.principal, S.auditor.principal]) {
      await expect(ctx.services.employees.recordEvent(T.tenantId, who, id, { eventType: "transfer", effectiveFrom: "2025-01-01", departmentId: D1, reason: "r" })).rejects.toMatchObject({ status: 403 });
    }
  });

  it("simultaneous events on one employee are serialised: the chain stays valid", async () => {
    const id = await newEmployee();
    const dates = ["2024-06-01", "2024-09-01", "2025-01-01", "2025-04-01", "2025-08-01", "2025-12-01"];
    const results = await Promise.allSettled(
      dates.map((d, i) => ctx.services.employees.recordEvent(T.tenantId, hr, id, { eventType: "transfer", effectiveFrom: d, positionId: i % 2 ? P1 : P2, reason: `move ${i}` })),
    );
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const rows = await live(id);
    expect(rows).toHaveLength(dates.length + 1);
    expectGapFree(rows);
  });

  it("every event is in the audit log and in the hash chain, which still verifies", async () => {
    const id = await newEmployee();
    await ctx.services.employees.recordEvent(T.tenantId, hr, id, { eventType: "promotion", effectiveFrom: "2025-06-01", positionId: P2, reason: "Because" });
    const audit = (await ctx.admin.query(`SELECT action, actor_user_id, reason FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 ORDER BY seq`, [T.tenantId, id])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["employee.create", "employment.promotion"]));
    expect(audit.find((a) => a.action === "employment.promotion")).toMatchObject({ actor_user_id: S.hr.user.userId, reason: "Because" });
    expect((await ctx.services.chain.verifyAll()).broken.filter((b) => b.tenantId === T.tenantId)).toEqual([]);
  });
});

describe("AC-16 effective-dated compensation", () => {
  async function withComp() {
    const id = await newEmployee();
    await ctx.services.employees.setCompensation(T.tenantId, payroll, id, compensationInput());
    return id;
  }
  const comp = async (id: string) =>
    (await ctx.admin.query(
      `SELECT id, to_char(effective_from,'YYYY-MM-DD') AS "from", to_char(effective_to,'YYYY-MM-DD') AS "to", encode(basic_rate_enc,'hex') AS rate, deleted_at IS NOT NULL AS gone
         FROM employee_compensation WHERE employee_id=$1 ORDER BY effective_from, created_at`, [id])).rows.filter((r) => !r.gone);

  it("the first row starts at the hire date; a back-dated raise adds a row and never rewrites the old ciphertext", async () => {
    const id = await newEmployee();
    await expect(ctx.services.employees.setCompensation(T.tenantId, payroll, id, compensationInput({ effectiveFrom: "2025-01-01" }))).rejects.toMatchObject({ status: 400, code: "first_row_must_start_at_hire" });
    await ctx.services.employees.setCompensation(T.tenantId, payroll, id, compensationInput());
    const [first] = await comp(id);

    const r = await ctx.services.employees.setCompensation(T.tenantId, payroll, id, compensationInput({ effectiveFrom: "2025-06-01", basicRate: "35000", reason: "Merit increase" }));
    expect(r).toMatchObject({ effectiveFrom: "2025-06-01", effectiveTo: null });
    const rows = await comp(id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: first!.id, from: "2024-02-01", to: "2025-05-31", rate: first!.rate }); // same ciphertext, only the end date moved
    expectGapFree(rows);
  });

  it("needs compensation.manage and a clean amount", async () => {
    const id = await newEmployee();
    await expect(ctx.services.employees.setCompensation(T.tenantId, hr, id, compensationInput())).rejects.toMatchObject({ status: 403 });
    for (const bad of [{ basicRate: "-1" }, { basicRate: "1.00001" }, { basicRate: "abc" }, { basicRate: 0.1 + 0.2 }, { payBasis: "weekly" }, { dailyRateFactor: 0 }, { bankAccount: "12" }, { allowances: [{ component: "RICE", amount: 1.00001 }] }]) {
      await expect(ctx.services.employees.setCompensation(T.tenantId, payroll, id, compensationInput(bad)), JSON.stringify(bad)).rejects.toMatchObject({ status: 400 });
    }
    await ctx.services.employees.setCompensation(T.tenantId, payroll, id, compensationInput({ allowances: [{ component: "RICE", amount: "1500" }] }));
  });

  it("the history shows no amounts unless the viewer may see salary, and the audit log never holds them", async () => {
    const id = await withComp();
    const asPayroll = await ctx.services.employees.compensationHistory(T.tenantId, payroll, id);
    expect(asPayroll[0]).toMatchObject({ payBasis: "monthly", dailyRateFactor: 261, hasBankAccount: true });
    expect(JSON.stringify(asPayroll)).not.toContain(SALARY);
    const audit = JSON.stringify((await ctx.admin.query(`SELECT before, after, reason FROM audit_log WHERE tenant_id=$1 AND entity_id=$2`, [T.tenantId, id])).rows);
    expect(audit).not.toContain("30000");
    expect(audit).not.toContain("0123456789012");
  });

  it("compensation rows cannot be edited in place, only closed", async () => {
    const id = await withComp();
    const [row] = await comp(id);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE employee_compensation SET daily_rate_factor=313 WHERE id=$1`, [row!.id]))).rejects.toThrow(/history|append-only|immutable/i);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE employee_compensation SET basic_rate_enc='\\x00' WHERE id=$1`, [row!.id]))).rejects.toThrow(/history|append-only|immutable/i);
  });
});
