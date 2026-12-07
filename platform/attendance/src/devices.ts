import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { admsHandshake, DEVICE_PIN, DEVICE_SERIAL, deviceLocalToInstant, directionFromStatus, parseAttlog } from "./adms.js";
import { addDaysTo, localDate, toAbs } from "./compute.js";
import type { AttendanceService } from "./service.js";

// Biometric devices that push punches over the ZKTeco ADMS protocol (D317). HR registers each device by serial number and gives each person
// their ID on the devices (biometric ID). A device's scans become ordinary punches (time_log, source 'device'), append-only and never doubled;
// scans from an ID no one has yet are held until HR gives that ID to a person. People set to not clock in and out (D194) are skipped.

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const MAX_UNMATCHED_SHOWN = 50;
const MAX_INGEST = 5000;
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

export interface DeviceView {
  id: string;
  serialNo: string;
  name: string;
  location: string | null;
  utcOffsetMinutes: number;
  directionMode: "status" | "alternate";
  /** adms: the device pushes by the ZKTeco protocol and names itself by serial. generic: anything posts normalized punches with the device token. */
  protocol: "adms" | "generic";
  active: boolean;
  lastSeenAt: string | null;
  lastIp: string | null;
  lastPunchAt: string | null;
  punchesReceived: number;
  /** Device IDs that sent scans but are no one's biometric ID yet. */
  unmatched: Array<{ pin: string; count: number; first: string; last: string }>;
}

