import { describe, expect, it } from "vitest";
import { supportMayRead } from "./support.js";
import { supportGrants, SUPPORT_LEVELS } from "./rbac.js";

const ID = "01a2967f-1bfa-749a-b7c0-97b97a8973af";

describe("what a support session may read (D345)", () => {
  it("config level: settings, people accounts, roles, the structure and the rules in force", () => {
    for (const p of ["/v1/users", `/v1/users/${ID}`, "/v1/roles", "/v1/roles/areas", "/v1/tenant", "/v1/org/departments", "/v1/org/chart", "/v1/rules/sets", `/v1/rules/versions/${ID}`, "/v1/support/session", "/v1/users/"]) {
      expect(supportMayRead(p, "config"), p).toBe(true);
    }
  });

  it("config level opens no people records, leave or attendance; records level adds exactly those", () => {
    const records = ["/v1/employees", `/v1/employees/${ID}`, `/v1/employees/${ID}/employment`, "/v1/leave/requests", `/v1/leave/employees/${ID}/balance`, "/v1/attendance/days", `/v1/attendance/employees/${ID}/time-entries`];
    for (const p of records) {
      expect(supportMayRead(p, "config"), `config ${p}`).toBe(false);
      expect(supportMayRead(p, "records"), `records ${p}`).toBe(true);
    }
  });

  it("never opens pay, files, exports, the audit and access logs, privacy cases, integrations, time clocks or the company's own support page", () => {
    const never = [
      `/v1/employees/${ID}/compensation`, `/v1/employees/${ID}/reveal`, `/v1/employees/${ID}/documents`, "/v1/employees/approvers-export", "/v1/org/export",
      "/v1/audit-log", "/v1/audit-log/verification", "/v1/access-log", "/v1/payroll/groups", "/v1/payroll/runs", "/v1/payslips", "/v1/reports", "/v1/privacy/requests",
      "/v1/integration/clients", "/v1/attendance/devices", "/v1/leave/files/" + ID, "/v1/leave/conversion-elections", "/v1/leave/min-use", "/v1/rules/sources", `/v1/rules/sources/${ID}/file`,
      "/v1/rules/signoff", "/v1/support/requests", "/v1/platform/companies", "/v1/mail-settings", "/v1/auth/login",
    ];
    for (const level of SUPPORT_LEVELS) for (const p of never) expect(supportMayRead(p, level), `${level} ${p}`).toBe(false);
  });

  it("does not match by accident: a longer path, another case, a traversal, a query-like tail or an id that is not one", () => {
    for (const p of ["/v1/users/anything", "/v1/users/../audit-log", "/V1/users", "/v1/usersx", "/v1/users?x=1", "/v1/users%2f..%2faudit-log", "//v1/users", "/v1/employees/not-an-id", ""]) {
      expect(supportMayRead(p, "records"), p).toBe(false);
    }
  });

  it("the permissions a session holds carry no write, no pay and no manage right at either level", () => {
    for (const level of SUPPORT_LEVELS) {
      for (const g of supportGrants(level)) {
        expect(g.permission, `${level} ${g.permission}`).toMatch(/\.read$/);
        expect(g.permission).not.toMatch(/^(payroll|payslip|compensation|privacy|integration|report|document|support|platform)\./);
      }
    }
    expect(supportGrants("config").some((g) => g.permission === "employee.read")).toBe(false);
    expect(supportGrants("records").some((g) => g.permission === "employee.read")).toBe(true);
  });
});
