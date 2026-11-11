import { OutboxService } from "@northgate/platform-jobs";
import type { Principal } from "@northgate/platform-identity";
import type { TestContext, TestTenant } from "./harness";
import { employeeInput, principalOf, staff, type Staff } from "./hr-helpers";

export interface Person {
  empId: string;
  userId: string;
  email: string;
  principal: Principal;
}

export interface LeaveWorld {
  ctx: TestContext;
  T: TestTenant;
  S: Staff;
  hr: Principal;
  mgr: Person;
  emp: Person;
  emp2: Person;
  /** Delivers the workflow outcome events to the leave module, as the worker does. */
  dispatch(): Promise<void>;
  outbox: OutboxService;
  person(role: string, over?: Record<string, unknown>): Promise<Person>;
}

// Dates used by the tests are far in the future so that "before the leave starts" is always true.
// 2030-03-04 is a Monday: 05 Tue, 06 Wed, 07 Thu, 08 Fri, 09 Sat, 10 Sun, 11 Mon, 12 Tue.
export const MON = "2030-03-04";

/** A tenant with HR, a manager and two of their reports (all with login accounts), the default leave approval and its outcome delivery. */
export async function leaveWorld(ctx: TestContext, label = "leave", opts: { workflow?: boolean } = {}): Promise<LeaveWorld> {
  const T = await ctx.newTenant(label, { seatLimit: 100 });
  const S = await staff(ctx, T);
  const hr = S.hr.principal;
  const person = async (role: string, over: Record<string, unknown> = {}): Promise<Person> => {
    const user = await ctx.addUser(T, role);
    const e = await ctx.services.employees.create(T.tenantId, hr, employeeInput({ userId: user.userId, ...over }));
    return { empId: e.id as string, userId: user.userId, email: user.email, principal: await principalOf(ctx, T, user.userId) };
  };
  const mgr = await person("manager");
  const emp = await person("employee", { managerEmployeeId: mgr.empId });
  const emp2 = await person("employee", { managerEmployeeId: mgr.empId });

  if (opts.workflow !== false) await ctx.services.leave.setupWorkflow(T.tenantId, hr);

  const outbox = new OutboxService(ctx.services.db, ctx.clock, { topicPrefix: "workflow.", tenantId: T.tenantId });
  ctx.services.leave.register(outbox);
  for (const t of ["workflow.task_assigned", "workflow.reminder", "workflow.escalated"]) outbox.register(t, async () => {});
  const dispatch = async () => {
    for (let i = 0; i < 3; i++) await outbox.dispatchBatch(200);
  };
  return { ctx, T, S, hr, mgr, emp, emp2, dispatch, outbox, person };
}

export const ledgerRows = async (ctx: TestContext, T: TestTenant, employeeId: string, typeId?: string) =>
  (
    await ctx.admin.query(
      `SELECT entry_type, days::text AS days, ref_type, ref_id, to_char(effective_date,'YYYY-MM-DD') AS eff, period_key
         FROM leave_ledger WHERE tenant_id = $1 AND employee_id = $2 ${typeId ? "AND leave_type_id = $3" : ""} ORDER BY created_at, id`,
      typeId ? [T.tenantId, employeeId, typeId] : [T.tenantId, employeeId],
    )
  ).rows as Array<{ entry_type: string; days: string; ref_type: string; ref_id: string; eff: string; period_key: string | null }>;

export const sumLedger = async (ctx: TestContext, T: TestTenant, employeeId: string, typeId: string, asOf?: string): Promise<string> =>
  (
    await ctx.admin.query(
      `SELECT COALESCE(SUM(days), 0)::numeric(8,2)::text AS s FROM leave_ledger WHERE tenant_id=$1 AND employee_id=$2 AND leave_type_id=$3 ${asOf ? "AND effective_date <= $4::date" : ""}`,
      asOf ? [T.tenantId, employeeId, typeId, asOf] : [T.tenantId, employeeId, typeId],
    )
  ).rows[0].s;
