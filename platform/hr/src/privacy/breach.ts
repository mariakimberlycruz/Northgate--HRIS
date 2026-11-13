import { newId, recordAudit, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { notFound, parse } from "@northgate/validation";
import { z } from "zod";
import { fail, iso, need, uuidOr404, type PrivacyDeps, type Row } from "./common.js";

// The personal data breach register. The clock is the Commission's: notification within 72 hours of knowledge or reasonable belief that a
// personal data breach has occurred (NPC Circular 16-03; the Commission's own page, checked 2026-11-13, in docs/privacy/breach-register.md).
// The full report is shown as due 5 days after discovery, the earlier of the two readings the Commission's texts allow (counsel to confirm).
const HOUR = 3600_000;
const NPC_HOURS = 72;
const REPORT_DAYS = 5;

const instant = z.string().datetime({ offset: true });
const createSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().min(3).max(4000),
    breachKind: z.enum(["confidentiality", "integrity", "availability"]),
    discoveredAt: instant.optional(),
    occurredAt: instant.optional(),
    affectedCount: z.number().int().min(0).max(100_000_000).optional(),
    dataCategories: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  })
  .strict();
const patchSchema = z
  .object({
    affectedCount: z.number().int().min(0).max(100_000_000).nullable().optional(),
    dataCategories: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    sensitiveInvolved: z.boolean().nullable().optional(),
    acquiredByUnauthorised: z.boolean().nullable().optional(),
    realRiskSeriousHarm: z.boolean().nullable().optional(),
    notifiableNote: z.string().trim().max(1000).nullable().optional(),
    status: z.enum(["open", "assessing", "contained"]).optional(),
  })
  .strict();
const eventSchema = z.object({ eventType: z.enum(["note", "assessed", "contained", "remediated", "extension_requested"]), note: z.string().trim().min(1).max(2000), happenedAt: instant.optional() }).strict();
const notifyNpcSchema = z.object({ notifiedAt: instant.optional(), lateReason: z.string().trim().min(3).max(1000).optional() }).strict();
const whenSchema = z.object({ notifiedAt: instant.optional(), filedAt: instant.optional() }).strict();
const closeSchema = z.object({ reason: z.string().trim().min(3).max(1000) }).strict();
const listSchema = z.object({ status: z.enum(["open", "assessing", "contained", "closed"]).optional(), overdue: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }).strict();

export class BreachService {
  constructor(private readonly d: PrivacyDeps) {}

  private view(r: Row) {
    const now = this.d.clock.now().getTime();
    const due = (r["npc_due_at"] as Date).getTime();
    const notified = r["npc_notified_at"] ? (r["npc_notified_at"] as Date).getTime() : null;
    const flags = [r["sensitive_involved"], r["acquired_by_unauthorised"], r["real_risk_serious_harm"]] as Array<boolean | null>;
    const likelyNotifiable = flags.some((f) => f === false) ? false : flags.every((f) => f === true) ? true : null;
    const closed = r["status"] === "closed";
    return {
      id: r["id"],
      title: r["title"],
      description: r["description"],
      breachKind: r["breach_kind"],
      status: r["status"],
      occurredAt: iso(r["occurred_at"]),
      discoveredAt: iso(r["discovered_at"]),
      npcDueAt: iso(r["npc_due_at"]),
      fullReportDueAt: iso(r["full_report_due_at"]),
      hoursRemaining: notified === null && !closed ? Math.round(((due - now) / HOUR) * 100) / 100 : null,
      overdue: notified === null && !closed && likelyNotifiable !== false && now > due,
      affectedCount: r["affected_count"],
      hundredOrMore: r["affected_count"] !== null && r["affected_count"] >= 100,
      dataCategories: r["data_categories"],
      sensitiveInvolved: r["sensitive_involved"],
      acquiredByUnauthorised: r["acquired_by_unauthorised"],
      realRiskSeriousHarm: r["real_risk_serious_harm"],
      likelyNotifiable,
      notifiableNote: r["notifiable_note"],
      npcNotifiedAt: iso(r["npc_notified_at"]),
      npcLate: notified !== null && notified > due,
      npcLateReason: r["npc_late_reason"],
      subjectsNotifiedAt: iso(r["subjects_notified_at"]),
      fullReportFiledAt: iso(r["full_report_filed_at"]),
      closedAt: iso(r["closed_at"]),
      closedReason: r["closed_reason"],
      reportedBy: r["reported_by"],
    };
  }

