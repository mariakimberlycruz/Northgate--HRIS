import type { Principal } from "@northgate/platform-identity";
import { PASSWORD, type TestContext, type TestTenant } from "./harness";
import { BANK, SALARY, SSS, TIN, compensationInput, employeeInput, staff, type Staff } from "./hr-helpers";

export interface PrivacyPerson {
  empId: string;
  userId: string;
  email: string;
  employeeNo: string;
}

export interface PrivacyWorld {
  ctx: TestContext;
  T: TestTenant;
  S: Staff;
  hr: Principal;
  tok: Record<string, string>;
  /** Sign-in details by role name, for tests that drive the web app. */
  users: Record<string, { email: string; password: string }>;
  /** An employee with a login, government numbers, a bank account and a salary on file. */
  emp: PrivacyPerson;
  /** A second employee with a login. */
  emp2: PrivacyPerson;
  as(who: string, method: string, path: string, body?: unknown): ReturnType<TestContext["http"]>;
  person(over?: Record<string, unknown>, withUser?: boolean): Promise<PrivacyPerson>;
  /** Makes someone long separated (so no retention hold applies to the employee record), by the only way a test can: the owner's database role. */
  separateLongAgo(empId: string, on?: string): Promise<void>;
}

export const SENSITIVE_VALUES = [SSS, TIN, BANK, SALARY, SSS.replace(/-/g, ""), TIN.replace(/-/g, "")];

/** A company with one user per role (HR, payroll, approver, auditor, manager, a data protection officer, an employee) and fake people. */
export async function privacyWorld(ctx: TestContext, label = "priv"): Promise<PrivacyWorld> {
  const T = await ctx.newTenant(label, { seatLimit: 100 });
  const S = await staff(ctx, T);
  const hr = S.hr.principal;
  const tok: Record<string, string> = {};
  // access tokens last minutes and the tests move the clock by days, so a person whose token has expired signs in again, as a person would
  const creds: Record<string, { email: string; password: string }> = {};
  const login = async (who: string, c: { email: string; password: string }) => {
    creds[who] = c;
    tok[who] = (await ctx.signIn(T, c)).accessToken;
  };
  await login("owner", T.owner);
  await login("hr", S.hr.user);
  await login("payroll", S.payroll.user);
  await login("approver", S.approver.user);
  await login("auditor", S.auditor.user);
  await login("dpo", await ctx.addUser(T, "data_protection_officer"));
  await login("dpo2", await ctx.addUser(T, "data_protection_officer"));
  await login("manager", await ctx.addUser(T, "manager"));

  const person = async (over: Record<string, unknown> = {}, withUser = true): Promise<PrivacyPerson> => {
    const user = withUser ? await ctx.addUser(T, "employee") : null;
    const e = await ctx.services.employees.create(T.tenantId, hr, employeeInput({ ...(user ? { userId: user.userId } : {}), ...over }));
    await ctx.services.employees.setCompensation(T.tenantId, S.payroll.principal, e.id as string, compensationInput());
    return { empId: e.id as string, userId: user?.userId ?? "", email: user?.email ?? "", employeeNo: e["employeeNo"] as string };
  };
  const emp = await person({ sssNo: SSS, tin: TIN });
  const emp2 = await person();
  await login("employee", { email: emp.email, password: PASSWORD });
  await login("employee2", { email: emp2.email, password: PASSWORD });

  return {
    ctx, T, S, hr, tok, users: creds, emp, emp2,
    as: async (who, method, path, body) => {
      const call = () => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });
      let r = await call();
      if (r.status === 401 && creds[who]) {
        tok[who] = (await ctx.signIn(T, creds[who]!)).accessToken;
        r = await call();
      }
      return r;
    },
    person,
    async separateLongAgo(empId, on = "2010-06-30") {
      await ctx.admin.query(`UPDATE employee SET status = 'separated', separated_on = $2::date WHERE id = $1`, [empId, on]);
    },
  };
}
