import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { admsHandshake, DEVICE_PIN, DEVICE_SERIAL, deviceLocalToInstant, directionFromStatus, parseAttlog } from "./adms.js";
import { addDaysTo, localDate, toAbs } from "./compute.js";
import { MAX_FILE_BYTES, parsePunchFile, type PunchFileResult } from "./punchfile.js";
import { allowedIpProblem, ipOnList, pullHostProblem, type PullConfig } from "./pull-config.js";
import { CsvError, parseCsv } from "@northgate/platform-hr";
import { probeZk, readZkAttendance, type ZkOptions, type ZkProbe, type ZkScan } from "./zk.js";
import type { AttendanceService } from "./service.js";

// Biometric devices that push punches over the ZKTeco ADMS protocol (D317). HR registers each device by serial number and gives each person
// their ID on the devices (biometric ID). A device's scans become ordinary punches (time_log, source 'device'), append-only and never doubled;
// scans from an ID no one has yet are held until HR gives that ID to a person. People set to not clock in and out (D194) are skipped.

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const MAX_UNMATCHED_SHOWN = 50;
const MAX_INGEST = 5000;
const ALTERNATE_WINDOW_MIN = 12 * 60;
const TOKEN_PREFIX = "ngd_";
const newToken = (): string => TOKEN_PREFIX + randomBytes(32).toString("base64url");

/** One scan from any source, after its protocol was read: who (the ID on the device), when, and in or out if the device said. */
interface Scan {
  line: number;
  pin: string;
  at: Date;
  status: number | null;
  direction: "in" | "out" | null;
}
export interface IngestCounts {
  received: number;
  stored: number;
  duplicates: number;
  held: number;
  skipped: number;
  bad: number;
}

/** What a USB file import (or its dry run) found and did. `needs` lists what HR must still choose; while it is not empty nothing was stored. */
export interface FileImportResult extends Omit<PunchFileResult, "scans"> {
  ready: boolean;
  dryRun: boolean;
  counts: IngestCounts | null;
  first: string | null;
  last: string | null;
  tooMany: boolean;
}
class DryRunDone extends Error {
  constructor(readonly result: FileImportResult) {
    super("dry run");
  }
}

export interface DeviceView {
  id: string;
  serialNo: string;
  name: string;
  location: string | null;
  utcOffsetMinutes: number;
  directionMode: "status" | "alternate";
  /** adms: the device pushes by the ZKTeco protocol and names itself by serial. generic: anything posts normalized punches with the device token. file: no connection at all; HR uploads the file exported to a USB stick. */
  protocol: "adms" | "generic" | "file" | "pull";
  /** pull: where the server reaches the device, and how often it reads it */
  host: string | null;
  port: number;
  pullEnabled: boolean;
  pullIntervalMinutes: number;
  lastPullAt: string | null;
  lastPullOkAt: string | null;
  lastPullStatus: "ok" | "error" | null;
  lastPullError: string | null;
  /** Only these IPv4 addresses or ranges are answered. Empty: any address. */
  allowedIps: string[];
  active: boolean;
  lastSeenAt: string | null;
  lastIp: string | null;
  lastPunchAt: string | null;
  punchesReceived: number;
  /** Device IDs that sent scans but are no one's biometric ID yet. */
  unmatched: Array<{ pin: string; count: number; first: string; last: string }>;
}

const allowedIps = z.array(z.string().trim().max(18).superRefine((e, ctx) => { const m = allowedIpProblem(e); if (m) ctx.addIssue({ code: "custom", message: m }); })).max(20).optional();
const pullFields = {
  allowedIps,
  host: z.string().trim().max(64).nullable().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  pullEnabled: z.boolean().optional(),
  pullIntervalMinutes: z.number().int().min(1).max(1440).optional(),
};
const createInput = z
  .object({
    serialNo: z.string().trim().regex(DEVICE_SERIAL, "letters, digits, - and _, 4 to 40 characters"),
    name: z.string().trim().min(1).max(80),
    location: z.string().trim().max(120).nullable().optional(),
    utcOffsetMinutes: z.number().int().min(-720).max(840).optional(),
    directionMode: z.enum(["status", "alternate"]).optional(),
    protocol: z.enum(["adms", "generic", "file", "pull"]).optional(),
    ...pullFields,
  })
  .strict();