  private async event(tx: Tx, tenantId: string, breachId: string, type: string, actor: string, note: string | null, happenedAt: Date): Promise<void> {
    await tx.query(`INSERT INTO breach_event (id, tenant_id, breach_id, event_type, note, happened_at, recorded_at, actor_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [newId(), tenantId, breachId, type, note, happenedAt, this.d.clock.now(), actor]);
  }

  private async load(tx: Tx, id: string, forUpdate = false): Promise<Row> {
    uuidOr404(id, "Breach");
    const [r] = await tx.query(`SELECT * FROM breach WHERE id = $1 ${forUpdate ? "FOR UPDATE" : ""}`, [id]);
    if (!r) throw notFound("Breach");
    return r;
  }
  private open(r: Row): void {
    if (r["status"] === "closed") throw fail(409, "breach_closed", "This breach is closed. It can be read but not changed.");
  }
  private when(value: string | undefined, label: string, floor?: Date): Date {
    const now = this.d.clock.now();
    const t = value ? new Date(value) : now;
    if (t.getTime() > now.getTime()) throw fail(400, "validation_error", `Invalid request: ${label} cannot be in the future.`);
    if (floor && t.getTime() < floor.getTime()) throw fail(400, "validation_error", `Invalid request: ${label} cannot be before the breach was discovered.`);
    return t;
  }
  private async audit(tx: Tx, tenantId: string, p: Principal, action: string, id: string, after: Record<string, unknown> = {}, reason?: string): Promise<void> {
    await recordAudit(tx, { tenantId, action, entity: "breach", entityId: id, actorUserId: p.userId, actorRole: p.roles.join(","), after, ...(reason ? { reason } : {}), occurredAt: this.d.clock.now() });
  }

  async create(tenantId: string, principal: Principal, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    const v = parse(createSchema, input);
    const discovered = this.when(v.discoveredAt, "discoveredAt");
    const occurred = v.occurredAt ? new Date(v.occurredAt) : null;
    if (occurred && occurred.getTime() > discovered.getTime()) throw fail(400, "validation_error", "Invalid request: occurredAt cannot be after the breach was discovered.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const id = newId();
      await tx.query(
        `INSERT INTO breach (id, tenant_id, title, description, breach_kind, occurred_at, discovered_at, npc_due_at, full_report_due_at, affected_count, data_categories, reported_by, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$12)`,
        [id, tenantId, v.title, v.description, v.breachKind, occurred, discovered, new Date(discovered.getTime() + NPC_HOURS * HOUR), new Date(discovered.getTime() + REPORT_DAYS * 24 * HOUR), v.affectedCount ?? null, JSON.stringify(v.dataCategories ?? []), principal.userId],
      );
      await this.event(tx, tenantId, id, "detected", principal.userId, null, discovered);
      await this.audit(tx, tenantId, principal, "privacy.breach_reported", id, { breachKind: v.breachKind });
      return this.view(await this.load(tx, id));
    });
  }

  async list(tenantId: string, principal: Principal, query: Record<string, unknown>) {
    need(principal, "privacy.read", tenantId);
    const q = parse(listSchema, query);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT * FROM breach ${q.status ? "WHERE status = $1" : ""} ORDER BY discovered_at DESC, id LIMIT 500`, q.status ? [q.status] : []);
      let items = rows.map((r) => this.view(r));
      if (q.overdue === "true") items = items.filter((b) => b.overdue);
      const total = items.length;
      return { items: items.slice(q.offset, q.offset + q.limit), total };
    });
  }

  async get(tenantId: string, principal: Principal, id: string) {
    need(principal, "privacy.read", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id);
      const events = await tx.query(`SELECT * FROM breach_event WHERE breach_id = $1 ORDER BY happened_at, recorded_at, id`, [id]);
      return { ...this.view(r), events: events.map((e) => ({ id: e["id"], eventType: e["event_type"], note: e["note"], happenedAt: iso(e["happened_at"]), recordedAt: iso(e["recorded_at"]), actorUserId: e["actor_user_id"] })) };
    });
  }

  async patch(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(patchSchema, input);
      this.open(r);
      const map: Array<[string, unknown]> = [
        ["affected_count", v.affectedCount], ["data_categories", v.dataCategories === undefined ? undefined : JSON.stringify(v.dataCategories)], ["sensitive_involved", v.sensitiveInvolved],
        ["acquired_by_unauthorised", v.acquiredByUnauthorised], ["real_risk_serious_harm", v.realRiskSeriousHarm], ["notifiable_note", v.notifiableNote], ["status", v.status],
      ];
      const set = map.filter(([, x]) => x !== undefined);
      if (set.length === 0) throw fail(400, "validation_error", "Invalid request: nothing to change.");
      await tx.query(`UPDATE breach SET ${set.map(([c], i) => `${c} = $${i + 2}`).join(", ")}, updated_by = $${set.length + 2} WHERE id = $1`, [id, ...set.map(([, x]) => x), principal.userId]);
      await this.event(tx, tenantId, id, "assessed", principal.userId, `Assessment updated: ${set.map(([c]) => c.replace(/_/g, " ")).join(", ")}`, this.d.clock.now());
      await this.audit(tx, tenantId, principal, "privacy.breach_assessed", id, { fields: set.map(([c]) => c) });
      return this.view(await this.load(tx, id));
    });
  }

  async addEvent(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    await this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(eventSchema, input);
      const happened = this.when(v.happenedAt, "happenedAt");
      this.open(r);
      await this.event(tx, tenantId, id, v.eventType, principal.userId, v.note, happened);
    });
    return this.get(tenantId, principal, id);
  }

  async notifyNpc(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(notifyNpcSchema, input);
      this.open(r);
      if (r["npc_notified_at"]) throw fail(409, "already_notified", "The Commission has already been notified of this breach.");
      const at = this.when(v.notifiedAt, "notifiedAt", r["discovered_at"]);
      const late = at.getTime() > (r["npc_due_at"] as Date).getTime();
      if (late && !v.lateReason) throw fail(400, "late_reason_required", "The 72 hours have passed. Say why notification was late (lateReason).");
      await tx.query(`UPDATE breach SET npc_notified_at = $2, npc_late_reason = $3, updated_by = $4 WHERE id = $1`, [id, at, late ? v.lateReason : null, principal.userId]);
      await this.event(tx, tenantId, id, "npc_notified", principal.userId, late ? `Late: ${v.lateReason}` : null, at);
      await this.audit(tx, tenantId, principal, "privacy.breach_npc_notified", id, { late }, late ? v.lateReason : undefined);
      return this.view(await this.load(tx, id));
    });
  }

  async notifySubjects(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(whenSchema, input);
      this.open(r);
      if (r["subjects_notified_at"]) throw fail(409, "already_notified", "The people affected have already been recorded as notified.");
      const at = this.when(v.notifiedAt, "notifiedAt", r["discovered_at"]);
      await tx.query(`UPDATE breach SET subjects_notified_at = $2, updated_by = $3 WHERE id = $1`, [id, at, principal.userId]);
      await this.event(tx, tenantId, id, "subjects_notified", principal.userId, null, at);
      await this.audit(tx, tenantId, principal, "privacy.breach_subjects_notified", id);
      return this.view(await this.load(tx, id));
    });
  }

  async fileReport(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(whenSchema, input);
      this.open(r);
      if (r["full_report_filed_at"]) throw fail(409, "already_filed", "The full report has already been recorded as filed.");
      const at = this.when(v.filedAt, "filedAt", r["discovered_at"]);
      await tx.query(`UPDATE breach SET full_report_filed_at = $2, updated_by = $3 WHERE id = $1`, [id, at, principal.userId]);
      await this.event(tx, tenantId, id, "full_report_filed", principal.userId, null, at);
      await this.audit(tx, tenantId, principal, "privacy.breach_report_filed", id);
      return this.view(await this.load(tx, id));
    });
  }

  async close(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(closeSchema, input);
      this.open(r);
      const flags = [r["sensitive_involved"], r["acquired_by_unauthorised"], r["real_risk_serious_harm"]];
      if (flags.every((f) => f === true) && !r["npc_notified_at"]) throw fail(409, "npc_not_notified", "This breach is likely notifiable and the Commission has not been recorded as notified. Record the notification first.");
      const now = this.d.clock.now();
      await tx.query(`UPDATE breach SET status = 'closed', closed_at = $2, closed_reason = $3, updated_by = $4 WHERE id = $1`, [id, now, v.reason, principal.userId]);
      await this.event(tx, tenantId, id, "closed", principal.userId, v.reason, now);
      await this.audit(tx, tenantId, principal, "privacy.breach_closed", id, {}, v.reason);
      return this.view(await this.load(tx, id));
    });
  }
}
