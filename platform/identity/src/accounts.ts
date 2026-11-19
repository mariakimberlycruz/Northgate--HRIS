import { DomainError } from "@northgate/validation";
import { newId, recordSecurityEvent, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { hashPassword } from "./password.js";
import { MFA_REQUIRED_ROLES } from "./rbac.js";
import { roleKeysForUsers } from "./users.js";

// Sign-in accounts for employees, without e-mail (D239). HR sets a starting password and turns automatic accounts on. Then every new
// employee with a work e-mail gets an account in the same transaction as their hire: the work e-mail is the sign-in name, the role is
// Employee, the password is the starting password (copied as its one-way hash), and the person must choose their own at the first sign-in.
// A starting password that is never used stops working after STARTING_PASSWORD_DAYS. People already on file get theirs with createMissing.
// An account that already exists with the same work e-mail and belongs to no employee is linked instead of duplicated.

export const STARTING_PASSWORD_DAYS = 14;
/** The business date (Asia/Manila), as HR uses it, for "who reports to whom today". */
export const manilaDate = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const STARTING_MS = STARTING_PASSWORD_DAYS * 24 * 3600_000;

export interface AccountSettingsView {
  autoCreate: boolean;
  startingPasswordSet: boolean;
  startingPasswordSetAt: string | null;
  /** How many days a starting password works before it must have been used. */
  validDays: number;
  /** Active employees with a work e-mail and no account yet. */
  withoutAccount: number;
}

export type ProvisionReason = "off" | "no_email" | "has_account" | "email_in_use" | "no_employee_role";
export interface ProvisionResult {
  outcome: "created" | "linked" | "skipped";
  userId?: string;
  reason?: ProvisionReason;
}

export interface CreateMissingReport {
  dryRun: boolean;
  total: number;
  created: number;
  linked: number;
  skipped: Array<{ employeeNo: string; name: string; reason: ProvisionReason }>;
}

class DryRun extends Error {}

export class EmployeeAccountService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async settings(tenantId: string): Promise<AccountSettingsView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx.query(`SELECT auto_create, starting_password_hash IS NOT NULL AS has_pw, starting_password_set_at FROM account_setting WHERE deleted_at IS NULL`);
      const [n] = await tx.query(
        `SELECT count(*)::int AS n FROM employee WHERE deleted_at IS NULL AND user_id IS NULL AND status IN ('active', 'on_leave', 'pre_hire') AND coalesce(btrim(email_work), '') <> ''`,
      );
      return {
        autoCreate: Boolean(s?.["auto_create"]),
        startingPasswordSet: Boolean(s?.["has_pw"]),
        startingPasswordSetAt: s?.["starting_password_set_at"] ? (s["starting_password_set_at"] as Date).toISOString() : null,
        validDays: STARTING_PASSWORD_DAYS,
        withoutAccount: n!["n"] as number,
      };
    });
  }

  /** Sets the starting password and/or turns automatic accounts on or off. The caller has checked who may (user.manage). */
  async setSettings(tenantId: string, actorUserId: string, input: unknown): Promise<AccountSettingsView> {
    const b = (input ?? {}) as { autoCreate?: unknown; startingPassword?: unknown };
    if (b.autoCreate !== undefined && typeof b.autoCreate !== "boolean") throw new DomainError(400, "validation_error", "Invalid request: autoCreate is true or false.");
    if (b.startingPassword !== undefined && typeof b.startingPassword !== "string") throw new DomainError(400, "validation_error", "Invalid request: startingPassword is text.");
    const pw = b.startingPassword as string | undefined;
    await this.db.withTenant(tenantId, async (tx) => {
      const now = this.clock.now();
      if (pw !== undefined) {
        const min = (await tx.query(`SELECT password_min_length FROM tenant WHERE id = $1`, [tenantId]))[0]!["password_min_length"] as number;
        if (pw.length < min) throw new DomainError(400, "weak_password", `The starting password must be at least ${min} characters.`);
        if (pw.length > 128) throw new DomainError(400, "weak_password", "The starting password must be at most 128 characters.");
      }
      const [cur] = await tx.query(`SELECT id, auto_create, starting_password_hash FROM account_setting WHERE deleted_at IS NULL FOR UPDATE`);
      const hash = pw !== undefined ? await hashPassword(pw) : ((cur?.["starting_password_hash"] as string | null) ?? null);
      const auto = b.autoCreate !== undefined ? (b.autoCreate as boolean) : Boolean(cur?.["auto_create"]);
      if (auto && !hash) throw new DomainError(400, "starting_password_needed", "Set a starting password first.");
      if (cur) {
        await tx.query(
          `UPDATE account_setting SET auto_create = $2, starting_password_hash = $3, starting_password_set_at = CASE WHEN $4 THEN $5 ELSE starting_password_set_at END, updated_by = $6 WHERE id = $1`,
          [cur["id"], auto, hash, pw !== undefined, now, actorUserId],
        );
      } else {
        await tx.query(
          `INSERT INTO account_setting (id, tenant_id, auto_create, starting_password_hash, starting_password_set_at, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
          [newId(), tenantId, auto, hash, pw !== undefined ? now : null, actorUserId],
        );
      }
      // never the password, only that it changed
      await recordSecurityEvent(tx, {
        tenantId, eventType: "account_setting.updated", occurredAt: now, actorUserId, entity: "account_setting", entityId: tenantId,
        details: { autoCreate: auto, startingPasswordChanged: pw !== undefined },
      });
    });
    return this.settings(tenantId);
  }

  /**
   * Gives one employee an account, inside the caller's transaction. `whenAuto`: only if automatic accounts are on (a hire); otherwise only a
   * starting password is needed (HR asked for it). Never throws for a reason it can name; it says why it skipped.
   */
  async provisionIn(tx: Tx, tenantId: string, actorUserId: string | null, emp: { employeeId: string; email: string | null; displayName: string }, whenAuto: boolean): Promise<ProvisionResult> {
    const [cfg] = await tx.query(`SELECT auto_create, starting_password_hash FROM account_setting WHERE deleted_at IS NULL`);
    if (!cfg?.["starting_password_hash"] || (whenAuto && !cfg["auto_create"])) return { outcome: "skipped", reason: "off" };
    const email = emp.email?.trim() ?? "";
    if (!email) return { outcome: "skipped", reason: "no_email" };
    const [row] = await tx.query(`SELECT user_id FROM employee WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [emp.employeeId]);
    if (!row || row["user_id"]) return { outcome: "skipped", reason: "has_account" };
    const now = this.clock.now();

    const [existing] = await tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1) AND deleted_at IS NULL`, [email]);
    if (existing) {
      if ((await tx.query(`SELECT 1 FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [existing["id"]])).length > 0) return { outcome: "skipped", reason: "email_in_use" };
      await tx.query(`UPDATE employee SET user_id = $2, updated_by = $3 WHERE id = $1`, [emp.employeeId, existing["id"], actorUserId]);
      await recordSecurityEvent(tx, { tenantId, eventType: "user.linked_to_employee", occurredAt: now, actorUserId, entity: "app_user", entityId: existing["id"], details: { employeeId: emp.employeeId } });
      await ensureManagerRoleIn(tx, tenantId, emp.employeeId, actorUserId, manilaDate(now), now);
      return { outcome: "linked", userId: existing["id"] as string };
    }
    const [role] = await tx.query(`SELECT id FROM role WHERE key = 'employee' AND deleted_at IS NULL`);
    if (!role) return { outcome: "skipped", reason: "no_employee_role" };
    const userId = newId();
    await tx.query(
      `INSERT INTO app_user (id, tenant_id, email, display_name, status, password_hash, must_change_password, starting_password_expires_at, created_by)
       VALUES ($1,$2,$3,$4,'active',$5,true,$6,$7)`,
      [userId, tenantId, email, emp.displayName, cfg["starting_password_hash"], new Date(now.getTime() + STARTING_MS), actorUserId],
    );
    await tx.query(`INSERT INTO user_role (id, tenant_id, user_id, role_id, created_by) VALUES ($1,$2,$3,$4,$5)`, [newId(), tenantId, userId, role["id"], actorUserId]);
    await tx.query(`UPDATE employee SET user_id = $2, updated_by = $3 WHERE id = $1`, [emp.employeeId, userId, actorUserId]);
    await recordSecurityEvent(tx, {
      tenantId, eventType: "user.created_with_starting_password", occurredAt: now, actorUserId, entity: "app_user", entityId: userId,
      details: { employeeId: emp.employeeId, roles: ["employee"] },
    });
    await ensureManagerRoleIn(tx, tenantId, emp.employeeId, actorUserId, manilaDate(now), now);
    return { outcome: "created", userId };
  }

  /** Accounts for everyone already on file who has a work e-mail and none yet. A dry run says what would happen and changes nothing. */
  async createMissing(tenantId: string, actorUserId: string, opts: { dryRun: boolean }): Promise<CreateMissingReport> {
    const report: CreateMissingReport = { dryRun: opts.dryRun, total: 0, created: 0, linked: 0, skipped: [] };
    try {
      await this.db.withTenant(tenantId, async (tx) => {
        const [cfg] = await tx.query(`SELECT starting_password_hash FROM account_setting WHERE deleted_at IS NULL`);
        if (!cfg?.["starting_password_hash"]) throw new DomainError(409, "starting_password_needed", "Set a starting password first.");
        const people = await tx.query(
          `SELECT id, employee_no, first_name, last_name, email_work FROM employee
            WHERE deleted_at IS NULL AND user_id IS NULL AND status IN ('active', 'on_leave', 'pre_hire') ORDER BY employee_no LIMIT 5000`,
        );
        for (const p of people) {
          report.total++;
          const name = `${p["first_name"]} ${p["last_name"]}`;
          const r = await this.provisionIn(tx, tenantId, actorUserId, { employeeId: p["id"], email: p["email_work"], displayName: name }, false);
          if (r.outcome === "created") report.created++;
          else if (r.outcome === "linked") report.linked++;
          else report.skipped.push({ employeeNo: p["employee_no"], name, reason: r.reason! });
        }
        if (opts.dryRun) throw new DryRun();
        await recordSecurityEvent(tx, {
          tenantId, eventType: "user.accounts_created_for_employees", occurredAt: this.clock.now(), actorUserId, entity: "account_setting", entityId: tenantId,
          details: { total: report.total, created: report.created, linked: report.linked, skipped: report.skipped.length },
        });
      });
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
    }
    return report;
  }
}