const MAX_FILE_SCANS = 60_000;
const importInput = z
  .object({
    text: z.string().max(MAX_FILE_BYTES),
    dryRun: z.boolean().optional(),
    options: z
      .object({
        delimiter: z.enum(["\t", ",", ";", "|", " "]).optional(),
        hasHeader: z.boolean().optional(),
        dateOrder: z.enum(["ymd", "dmy", "mdy"]).optional(),
        columns: z
          .object({
            pin: z.number().int().min(0).max(60).optional(),
            datetime: z.number().int().min(0).max(60).optional(),
            date: z.number().int().min(0).max(60).optional(),
            time: z.number().int().min(0).max(60).optional(),
            direction: z.number().int().min(0).max(60).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const SCAN_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})?$/;
const ingestInput = z
  .object({
    punches: z
      .array(
        z
          .object({
            pin: z.string().trim().regex(DEVICE_PIN),
            // an ISO 8601 time with its offset (2026-11-27T08:01:12+08:00), or the device's own local time (2026-11-27 08:01:12)
            time: z.string().trim().regex(SCAN_TIME),
            direction: z.enum(["in", "out"]).nullable().optional(),
          })
          .strict(),
      )
      .max(MAX_INGEST),
  })
  .strict();
const updateInput = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    location: z.string().trim().max(120).nullable().optional(),
    utcOffsetMinutes: z.number().int().min(-720).max(840).optional(),
    directionMode: z.enum(["status", "alternate"]).optional(),
    active: z.boolean().optional(),
    ...pullFields,
  })
  .strict();
const pinInput = z.object({ pin: z.string().trim().regex(DEVICE_PIN, "letters and digits, 1 to 24 characters"), employeeId: z.string() }).strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
  return r.data;
}

/** A scan time as an instant: ISO 8601 with its own offset or Z, or the device's local time (then the device's offset applies). Null if not a real time. */
export function scanInstant(time: string, deviceOffsetMinutes: number): Date | null {
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(time)) {
    const d = new Date(time.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return deviceLocalToInstant(time.replace("T", " ").slice(0, 19), deviceOffsetMinutes);
}

export interface BiometricDeps {
  db: Db;
  clock: Clock;
  attendance: AttendanceService;
  /** Pulling from devices by IP (D326). Absent or disabled: devices can be set up, but nothing connects out. `read` is replaceable for tests. */
  pull?: { config: PullConfig; read?: (o: ZkOptions) => Promise<ZkScan[]>; probe?: (o: ZkOptions) => Promise<ZkProbe> };
}

/** The answer to "Test connection": whether the device answered, in words, and how many records it says it holds. */
export interface ConnectionTest {
  ok: boolean;
  message: string;
  records: number | null;
  ms: number;
}

/** What a pull (or its dry run) read and did. */
export interface ClockStatus {
  pullEnabled: boolean;
  waitingForAPerson: number;
  devices: Array<{ id: string; name: string; location: string | null; protocol: string; lastReadAt: string | null; lastStatus: string | null; lastError: string | null; lastPunchAt: string | null }>;
}
export interface CollectResult {
  id: string;
  name: string;
  protocol: string;
  outcome: "read" | "error" | "needs_file" | "not_read";
  read: number;
  added: number;
  message: string | null;
}
export interface PinImportReport {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  rows: Array<{ line: number; employeeNo?: string; errors: string[] }>;
  /** waiting scans that became punches because their ID now has a person */
  released: number;
}
export interface PullResult {
  dryRun: boolean;
  /** scans the device held */
  read: number;
  counts: IngestCounts | null;
  first: string | null;
  last: string | null;
  /** scans left out because they fall outside the chosen dates or people (only when a range or people were chosen) */
  leftOut?: number;
}
/** A narrower read (D331): only these dates (the device's own calendar days, both ends included) and/or only these biometric IDs. */
export interface PullFilter {
  from?: string;
  to?: string;
  pins?: string[];
}
class PullDryRunDone extends Error {
  constructor(readonly result: PullResult) {
    super("dry run");
  }
}

export class BiometricDeviceService {
  constructor(private readonly d: BiometricDeps) {}

  private manager(p: Principal, tenantId: string): void {
    if (!authorize(p, "device.manage", { tenantId }).allowed) throw forbidden();
  }

  /** Reading and importing before payroll: the device managers, and payroll officers who hold timeclock.collect (D329). Setting devices up stays with manager(). */
  private collector(p: Principal, tenantId: string): void {
    if (authorize(p, "device.manage", { tenantId }).allowed || authorize(p, "timeclock.collect", { tenantId }).allowed) return;
    throw forbidden();
  }

  private async view(tx: Tx, r: Row): Promise<DeviceView> {
    const un = await tx.query(
      `SELECT pin, count(*)::int AS n, min(punched_at) AS first, max(punched_at) AS last FROM biometric_held_punch
        WHERE device_id = $1 AND resolved_at IS NULL GROUP BY pin ORDER BY max(punched_at) DESC LIMIT ${MAX_UNMATCHED_SHOWN}`,
      [r["id"]],
    );
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null);
    return {
      id: r["id"], serialNo: r["serial_no"], name: r["name"], location: r["location"] ?? null, utcOffsetMinutes: r["utc_offset_minutes"],
      directionMode: r["direction_mode"], protocol: r["protocol"], host: r["host"] ?? null, port: r["port"], pullEnabled: r["pull_enabled"],
      pullIntervalMinutes: r["pull_interval_minutes"], lastPullAt: iso(r["last_pull_at"]), lastPullOkAt: iso(r["last_pull_ok_at"]), lastPullStatus: r["last_pull_status"] ?? null, lastPullError: r["last_pull_error"] ?? null,
      active: r["active"], allowedIps: r["allowed_ips"] ?? [], lastSeenAt: iso(r["last_seen_at"]), lastIp: r["last_ip"] ?? null,
      lastPunchAt: iso(r["last_punch_at"]), punchesReceived: r["punches_received"],
      unmatched: un.map((u) => ({ pin: u["pin"], count: u["n"], first: iso(u["first"])!, last: iso(u["last"])! })),
    };
  }

  // -------------------------------------------------------------------------------------------------------------------------------------
  // HR: devices and biometric IDs
  // -------------------------------------------------------------------------------------------------------------------------------------

  async list(tenantId: string, principal: Principal): Promise<{ items: DeviceView[]; pull: { enabled: boolean; allowedRanges: string[] } }> {
    this.manager(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT * FROM biometric_device WHERE deleted_at IS NULL ORDER BY name, serial_no`);
      const items: DeviceView[] = [];
      for (const r of rows) items.push(await this.view(tx, r));
      return { items, pull: { enabled: this.d.pull?.config.enabled === true, allowedRanges: this.d.pull?.config.cidrs ?? [] } };
    });
  }

  /** A pull address must be a real, allowed IPv4 address. The allowed ranges are checked only where this server is configured to pull. */
  private checkHost(host: string | null | undefined): void {
    if (!host) return;
    const cfg = this.d.pull?.config;
    const problem = pullHostProblem(host, cfg ?? { enabled: false, cidrs: ["0.0.0.0/0"] });
    if (problem) throw fail(422, "host_not_allowed", problem);
  }

  async create(tenantId: string, principal: Principal, input: unknown): Promise<DeviceView & { ingestToken?: string }> {
    this.manager(principal, tenantId);
    const v = parse(createInput, input);
    const protocol = v.protocol ?? "adms";
    const token = protocol === "generic" ? newToken() : null;
    if (protocol === "pull" && !v.host) throw fail(422, "host_required", "Enter the device's IP address.");
    if (protocol !== "pull" && (v.host || v.pullEnabled)) throw fail(422, "validation_error", "An IP address and pulling belong to a network device set to pull.");
    this.checkHost(v.host);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const id = newId();
      try {
        await tx.query("SAVEPOINT device_insert");
        await tx.query(
          `INSERT INTO biometric_device (id, tenant_id, serial_no, name, location, utc_offset_minutes, direction_mode, protocol, ingest_token_hash, ingest_token_rotated_at, host, port, pull_enabled, pull_interval_minutes, allowed_ips, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)`,
          [id, tenantId, v.serialNo.toUpperCase(), v.name, v.location || null, v.utcOffsetMinutes ?? 480, v.directionMode ?? "status", protocol, token ? sha(token) : null, token ? this.d.clock.now() : null,
            v.host || null, v.port ?? 4370, v.pullEnabled ?? false, v.pullIntervalMinutes ?? 15, v.allowedIps ?? [], principal.userId],
        );
        await tx.query("RELEASE SAVEPOINT device_insert");
      } catch (err) {
        if ((err as { code?: string }).code === "23505") throw fail(409, "serial_taken", "A device with that serial number is already registered. Check the number on the device's label or its system info screen.");
        throw err;
      }
      await recordAudit(tx, { tenantId, action: "biometric_device.create", entity: "biometric_device", entityId: id, actorUserId: principal.userId, after: { serialNo: v.serialNo.toUpperCase(), name: v.name, protocol, ...(v.host ? { host: v.host, port: v.port ?? 4370 } : {}) }, occurredAt: this.d.clock.now() });
      const [r] = await tx.query(`SELECT * FROM biometric_device WHERE id = $1`, [id]);
      // the token is shown this once; only its hash is kept
      return { ...(await this.view(tx, r!)), ...(token ? { ingestToken: token } : {}) };
    });
  }

  /** A new secret token for a generic device; the old one stops working at once. Shown once. */
  async rotateToken(tenantId: string, principal: Principal, id: string): Promise<{ id: string; ingestToken: string }> {
    this.manager(principal, tenantId);
    if (!isUuid(id)) throw notFound("Device");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx.query(`SELECT id, protocol FROM biometric_device WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!cur) throw notFound("Device");
      if (cur["protocol"] !== "generic") throw fail(409, "not_generic", "Only a device set to the generic protocol has a token. ADMS devices name themselves by serial number.");
      const token = newToken();
      await tx.query(`UPDATE biometric_device SET ingest_token_hash = $2, ingest_token_rotated_at = now(), updated_by = $3 WHERE id = $1`, [id, sha(token), principal.userId]);
      await recordAudit(tx, { tenantId, action: "biometric_device.token_rotated", entity: "biometric_device", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return { id, ingestToken: token };
    });
  }

  async update(tenantId: string, principal: Principal, id: string, input: unknown): Promise<DeviceView> {
    this.manager(principal, tenantId);
    if (!isUuid(id)) throw notFound("Device");
    return this.d.db.withTenant(tenantId, async (tx) => {
      // the device is looked up before the body is judged, so another company's id learns nothing from the answer
      const [cur] = await tx.query(`SELECT id, protocol, host FROM biometric_device WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!cur) throw notFound("Device");
      const v = parse(updateInput, input);
      if ((v.host !== undefined || v.pullEnabled !== undefined || v.port !== undefined || v.pullIntervalMinutes !== undefined) && cur["protocol"] !== "pull") throw fail(422, "validation_error", "An IP address and pulling belong to a network device set to pull.");
      this.checkHost(v.host);
      if (v.pullEnabled === true && !(v.host ?? cur["host"])) throw fail(422, "host_required", "Enter the device's IP address before switching pulling on.");
      const cols: Record<string, unknown> = {};
      if (v.name !== undefined) cols["name"] = v.name;
      if (v.location !== undefined) cols["location"] = v.location || null;
      if (v.utcOffsetMinutes !== undefined) cols["utc_offset_minutes"] = v.utcOffsetMinutes;
      if (v.directionMode !== undefined) cols["direction_mode"] = v.directionMode;
      if (v.active !== undefined) cols["active"] = v.active;
      if (v.host !== undefined) cols["host"] = v.host || null;
      if (v.port !== undefined) cols["port"] = v.port;
      if (v.pullEnabled !== undefined) cols["pull_enabled"] = v.pullEnabled;
      if (v.pullIntervalMinutes !== undefined) cols["pull_interval_minutes"] = v.pullIntervalMinutes;
      if (v.allowedIps !== undefined) cols["allowed_ips"] = v.allowedIps;
      if (v.host !== undefined) cols["pull_cursor_at"] = null;
      const keys = Object.keys(cols);
      if (keys.length > 0) {
        await tx.query(`UPDATE biometric_device SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_by = $${keys.length + 2} WHERE id = $1`, [id, ...keys.map((k) => cols[k]), principal.userId]);
        await recordAudit(tx, { tenantId, action: "biometric_device.update", entity: "biometric_device", entityId: id, actorUserId: principal.userId, after: v, occurredAt: this.d.clock.now() });
      }
      const [r] = await tx.query(`SELECT * FROM biometric_device WHERE id = $1`, [id]);
      return this.view(tx, r!);
    });
  }

  /** Who has which biometric ID. */
  async pins(tenantId: string, principal: Principal): Promise<{ items: Array<{ pin: string; employeeId: string; employeeNo: string; name: string }> }> {
    this.manager(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT id, employee_no, first_name, last_name, biometric_id FROM employee WHERE biometric_id IS NOT NULL AND deleted_at IS NULL ORDER BY biometric_id`);
      return { items: rows.map((r) => ({ pin: r["biometric_id"], employeeId: r["id"], employeeNo: r["employee_no"], name: `${r["first_name"]} ${r["last_name"]}` })) };
    });
  }

  /** Gives a person a biometric ID (replacing their old one). Scans held for that ID become the person's punches. */
  async assignPin(tenantId: string, principal: Principal, input: unknown): Promise<{ pin: string; employeeId: string; moved: number }> {
    this.manager(principal, tenantId);
    const v = parse(pinInput, input);
    if (!isUuid(v.employeeId)) throw notFound("Employee");
    return this.d.db.withTenant(tenantId, (tx) => this.assignPinIn(tx, tenantId, principal, v.employeeId, v.pin));
  }

  /** The work of assignPin inside the caller's transaction (also used by the bulk import). Throws pin_taken / not found. */
  private async assignPinIn(tx: Tx, tenantId: string, principal: Principal, employeeId: string, pin: string): Promise<{ pin: string; employeeId: string; moved: number }> {
    const v = { pin, employeeId };
    {
      const [emp] = await tx.query(`SELECT id, biometric_id, clocks_in_out, status FROM employee WHERE id = $1 AND deleted_at IS NULL`, [v.employeeId]);
      if (!emp) throw notFound("Employee");
      const [taken] = await tx.query(`SELECT id FROM employee WHERE biometric_id = $1 AND id <> $2 AND deleted_at IS NULL`, [v.pin, emp["id"]]);
      if (taken) throw fail(409, "pin_taken", `Biometric ID ${v.pin} already belongs to someone else. Remove it from them first, or check the ID on the device.`);
      if (emp["biometric_id"] !== v.pin) {
        await tx.query(`UPDATE employee SET biometric_id = $2, updated_by = $3 WHERE id = $1`, [emp["id"], v.pin, principal.userId]);
        await recordAudit(tx, { tenantId, action: "employee.update", entity: "employee", entityId: emp["id"], actorUserId: principal.userId, after: { changed: ["biometricId"], biometricId: v.pin }, occurredAt: this.d.clock.now() });
      }
      let moved = 0;
      const heldRows = await tx.query(
        `SELECT h.id, h.punched_at, h.status, d.serial_no, d.direction_mode, d.utc_offset_minutes FROM biometric_held_punch h JOIN biometric_device d ON d.id = h.device_id
          WHERE h.pin = $1 AND h.resolved_at IS NULL ORDER BY h.punched_at`,
        [v.pin],
      );
      if (heldRows.length > 0 && emp["clocks_in_out"] !== false && emp["status"] !== "pre_hire") {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 41))`, [`punch:${emp["id"]}`]);
        let earliest: string | null = null;
        for (const h of heldRows) {
          const dev = { serial: h["serial_no"] as string, mode: h["direction_mode"] as string, offset: h["utc_offset_minutes"] as number };
          if (await this.store(tx, tenantId, emp["id"], h["punched_at"] as Date, h["status"] as number | null, dev)) {
            moved++;
            const day = addDaysTo(localDate(toAbs(h["punched_at"] as Date)), -1);
            if (!earliest || day < earliest) earliest = day;
          }
        }
        if (earliest) await this.d.attendance.queueRecompute(tx, tenantId, emp["id"], earliest, "device punches matched", principal.userId);
      }
      if (heldRows.length > 0) {
        await tx.query(`UPDATE biometric_held_punch SET resolved_at = now(), resolved_employee_id = $2 WHERE pin = $1 AND resolved_at IS NULL`, [v.pin, emp["id"]]);
      }
      return { pin: v.pin, employeeId: emp["id"], moved };
    }
  }

  /**
   * Gives every waiting scan to its person once the ID belongs to someone (D332). Run after IDs arrive in bulk (the employee import, the
   * biometric ID import), so scans the clock already holds for them become punches without HR opening each person.
   */
  async releaseHeld(tenantId: string, principal: Principal): Promise<{ moved: number }> {
    this.manager(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `SELECT DISTINCT e.id AS employee_id, e.biometric_id AS pin FROM biometric_held_punch h JOIN employee e ON e.biometric_id = h.pin AND e.deleted_at IS NULL WHERE h.resolved_at IS NULL`,
      );
      let moved = 0;
      for (const r of rows) moved += (await this.assignPinIn(tx, tenantId, principal, r["employee_id"] as string, r["pin"] as string)).moved;
      return { moved };
    });
  }

  /**
   * Biometric IDs for people already on file, in bulk (D332). Columns: employee_no, biometric_id. Same rules as the other imports: a bad
   * row never stops the file, a dry run changes nothing. Waiting scans for the IDs given become punches when applied.
   */
  async importPins(tenantId: string, principal: Principal, body: { csv?: unknown; dryRun?: unknown } | undefined): Promise<PinImportReport> {
    this.manager(principal, tenantId);
    const bad = (m: string) => fail(400, "bad_file", m);
    const csv = body?.csv;
    if (typeof csv !== "string") throw bad("The file content must be text.");
    if (Buffer.byteLength(csv) > 5 * 1024 * 1024) throw bad("The file is larger than 5 MB.");
    let parsed;
    try {
      parsed = parseCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw bad(e.message);
      throw e;
    }
    const cols = ["employee_no", "biometric_id"];
    const unknown = parsed.header.filter((h) => !cols.includes(h) && h !== "name");
    if (unknown.length > 0) throw bad(`Unknown column(s): ${unknown.join(", ")}. Allowed: employee_no, biometric_id, name (for the reader).`);
    const missing = cols.filter((c) => !parsed.header.includes(c));
    if (missing.length > 0) throw bad(`Missing required column(s): ${missing.join(", ")}.`);
    const dryRun = body?.dryRun === true;
    const report: PinImportReport = { dryRun, total: parsed.rows.length, imported: 0, rejected: 0, rows: [], released: 0 };
    await this.d.db.withTenant(tenantId, async (tx) => {
      const seenNo = new Set<string>();
      const seenPin = new Map<string, string>();
      for (const [i, cells] of parsed.rows.entries()) {
        const line = parsed.lines[i]!;
        const at = (c: string) => (cells[parsed.header.indexOf(c)] ?? "").trim();
        const no = at("employee_no");
        const pin = at("biometric_id");
        const errors: string[] = [];
        if (cells.length !== parsed.header.length) errors.push(`the row has ${cells.length} columns, the header has ${parsed.header.length}`);
        if (!DEVICE_PIN.test(pin)) errors.push("biometric_id: letters and digits, 1 to 24 characters");
        else if (seenPin.has(pin)) errors.push(`biometric_id: ${pin} is also on the line for ${seenPin.get(pin)}`);
        let emp: Record<string, any> | undefined;
        if (!no) errors.push("employee_no: missing");
        else if (seenNo.has(no)) errors.push("employee_no: appears more than once in the file");
        else {
          [emp] = await tx.query(`SELECT id, biometric_id FROM employee WHERE employee_no = $1 AND deleted_at IS NULL`, [no]);
          if (!emp) errors.push(`employee_no: no employee has the number "${no}"`);
        }
        if (emp && DEVICE_PIN.test(pin)) {
          const [taken] = await tx.query(`SELECT employee_no FROM employee WHERE biometric_id = $1 AND id <> $2 AND deleted_at IS NULL`, [pin, emp["id"]]);
          if (taken) errors.push(`biometric_id: ${pin} already belongs to ${taken["employee_no"]}. Remove it from them first, or check the ID on the device.`);
        }
        if (no) seenNo.add(no);
        if (DEVICE_PIN.test(pin) && no) seenPin.set(pin, no);
        if (errors.length > 0 || !emp) {
          report.rejected++;
          report.rows.push({ line, ...(no ? { employeeNo: no } : {}), errors });
          continue;
        }
        report.imported++;
        if (!dryRun) report.released += (await this.assignPinIn(tx, tenantId, principal, emp["id"] as string, pin)).moved;
      }
      await recordAudit(tx, {
        tenantId, action: "biometric_device.pin_import", entity: "employee_import", actorUserId: principal.userId,
        after: { total: report.total, mapped: report.imported, rejected: report.rejected, dryRun }, occurredAt: this.d.clock.now(),
      });
    });
    return report;
  }

  // -------------------------------------------------------------------------------------------------------------------------------------
  // The device (no sign-in: a device names itself by serial only)
  // -------------------------------------------------------------------------------------------------------------------------------------

  /** Which company and device a serial belongs to, if it is registered and switched on. */
  private async resolve(serial: string): Promise<{ tenantId: string; deviceId: string } | null> {
    if (!DEVICE_SERIAL.test(serial)) return null;
    const [r] = await this.d.db.anonymous((tx) => tx.query(`SELECT tenant_id, device_id, active FROM resolve_biometric_device($1)`, [serial]));
    return r && r["active"] ? { tenantId: r["tenant_id"], deviceId: r["device_id"] } : null;
  }

  /** Marks the device as seen. Null (and nothing is recorded) when the device has an allow-list and the caller's address is not on it. */
  private async seen(tx: Tx, deviceId: string, ip: string): Promise<Row | null> {
    const [lim] = await tx.query(`SELECT allowed_ips FROM biometric_device WHERE id = $1`, [deviceId]);
    if (!lim || !ipOnList((lim["allowed_ips"] as string[] | null) ?? [], ip)) return null;
    const [r] = await tx.query(`UPDATE biometric_device SET last_seen_at = now(), last_ip = $2 WHERE id = $1 RETURNING *`, [deviceId, ip.slice(0, 64) || null]);
    return r!;
  }

  /** The device says hello. Null when the serial is unknown or switched off. */
  async handshake(serial: string, ip: string): Promise<string | null> {
    const dev = await this.resolve(serial);
    if (!dev) return null;
    return this.d.db.withTenant(dev.tenantId, async (tx) => {
      const r = await this.seen(tx, dev.deviceId, ip);
      if (!r) return null;
      return admsHandshake(r["serial_no"], { utcOffsetMinutes: r["utc_offset_minutes"], attlogStamp: r["attlog_stamp"] ?? null });
    });
  }

  /** The device polls for commands. It is never sent any. */
  async poll(serial: string, ip: string): Promise<string | null> {
    const dev = await this.resolve(serial);
    if (!dev) return null;
    const r = await this.d.db.withTenant(dev.tenantId, (tx) => this.seen(tx, dev.deviceId, ip));
    return r ? "OK" : null;
  }

  /**
   * The device uploads a table. Attendance logs become punches; any other table (operation log, users, fingerprints, photos) is thrown away
   * unread. The reply counts every line so the device does not send them again; problems are in the audit summary.
   */
  async upload(serial: string, ip: string, q: { table?: string | undefined; stamp?: string | undefined }, body: string): Promise<string | null> {
    const dev = await this.resolve(serial);
    if (!dev) return null;
    const table = (q.table ?? "").toUpperCase();
    return this.d.db.withTenant(dev.tenantId, async (tx) => {
      const device = await this.seen(tx, dev.deviceId, ip);
      if (!device) return null;
      if (table !== "ATTLOG") return "OK";
      const { records, bad } = parseAttlog(body);
      const scans: Scan[] = [];
      let badLines = bad.length;
      for (const r of records) {
        const at = deviceLocalToInstant(r.local, device["utc_offset_minutes"] as number);
        if (at) scans.push({ line: r.line, pin: r.pin, at, status: r.status, direction: null });
        else badLines++;
      }
      await this.ingest(tx, dev, device, scans, badLines, q.stamp);
      return `OK: ${records.length + bad.length}`;
    });
  }

  /**
   * The ONE place a scan becomes a punch, whatever protocol brought it (ADMS, the generic endpoint, a bridge). Matches the ID to a person,
   * holds scans from IDs no one has yet, skips people who do not clock, never doubles a punch, and queues the day's recompute.
   */
  private async ingest(tx: Tx, dev: { tenantId: string; deviceId: string }, device: Row, scans: Scan[], badIn: number, stampIn: string | undefined, actorUserId: string | null = null, action?: string): Promise<IngestCounts> {
    {
      const counts: IngestCounts = { received: scans.length + badIn, stored: 0, duplicates: 0, held: 0, skipped: 0, bad: badIn };
      const emps = await tx.query(`SELECT id, employee_no, biometric_id, clocks_in_out, status FROM employee WHERE deleted_at IS NULL`);
      const byPin = new Map<string, Row>();
      for (const e of emps) if (e["biometric_id"]) byPin.set(e["biometric_id"], e);
      // a person without a biometric ID is matched by employee number, for devices set up with the same numbers
      for (const e of emps) if (!e["biometric_id"] && !byPin.has(e["employee_no"])) byPin.set(e["employee_no"], e);
      const limit = this.d.clock.now().getTime() + 24 * 3600_000;
      const devInfo = { serial: device["serial_no"] as string, mode: device["direction_mode"] as string, offset: device["utc_offset_minutes"] as number };
      const earliest = new Map<string, string>();
      const locked = new Set<string>();
      let lastPunch: Date | null = null;
      // oldest first, so "alternate" devices pair each person's scans in order
      const ordered = scans.map((r) => ({ r, at: r.at })).sort((a, b) => a.at.getTime() - b.at.getTime() || a.r.line - b.r.line);
      for (const { r, at } of ordered) {
        if (at.getTime() > limit) { counts.bad++; continue; }
        const emp = byPin.get(r.pin);
        if (!emp) {
          const rows = await tx.query(
            `INSERT INTO biometric_held_punch (id, tenant_id, device_id, pin, punched_at, status, source_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (tenant_id, device_id, source_hash) DO NOTHING RETURNING id`,
            [newId(), dev.tenantId, dev.deviceId, r.pin, at, r.status, sha(`${r.pin}|${Math.floor(at.getTime() / 1000)}|${devInfo.serial}`)],
          );
          if (rows.length > 0) counts.held++; else counts.duplicates++;
          continue;
        }
        if (emp["clocks_in_out"] === false || emp["status"] === "pre_hire") { counts.skipped++; continue; }
        if (!locked.has(emp["id"])) {
          await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 41))`, [`punch:${emp["id"]}`]);
          locked.add(emp["id"]);
        }
        if (await this.store(tx, dev.tenantId, emp["id"], at, r.status, devInfo, r.direction)) {
          counts.stored++;
          if (!lastPunch || at > lastPunch) lastPunch = at;
          const day = addDaysTo(localDate(toAbs(at)), -1);
          const prev = earliest.get(emp["id"]);
          if (!prev || day < prev) earliest.set(emp["id"], day);
        } else counts.duplicates++;
      }
      for (const [empId, from] of earliest) await this.d.attendance.queueRecompute(tx, dev.tenantId, empId, from, "device punches", null);
      const stamp = stampIn && /^[0-9A-Za-z]{1,40}$/.test(stampIn) ? stampIn : null;
      await tx.query(
        `UPDATE biometric_device SET punches_received = punches_received + $2, last_punch_at = GREATEST(last_punch_at, $3), attlog_stamp = COALESCE($4, attlog_stamp) WHERE id = $1`,
        [dev.deviceId, counts.stored, lastPunch, stamp],
      );
      if (counts.stored + counts.held + counts.skipped + counts.bad > 0) {
        // counts only: no IDs, names or times in the audit log
        await recordAudit(tx, {
          tenantId: dev.tenantId, action: action ?? (actorUserId ? "time_log.device_file_import" : "time_log.device_upload"), entity: "biometric_device", entityId: dev.deviceId,
          actorUserId, ...(actorUserId ? {} : { actorRole: "device" }), after: { ...counts }, occurredAt: this.d.clock.now(),
        });
      }
      return counts;
    }
  }

  /**
   * Any device, middleware, vendor webhook or on-site bridge posts normalized punches with the device's secret token (D319). The token names
   * the company and device, like a serial does for ADMS, but cannot be guessed. Returns null when the token is unknown or the device is off.
   */
  async ingestGeneric(token: string, ip: string, input: unknown): Promise<IngestCounts | null> {
    if (!token.startsWith(TOKEN_PREFIX) || token.length > 80) return null;
    const [r] = await this.d.db.anonymous((tx) => tx.query(`SELECT tenant_id, device_id, active FROM resolve_biometric_device_by_token($1)`, [sha(token)]));
    if (!r || !r["active"]) return null;
    const dev = { tenantId: r["tenant_id"] as string, deviceId: r["device_id"] as string };
    const v = parse(ingestInput, input);
    return this.d.db.withTenant(dev.tenantId, async (tx) => {
      const device = await this.seen(tx, dev.deviceId, ip);
      if (!device) return null;
      const scans: Scan[] = [];
      let bad = 0;
      v.punches.forEach((p, i) => {
        const at = scanInstant(p.time, device["utc_offset_minutes"] as number);
        if (at) scans.push({ line: i + 1, pin: p.pin, at, status: null, direction: p.direction ?? null });
        else bad++;
      });
      return this.ingest(tx, dev, device, scans, bad, undefined);
    });
  }

  /**
   * HR uploads the attendance file a time clock exported to a USB stick (D325). The file is read by punchfile.ts (layout detected, HR can
   * correct it), and the scans go through the same ingest as every other source, so matching, held IDs, no doubling and the recompute are
   * identical. Whatever still has to be decided (which column is the ID, the date order) comes back as `needs` and nothing is stored.
   * A dry run does everything in a transaction that is rolled back, so the counts are exactly what a real import would give.
   */
  async importFile(tenantId: string, principal: Principal, id: string, input: unknown): Promise<FileImportResult> {
    this.collector(principal, tenantId);
    if (!isUuid(id)) throw notFound("Device");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [device] = await tx.query(`SELECT * FROM biometric_device WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!device) throw notFound("Device");
      const v = parse(importInput, input);
      if (!device["active"]) throw fail(409, "device_off", "This device is switched off. Switch it on to import its file.");
      const parsed = parsePunchFile(v.text, v.options ?? {});
      const { scans: parsedScans, ...layout } = parsed;
      const base: FileImportResult = { ...layout, ready: parsed.needs.length === 0, dryRun: v.dryRun === true, counts: null, first: null, last: null, tooMany: false };
      if (!base.ready) return base;
      if (parsedScans.length > MAX_FILE_SCANS) return { ...base, ready: false, tooMany: true, needs: [`The file has ${parsedScans.length} scans; at most ${MAX_FILE_SCANS} are imported at once. Export a shorter period from the device.`] };
      const offset = device["utc_offset_minutes"] as number;
      const scans: Scan[] = [];
      let bad = 0;
      for (const p of parsedScans) {
        const at = scanInstant(p.time, offset);
        if (at) scans.push({ line: p.line, pin: p.pin, at, status: null, direction: p.direction });
        else bad++;
      }
      const times = scans.map((s) => s.at.getTime());
      const first = times.length ? new Date(Math.min(...times)).toISOString() : null;
      const last = times.length ? new Date(Math.max(...times)).toISOString() : null;
      const counts = await this.ingest(tx, { tenantId, deviceId: id }, device, scans, bad, undefined, principal.userId);
      if (v.dryRun === true) throw new DryRunDone({ ...base, counts, first, last });
      return { ...base, counts, first, last };
    }).catch((err) => {
      // the dry run ends by rolling its transaction back; its answer travels in the error
      if (err instanceof DryRunDone) return err.result;
      throw err;
    });
  }

  /**
   * Reads one network device's attendance log by its IP address and stores what is new (D326). `actor` is the person who pressed Pull now, or
   * null for the scheduled job. The device is read OUTSIDE any database transaction (a slow or dead device must not hold one open); a dry run
   * stores nothing and says exactly what a real pull would do. The result of every attempt is kept on the device for HR to see.
   */
  async pullDevice(tenantId: string, id: string, actor: Principal | null, dryRun = false, filter: PullFilter | null = null): Promise<PullResult> {
    const [device] = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM biometric_device WHERE id = $1 AND deleted_at IS NULL`, [id]));
    // the device is looked up first, so another company's id is "not found" whatever this server's settings are
    if (!device) throw notFound("Device");
    const cfg = this.d.pull?.config;
    if (!cfg?.enabled) throw fail(409, "pull_off", "Pulling from devices is switched off on this server. The administrator turns it on (DEVICE_PULL_ENABLED).");
    const read = this.d.pull?.read ?? readZkAttendance;
    if (device["protocol"] !== "pull" || !device["host"]) throw fail(409, "not_pull", "This device is not set up to be pulled from by IP address.");
    if (!device["active"]) throw fail(409, "device_off", "This device is switched off.");
    const host = device["host"] as string;
    const problem = pullHostProblem(host, cfg);
    const note = async (status: "ok" | "error", error: string | null, extra: Record<string, unknown> = {}) => {
      if (dryRun) return;
      await this.d.db.withTenant(tenantId, (tx) =>
        tx.query(
          `UPDATE biometric_device SET last_pull_at = $2, last_pull_status = $3, last_pull_error = $4, last_pull_ok_at = CASE WHEN $3 = 'ok' THEN $2 ELSE last_pull_ok_at END,
                  pull_cursor_at = COALESCE($5, pull_cursor_at) WHERE id = $1`,
          [id, this.d.clock.now(), status, error ? error.slice(0, 300) : null, extra["cursor"] ?? null],
        ),
      );
    };
    if (problem) {
      await note("error", problem);
      throw fail(422, "host_not_allowed", problem);
    }
    let scans: ZkScan[];
    try {
      scans = await read({ host, port: device["port"] as number });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await note("error", message);
      throw fail(502, "device_unreachable", message);
    }
    const offset = device["utc_offset_minutes"] as number;
    // a chosen range or set of people re-reads what the device holds for them, whatever was read before; the normal "only what is new" cursor is not used or moved
    const narrow = filter !== null && (filter.from !== undefined || filter.to !== undefined || filter.pins !== undefined);
    const cursor = !narrow && device["pull_cursor_at"] instanceof Date ? (device["pull_cursor_at"] as Date).getTime() - 24 * 3600_000 : null;
    const pinSet = filter?.pins ? new Set(filter.pins) : null;
    const out: Scan[] = [];
    let bad = 0;
    let leftOut = 0;
    scans.forEach((z, i) => {
      const at = DEVICE_PIN.test(z.pin) ? scanInstant(z.time, offset) : null;
      if (!at) bad++;
      else if (narrow && ((pinSet && !pinSet.has(z.pin)) || (filter?.from && z.time.slice(0, 10) < filter.from) || (filter?.to && z.time.slice(0, 10) > filter.to))) leftOut++;
      else if (cursor === null || at.getTime() > cursor) out.push({ line: i + 1, pin: z.pin, at, status: z.punch, direction: null });
    });
    const times = out.map((s) => s.at.getTime());
    const first = times.length ? new Date(Math.min(...times)).toISOString() : null;
    const last = times.length ? new Date(Math.max(...times)).toISOString() : null;
    try {
      return await this.d.db.withTenant(tenantId, async (tx) => {
        const counts = await this.ingest(tx, { tenantId, deviceId: id }, device, out, bad, undefined, actor?.userId ?? null, "time_log.device_pull");
        if (dryRun) throw new PullDryRunDone({ dryRun: true, read: scans.length, counts, first, last, ...(narrow ? { leftOut } : {}) });
        await tx.query(
          `UPDATE biometric_device SET last_pull_at = $2, last_pull_ok_at = $2, last_pull_status = 'ok', last_pull_error = NULL, pull_cursor_at = COALESCE($3, pull_cursor_at) WHERE id = $1`,
          [id, this.d.clock.now(), last && !narrow ? new Date(last) : null],
        );
        return { dryRun: false, read: scans.length, counts, first, last, ...(narrow ? { leftOut } : {}) };
      });
    } catch (e) {
      if (e instanceof PullDryRunDone) return e.result;
      await note("error", e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  /**
   * HR: try the address and port on the device form before saving it (or an existing device when no address is typed). Connects, says hello, asks
   * how many records the device holds and disconnects: no scan is read and nothing is saved. A device that cannot be reached is an answer
   * ({ ok: false, message }), not an error; a switched-off server or an address this server may not use is refused with the reason.
   */
  async testConnection(tenantId: string, principal: Principal, input: unknown): Promise<ConnectionTest> {
    this.manager(principal, tenantId);
    const v = parse(z.object({ deviceId: z.string().optional(), host: z.string().max(45).optional(), port: z.number().int().min(1).max(65535).optional() }).strict(), input);
    let host = v.host?.trim();
    let port = v.port;
    let deviceId: string | null = null;
    if (v.deviceId !== undefined) {
      if (!isUuid(v.deviceId)) throw notFound("Device");
      const [dev] = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT id, host, port FROM biometric_device WHERE id = $1 AND deleted_at IS NULL`, [v.deviceId]));
      if (!dev) throw notFound("Device");
      deviceId = dev["id"] as string;
      host = host || ((dev["host"] as string | null) ?? undefined);
      port = port ?? (dev["port"] as number);
    }
    const cfg = this.d.pull?.config;
    if (!cfg?.enabled) throw fail(409, "pull_off", "Pulling from devices is switched off on this server. The administrator turns it on (DEVICE_PULL_ENABLED).");
    if (!host) throw fail(422, "host_required", "Enter the device's IP address first.");
    const problem = pullHostProblem(host, cfg);
    if (problem) throw fail(422, "host_not_allowed", problem);
    const at = port ?? 4370;
    const probe = this.d.pull?.probe ?? probeZk;
    const started = Date.now();
    let result: ConnectionTest;
    try {
      const r = await probe({ host, port: at, timeoutMs: 5000 });
      result = { ok: true, message: r.records === null ? "Connected. The device did not say how many records it holds." : `Connected. The device holds ${r.records} attendance records.`, records: r.records, ms: Date.now() - started };
    } catch (e) {
      result = { ok: false, message: e instanceof Error ? e.message : "The device could not be reached.", records: null, ms: Date.now() - started };
    }
    await this.d.db.withTenant(tenantId, (tx) =>
      recordAudit(tx, { tenantId, action: "biometric_device.test_connection", entity: "biometric_device", entityId: deviceId ?? tenantId, actorUserId: principal.userId, after: { host, port: at, ok: result.ok }, occurredAt: this.d.clock.now() }),
    );
    return result;
  }

  /** HR: read this device now (or, with dryRun, only see what a read would do). */
  async pullNow(tenantId: string, principal: Principal, id: string, input: unknown): Promise<PullResult> {
    this.collector(principal, tenantId);
    if (!isUuid(id)) throw notFound("Device");
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date as YYYY-MM-DD");
    const v = parse(
      z.object({ dryRun: z.boolean().optional(), from: day.optional(), to: day.optional(), employeeIds: z.array(z.string()).max(1000).optional() }).strict(),
      input,
    );
    if (v.from && v.to && v.from > v.to) throw fail(400, "validation_error", "The first date must not be after the last date.");
    let pins: string[] | undefined;
    if (v.employeeIds) {
      if (v.employeeIds.length === 0) throw fail(400, "validation_error", "Choose at least one person, or leave the people unchosen to read everyone.");
      if (!v.employeeIds.every(isUuid)) throw notFound("Employee");
      const ids = v.employeeIds;
      pins = await this.d.db.withTenant(tenantId, async (tx) =>
        (await tx.query(`SELECT biometric_id FROM employee WHERE id = ANY($1::uuid[]) AND biometric_id IS NOT NULL AND deleted_at IS NULL`, [ids])).map((r) => r["biometric_id"] as string),
      );
      if (pins.length === 0) throw fail(422, "no_biometric_id", "None of the chosen people has a biometric ID yet. Give them one under Who has which ID first.");
    }
    const filter: PullFilter | null = v.from || v.to || pins ? { ...(v.from ? { from: v.from } : {}), ...(v.to ? { to: v.to } : {}), ...(pins ? { pins } : {}) } : null;
    return this.pullDevice(tenantId, id, principal, v.dryRun === true, filter);
  }

  /** What the pay run screen shows: each device with its last read, how many scans wait for a person, and whether this server can pull at all (no addresses). */
  async clockStatus(tenantId: string, principal: Principal): Promise<ClockStatus> {
    this.collector(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT * FROM biometric_device WHERE deleted_at IS NULL AND active ORDER BY name, serial_no`);
      const [held] = await tx.query(`SELECT count(*)::int AS n FROM biometric_held_punch WHERE resolved_at IS NULL`);
      const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null);
      return {
        pullEnabled: this.d.pull?.config.enabled === true,
        waitingForAPerson: (held?.["n"] as number) ?? 0,
        devices: rows.map((r) => ({
          id: r["id"] as string, name: r["name"] as string, location: (r["location"] as string | null) ?? null, protocol: r["protocol"] as string,
          lastReadAt: iso(r["last_pull_ok_at"]), lastStatus: (r["last_pull_status"] as string | null) ?? null, lastError: (r["last_pull_error"] as string | null) ?? null,
          lastPunchAt: iso(r["last_punch_at"]),
        })),
      };
    });
  }

  /** Reads every network device that is on, one after another; one failing never stops the others. USB and push devices are listed, not read. */
  async collect(tenantId: string, principal: Principal): Promise<{ results: CollectResult[] }> {
    this.collector(principal, tenantId);
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT id, name, protocol, host FROM biometric_device WHERE deleted_at IS NULL AND active ORDER BY name, serial_no`));
    const results: CollectResult[] = [];
    for (const r of rows) {
      const base = { id: r["id"] as string, name: r["name"] as string, protocol: r["protocol"] as string };
      if (r["protocol"] !== "pull" || !r["host"]) {
        results.push({ ...base, outcome: r["protocol"] === "file" ? "needs_file" : "not_read", read: 0, added: 0, message: r["protocol"] === "file" ? "A USB unit: import its file." : "Sends its own scans; nothing to read." });
        continue;
      }
      try {
        const x = await this.pullDevice(tenantId, base.id, principal);
        results.push({ ...base, outcome: "read", read: x.read, added: x.counts?.stored ?? 0, message: null });
      } catch (e) {
        results.push({ ...base, outcome: "error", read: 0, added: 0, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return { results };
  }

  /** The scheduled job: every device that is on, set to pull and due is read. One device failing never stops the others; each failure is on the device. */
  async sweepAll(): Promise<{ tenants: number; due: number; pulled: number; failed: number }> {
    const total = { tenants: 0, due: 0, pulled: 0, failed: 0 };
    if (!this.d.pull?.config.enabled) return total;
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    total.tenants = tenants.length;
    for (const t of tenants) {
      // claim the due devices first (their attempt time is set now), so a second worker or a slow device is never read twice at once
      const due = await this.d.db.withTenant(t["id"] as string, (tx) =>
        tx.query(
          `UPDATE biometric_device SET last_pull_at = $1 WHERE protocol = 'pull' AND pull_enabled AND active AND deleted_at IS NULL AND host IS NOT NULL
              AND (last_pull_at IS NULL OR last_pull_at <= $1::timestamptz - make_interval(mins => pull_interval_minutes)) RETURNING id`,
          [this.d.clock.now()],
        ),
      );
      total.due += due.length;
      for (const dev of due) {
        try {
          await this.pullDevice(t["id"] as string, dev["id"] as string, null);
          total.pulled++;
        } catch {
          total.failed++;
        }
      }
    }
    return total;
  }

  /**
   * Stores one scan as a punch, unless the same scan from the same device is already on file. The device's key decides in or out; a device
   * without keys (or a scan without one) alternates through the person's day: in, out, in, out.
   */
  private async store(tx: Tx, tenantId: string, employeeId: string, at: Date, status: number | null, dev: { serial: string; mode: string; offset: number }, given: "in" | "out" | null = null): Promise<boolean> {
    const hash = sha(`${employeeId}|${Math.floor(at.getTime() / 1000)}|device|${dev.serial}`);
    const [dup] = await tx.query(`SELECT 1 FROM time_log WHERE employee_id = $1 AND source_hash = $2`, [employeeId, hash]);
    if (dup) return false;
    let direction = given ?? (dev.mode === "status" ? directionFromStatus(status) : null);
    if (!direction) {
      // The person's previous DEVICE scan (a web punch does not count, D332) within ALTERNATE_WINDOW_MIN decides: after an in comes an out. Not "the same calendar day": a night shift
      // (10 PM to 6 AM) scans out on the next calendar day and would be read as a second "in". The window is shorter than a day so that a
      // forgotten punch-out one evening does not turn the next morning's arrival into an out.
      const since = new Date(at.getTime() - ALTERNATE_WINDOW_MIN * 60_000);
      const [prev] = await tx.query(
        `SELECT direction FROM time_log WHERE employee_id = $1 AND source = 'device' AND NOT EXISTS (SELECT 1 FROM time_log_void v WHERE v.time_log_id = time_log.id) AND punched_at < $2 AND punched_at >= $3 ORDER BY punched_at DESC, created_at DESC LIMIT 1`,
        [employeeId, at, since],
      );
      direction = prev && prev["direction"] === "in" ? "out" : "in";
    }
    const rows = await tx.query(
      `INSERT INTO time_log (id, tenant_id, employee_id, punched_at, direction, source, device_id, source_hash) VALUES ($1,$2,$3,$4,$5,'device',$6,$7)
       ON CONFLICT (tenant_id, employee_id, source_hash) DO NOTHING RETURNING id`,
      [newId(), tenantId, employeeId, at, direction, dev.serial, hash],
    );
    return rows.length > 0;
  }
}
