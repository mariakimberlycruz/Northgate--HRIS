import type { TestContext } from "./harness";
import { leaveWorld, type LeaveWorld, type Person } from "./leave-helpers";

export interface AttWorld extends LeaveWorld {
  empNo(p: Person): Promise<string>;
  /** Imports punches for a person: ["2025-03-03", "08:00", "in"], ... */
  punches(p: Person, rows: Array<[string, string, "in" | "out"]>): Promise<void>;
  days(p: Person, from: string, to: string): Promise<Array<Record<string, any>>>;
  day(p: Person, date: string): Promise<Record<string, any>>;
}

/** Local (Manila) time as an ISO instant. */
export const iso = (date: string, time: string): string => `${date}T${time}:00+08:00`;

/** The leave world plus the attendance approval workflows and their outcome delivery. */
export async function attWorld(ctx: TestContext, label = "att"): Promise<AttWorld> {
  const W = await leaveWorld(ctx, label);
  ctx.services.attendance.register(W.outbox);
  await ctx.services.attendance.setupWorkflows(W.T.tenantId, W.hr);
  const A = ctx.services.attendance;
  const empNo = async (p: Person) => (await ctx.admin.query(`SELECT employee_no FROM employee WHERE id = $1`, [p.empId])).rows[0].employee_no as string;
  return {
    ...W,
    empNo,
    async punches(p, rows) {
      const no = await empNo(p);
      const r = await A.importPunches(W.T.tenantId, W.hr, { rows: rows.map(([d, t, dir]) => ({ employeeNo: no, punchedAt: iso(d, t), direction: dir })) });
      if (r.errors.length > 0) throw new Error(`punch import failed: ${JSON.stringify(r.errors)}`);
    },
    async days(p, from, to) {
      return (await A.listDays(W.T.tenantId, W.hr, p.empId, { from, to })).days;
    },
    async day(p, date) {
      const d = (await A.listDays(W.T.tenantId, W.hr, p.empId, { from: date, to: date })).days[0];
      if (!d) throw new Error(`no attendance row for ${date}`);
      return d;
    },
  };
}

export const hhmm = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