/**
 * Someone with people reporting to them gets the Manager role on their account (D240), so their team pages, team chart and team approvals
 * show their people. It only ever adds: a person who no longer has reports keeps the role until HR removes it. Never on a staff account
 * (a role that needs two-step verification), which already sees more. Runs in the caller's transaction; the change is audited. `today` is
 * the business date: a report counts from the date their reporting line starts.
 */
export async function ensureManagerRoleIn(tx: Tx, tenantId: string, employeeId: string, actorUserId: string | null, today: string, now: Date): Promise<boolean> {
  const [e] = await tx.query(`SELECT user_id FROM employee WHERE id = $1 AND deleted_at IS NULL AND status IN ('active', 'on_leave', 'pre_hire')`, [employeeId]);
  if (!e?.["user_id"]) return false;
  const userId = e["user_id"] as string;
  const [u] = await tx.query(`SELECT status FROM app_user WHERE id = $1 AND deleted_at IS NULL`, [userId]);
  if (!u || u["status"] === "disabled") return false;
  const roles = (await roleKeysForUsers(tx, [userId])).get(userId) ?? [];
  if (roles.includes("manager") || roles.some((r) => MFA_REQUIRED_ROLES.has(r))) return false;
  const [report] = await tx.query(
    `SELECT 1 FROM employment m JOIN employee r ON r.id = m.employee_id AND r.tenant_id = m.tenant_id
      WHERE m.manager_employee_id = $1 AND m.deleted_at IS NULL AND m.effective_from <= $2::date AND (m.effective_to IS NULL OR m.effective_to >= $2::date)
        AND r.deleted_at IS NULL AND r.status IN ('active', 'on_leave') LIMIT 1`,
    [employeeId, today],
  );
  if (!report) return false;
  const [role] = await tx.query(`SELECT id FROM role WHERE key = 'manager' AND deleted_at IS NULL`);
  if (!role) return false;
  await tx.query(`INSERT INTO user_role (id, tenant_id, user_id, role_id, created_by) VALUES ($1,$2,$3,$4,$5)`, [newId(), tenantId, userId, role["id"], actorUserId]);
  await recordSecurityEvent(tx, {
    tenantId, eventType: "user.manager_role_added", occurredAt: now, actorUserId, entity: "app_user", entityId: userId,
    details: { employeeId, reason: "has_reports" },
  });
  return true;
}

/** Every person in the tenant who has reports today and an account without the Manager role (the daily job, and after bulk changes). */
export async function syncManagerRolesIn(tx: Tx, tenantId: string, actorUserId: string | null, today: string, now: Date): Promise<number> {
  const managers = await tx.query(
    `SELECT DISTINCT m.manager_employee_id AS id FROM employment m JOIN employee r ON r.id = m.employee_id AND r.tenant_id = m.tenant_id
      WHERE m.manager_employee_id IS NOT NULL AND m.deleted_at IS NULL AND m.effective_from <= $1::date AND (m.effective_to IS NULL OR m.effective_to >= $1::date)
        AND r.deleted_at IS NULL AND r.status IN ('active', 'on_leave')`,
    [today],
  );
  let added = 0;
  for (const m of managers) if (await ensureManagerRoleIn(tx, tenantId, m["id"], actorUserId, today, now)) added++;
  return added;
}
