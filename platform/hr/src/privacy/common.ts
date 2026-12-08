import { isUuid, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { businessDate } from "../access.js";
import { queueFileRemovals } from "./files.js";
import { CLASS_INFO, DATA_CLASSES, type DataClass, type HoldPeriods, type Period, type PeriodUnit } from "./holds.js";

export type Row = Record<string, any>;
export const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);

export type PrivacyRight = "privacy.read" | "privacy.manage" | "privacy.purge";
/** Refuses before anything else is looked at: the screens hide what a role cannot do, the service refuses it. */
export function need(p: Principal, right: PrivacyRight, tenantId: string): void {
  if (!authorize(p, right, { tenantId }).allowed) throw forbidden();
}

export interface PrivacyDeps {
  db: Db;
  clock: Clock;
}

export const todayOf = (clock: Clock): string => businessDate(clock.now());
export const iso = (d: unknown): string | null => (d ? (d instanceof Date ? d : new Date(d as string)).toISOString() : null);
export const day = (d: unknown): string | null => (d ? (typeof d === "string" ? d : (d as Date).toISOString().slice(0, 10)) : null);

export const uuidOr404 = (id: string, what: string): string => {
  if (!isUuid(id)) throw notFound(what);
  return id;
};

// ---------------------------------------------------------------------------------------------------------------------
// Retention policy: the company's rows over the BRS defaults
// ---------------------------------------------------------------------------------------------------------------------

export interface PolicyView {
  dataClass: DataClass;
  label: string;
  describes: string;
  periodValue: number | null;
  periodUnit: PeriodUnit | null;
  isDefault: boolean;
  protected: boolean;
  protectedWhy: string | null;
  note: string | null;
  counselConfirmed: { by: string; at: string; ref: string } | null;
}

export async function loadPolicies(tx: Tx): Promise<Record<DataClass, PolicyView>> {
  const rows = await tx.query(`SELECT * FROM retention_policy`);
  const out = {} as Record<DataClass, PolicyView>;
  for (const c of DATA_CLASSES) {
    const info = CLASS_INFO[c];
    const r = rows.find((x) => x["data_class"] === c);
    out[c] = {
      dataClass: c,
      label: info.label,
      describes: info.describes,
      periodValue: r ? r["period_value"] : info.defaultPeriod?.value ?? null,
      periodUnit: r ? r["period_unit"] : info.defaultPeriod?.unit ?? null,
      isDefault: !r,
      protected: info.protectedWhy !== null,
      protectedWhy: info.protectedWhy,
      note: r?.["note"] ?? null,
      counselConfirmed: r?.["counsel_confirmed_at"] ? { by: r["counsel_confirmed_by"], at: iso(r["counsel_confirmed_at"])!, ref: r["counsel_ref"] } : null,
    };
  }
  return out;
}

export const periodOf = (p: PolicyView): Period | null => (p.periodValue && p.periodUnit ? { value: p.periodValue, unit: p.periodUnit } : null);