const createInput = z
  .object({
    serialNo: z.string().trim().regex(DEVICE_SERIAL, "letters, digits, - and _, 4 to 40 characters"),
    name: z.string().trim().min(1).max(80),
    location: z.string().trim().max(120).nullable().optional(),
    utcOffsetMinutes: z.number().int().min(-720).max(840).optional(),
    directionMode: z.enum(["status", "alternate"]).optional(),
    protocol: z.enum(["adms", "generic"]).optional(),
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
}

export class BiometricDeviceService {
  constructor(private readonly d: BiometricDeps) {}

  private manager(p: Principal, tenantId: string): void {
    if (!authorize(p, "attendance.manage", { tenantId }).allowed) throw forbidden();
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
      directionMode: r["direction_mode"], protocol: r["protocol"], active: r["active"], lastSeenAt: iso(r["last_seen_at"]), lastIp: r["last_ip"] ?? null,
      lastPunchAt: iso(r["last_punch_at"]), punchesReceived: r["punches_received"],
      unmatched: un.map((u) => ({ pin: u["pin"], count: u["n"], first: iso(u["first"])!, last: iso(u["last"])! })),
    };
  }

  // -------------------------------------------------------------------------------------------------------------------------------------
  // HR: devices and biometric IDs
  // -------------------------------------------------------------------------------------------------------------------------------------

  async list(tenantId: string, principal: Principal): Promise<{ items: DeviceView[] }> {
    this.manager(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT * FROM biometric_device WHERE deleted_at IS NULL ORDER BY name, serial_no`);
      const items: DeviceView[] = [];
      for (const r of rows) items.push(await this.view(tx, r));
      return { items };
    });
  }

  async create(tenantId: string, principal: Principal, input: unknown): Promise<DeviceView & { ingestToken?: string }> {
    this.manager(principal, tenantId);
    const v = parse(createInput, input);
    const protocol = v.protocol ?? "adms";
    const token = protocol === "generic" ? newToken() : null;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const id = newId();
      try {
        await tx.query("SAVEPOINT device_insert");
        await tx.query(
          `INSERT INTO biometric_device (id, tenant_id, serial_no, name, location, utc_offset_minutes, direction_mode, protocol, ingest_token_hash, ingest_token_rotated_at, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`,
          [id, tenantId, v.serialNo.toUpperCase(), v.name, v.location || null, v.utcOffsetMinutes ?? 480, v.directionMode ?? "status", protocol, token ? sha(token) : null, token ? this.d.clock.now() : null, principal.userId],
        );
        await tx.query("RELEASE SAVEPOINT device_insert");
      } catch (err) {
        if ((err as { code?: string }).code === "23505") throw fail(409, "serial_taken", "A device with that serial number is already registered. Check the number on the device's label or its system info screen.");
        throw err;
      }
      await recordAudit(tx, { tenantId, action: "biometric_device.create", entity: "biometric_device", entityId: id, actorUserId: principal.userId, after: { serialNo: v.serialNo.toUpperCase(), name: v.name, protocol }, occurredAt: this.d.clock.now() });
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
      const [cur] = await tx.query(`SELECT id FROM biometric_device WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!cur) throw notFound("Device");
      const v = parse(updateInput, input);
      const cols: Record<string, unknown> = {};
      if (v.name !== undefined) cols["name"] = v.name;
      if (v.location !== undefined) cols["location"] = v.location || null;
      if (v.utcOffsetMinutes !== undefined) cols["utc_offset_minutes"] = v.utcOffsetMinutes;
      if (v.directionMode !== undefined) cols["direction_mode"] = v.directionMode;
      if (v.active !== undefined) cols["active"] = v.active;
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
    return this.d.db.withTenant(tenantId, async (tx) => {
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
    });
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

  private async seen(tx: Tx, deviceId: string, ip: string): Promise<Row> {
    const [r] = await tx.query(`UPDATE biometric_device SET last_seen_at = now(), last_ip = $2 WHERE id = $1 RETURNING *`, [deviceId, ip.slice(0, 64) || null]);
    return r!;
  }

  /** The device says hello. Null when the serial is unknown or switched off. */
  async handshake(serial: string, ip: string): Promise<string | null> {
    const dev = await this.resolve(serial);
    if (!dev) return null;
    return this.d.db.withTenant(dev.tenantId, async (tx) => {
      const r = await this.seen(tx, dev.deviceId, ip);
      return admsHandshake(r["serial_no"], { utcOffsetMinutes: r["utc_offset_minutes"], attlogStamp: r["attlog_stamp"] ?? null });
    });
  }

  /** The device polls for commands. It is never sent any. */
  async poll(serial: string, ip: string): Promise<string | null> {
    const dev = await this.resolve(serial);
    if (!dev) return null;
    await this.d.db.withTenant(dev.tenantId, (tx) => this.seen(tx, dev.deviceId, ip));
    return "OK";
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
  private async ingest(tx: Tx, dev: { tenantId: string; deviceId: string }, device: Row, scans: Scan[], badIn: number, stampIn: string | undefined): Promise<IngestCounts> {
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
        await recordAudit(tx, { tenantId: dev.tenantId, action: "time_log.device_upload", entity: "biometric_device", entityId: dev.deviceId, actorUserId: null, actorRole: "device", after: { ...counts }, occurredAt: this.d.clock.now() });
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
   * Stores one scan as a punch, unless the same scan from the same device is already on file. The device's key decides in or out; a device
   * without keys (or a scan without one) alternates through the person's day: in, out, in, out.
   */
  private async store(tx: Tx, tenantId: string, employeeId: string, at: Date, status: number | null, dev: { serial: string; mode: string; offset: number }, given: "in" | "out" | null = null): Promise<boolean> {
    const hash = sha(`${employeeId}|${Math.floor(at.getTime() / 1000)}|device|${dev.serial}`);
    const [dup] = await tx.query(`SELECT 1 FROM time_log WHERE employee_id = $1 AND source_hash = $2`, [employeeId, hash]);
    if (dup) return false;
    let direction = given ?? (dev.mode === "status" ? directionFromStatus(status) : null);
    if (!direction) {
      // the start of the scan's local day on the device's clock
      const local = new Date(at.getTime() + dev.offset * 60_000);
      const dayStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - dev.offset * 60_000);
      const [prev] = await tx.query(
        `SELECT direction FROM time_log WHERE employee_id = $1 AND punched_at < $2 AND punched_at >= $3 ORDER BY punched_at DESC, created_at DESC LIMIT 1`,
        [employeeId, at, dayStart],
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