export async function holdPeriods(tx: Tx): Promise<HoldPeriods> {
  const p = await loadPolicies(tx);
  return { employee: periodOf(p.employee_anonymisation), payroll: periodOf(p.payroll), attendance: periodOf(p.time_attendance), audit: periodOf(p.audit_log) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Anonymising a person: used by an erasure request and by the retention class for people separated beyond their period.
// Must run in a transaction that has named an execute-mode purge run (app.purge_run_id): the database refuses it otherwise.
// ---------------------------------------------------------------------------------------------------------------------

export async function nameRun(tx: Tx, runId: string): Promise<void> {
  await tx.query(`SELECT set_config('app.purge_run_id', $1, true)`, [runId]);
}

export async function anonymiseEmployee(tx: Tx, employeeId: string, now: Date, runId: string): Promise<{ documents: number; files: number }> {
  const [e] = await tx.query(`SELECT id, user_id FROM employee WHERE id = $1 AND erased_at IS NULL FOR UPDATE`, [employeeId]);
  if (!e) throw notFound("Employee");
  const short = String(employeeId).replace(/-/g, "").slice(0, 12);
  await tx.query(
    `UPDATE employee SET first_name = '[erased]', middle_name = NULL, last_name = '[erased]', birth_date = DATE '1900-01-01', civil_status = NULL,
            email_work = $2, mobile = NULL, employee_no = $3,
            sss_no_enc = NULL, philhealth_no_enc = NULL, pagibig_no_enc = NULL, tin_enc = NULL, sss_fp = NULL, philhealth_fp = NULL, pagibig_fp = NULL, tin_fp = NULL,
            erased_at = $4
      WHERE id = $1`,
    [employeeId, `erased-${short}@erased.invalid`, `ERASED-${short}`.toUpperCase(), now],
  );
  await tx.query(`UPDATE employee_compensation SET basic_rate_enc = NULL, bank_account_enc = NULL, allowances = NULL, tax_status_flags = NULL WHERE employee_id = $1`, [employeeId]);
  // certificates keep only that one existed; recurring pay items lose their free-text note (amounts are payroll records, kept like payroll lines)
  await tx.query(`UPDATE coe_request SET purpose = '[erased]', snapshot = NULL, salary_enc = NULL, decision_note = NULL, status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END WHERE employee_id = $1`, [employeeId]);
  // documents attached to certificate requests (D284): their names go now, the files are queued for removal with the rest below
  await tx.query(
    `UPDATE certificate_attachment SET original_name = '[erased]', deleted_at = COALESCE(deleted_at, $2) WHERE request_id IN (SELECT id FROM coe_request WHERE employee_id = $1)`,
    [employeeId, now],
  );
  // files attached to leave requests (D322): the names go now, the files are queued for removal with the rest below
  await tx.query(
    `UPDATE leave_request_file SET original_name = '[erased]', deleted_at = COALESCE(deleted_at, $2) WHERE request_id IN (SELECT id FROM leave_request WHERE employee_id = $1) AND deleted_at IS NULL`,
    [employeeId, now],
  );
  // KPI scorecards (D304-D312): what the person, their manager or HR wrote goes; the weights and scores stay, anonymous, for the company's
  // totals (addendum A1 5.5). Finalized scorecards are locked (D308): erasure lifts the lock for this transaction only (migration 0033).
  await tx.query(`SELECT set_config('app.perf_erasure', 'on', true)`);
  await tx.query(
    `UPDATE perf_item SET title = CASE WHEN created_by_role = 'template' THEN title ELSE '[erased]' END, description = NULL, how_measured = NULL,
            self_comment = NULL, manager_comment = NULL, override_reason = CASE WHEN override_reason IS NULL THEN NULL ELSE '[erased]' END
      WHERE scorecard_id IN (SELECT id FROM perf_scorecard WHERE employee_id = $1)`,
    [employeeId],
  );
  await tx.query(
    `UPDATE perf_item_file SET original_name = '[erased]', deleted_at = COALESCE(deleted_at, $2)
      WHERE item_id IN (SELECT i.id FROM perf_item i JOIN perf_scorecard s ON s.id = i.scorecard_id WHERE s.employee_id = $1)`,
    [employeeId, now],
  );
  await tx.query(
    `UPDATE perf_scorecard SET manager_comment = NULL, employee_comment = NULL, returned_reason = NULL, self_eval_waive_reason = CASE WHEN self_eval_waive_reason IS NULL THEN NULL ELSE '[erased]' END,
            withdrawn_reason = CASE WHEN withdrawn_reason IS NULL THEN NULL ELSE '[erased]' END,
            status = CASE WHEN status IN ('finalized', 'withdrawn') THEN status ELSE 'withdrawn' END
      WHERE employee_id = $1`,
    [employeeId],
  );
  await tx.query(`UPDATE perf_check_in SET note = '[erased]' WHERE scorecard_id IN (SELECT id FROM perf_scorecard WHERE employee_id = $1)`, [employeeId]);
  await tx.query(`UPDATE perf_reopen SET reason = '[erased]' WHERE scorecard_id IN (SELECT id FROM perf_scorecard WHERE employee_id = $1)`, [employeeId]);
  await tx.query(`SELECT set_config('app.perf_erasure', '', true)`);
  await tx.query(`UPDATE employee_pay_item SET note = NULL WHERE employee_id = $1 AND note IS NOT NULL`, [employeeId]);
  // birthday greetings name the person (D209): the announcements are blanked and removed, and so are the notices about them
  const greetings = await tx.query(
    `UPDATE announcement SET title = '[erased]', body = '[erased]', deleted_at = COALESCE(deleted_at, $2) WHERE subject_employee_id = $1 RETURNING id`,
    [employeeId, now],
  );
  if (greetings.length > 0) {
    const ids = greetings.map((g) => String(g["id"]));
    await tx.query(`DELETE FROM notification_delivery WHERE notification_id IN (SELECT id FROM notification WHERE template_key = 'announcement.published' AND data->>'announcementId' = ANY($1::text[]))`, [ids]);
    await tx.query(`DELETE FROM notification WHERE template_key = 'announcement.published' AND data->>'announcementId' = ANY($1::text[])`, [ids]);
  }
  await tx.query(`UPDATE employee SET celebrate_birthday = false, celebrate_birthday_at = NULL WHERE id = $1`, [employeeId]);
  const docs = await tx.query(`UPDATE document SET deleted_at = COALESCE(deleted_at, $2), status = 'archived' WHERE employee_id = $1 RETURNING id`, [employeeId, now]);
  // the encrypted files follow: queued here with the erasure, removed from storage once it has committed (files.ts)
  const files = await queueFileRemovals(tx, runId, employeeId, (e["user_id"] as string | null) ?? null, now);
  if (e["user_id"]) {
    const uid = e["user_id"] as string;
    await tx.query(
      `UPDATE app_user SET email = $2, display_name = '[erased]', status = 'disabled', password_hash = NULL, totp_secret_enc = NULL, totp_pending_secret_enc = NULL,
              invite_token_hash = NULL, invite_expires_at = NULL, locked_until = NULL
        WHERE id = $1`,
      [uid, `erased-${short}@erased.invalid`],
    );
    await tx.query(`UPDATE auth_session SET revoked_at = $2, revoked_reason = 'erasure' WHERE user_id = $1 AND revoked_at IS NULL`, [uid, now]);
    await tx.query(`UPDATE refresh_token SET revoked_at = $2 WHERE revoked_at IS NULL AND session_id IN (SELECT id FROM auth_session WHERE user_id = $1)`, [uid, now]);
    await tx.query(`DELETE FROM notification_delivery WHERE user_id = $1`, [uid]);
    await tx.query(`DELETE FROM notification WHERE user_id = $1`, [uid]);
  }
  return { documents: docs.length, files };
}
