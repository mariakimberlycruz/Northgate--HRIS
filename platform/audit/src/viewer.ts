import { isUuid, type Db } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { DomainError, forbidden } from "@northgate/validation";

// Reading the audit log and the access log, and checking the audit chain, for the company's own owner and auditor (Block 13b-4). Every
// read is limited to the caller's company by row-level security; the audit log holds ids, field names and masked values only (the audit
// guard refuses anything else), and the access log holds field names and reasons, never the values.

export interface AuditEntryView {
  id: string;
  seq: number;
  occurredAt: string;
  action: string;
  entity: string;
  entityId: string | null;
  actorUserId: string | null;
  actorRole: string | null;
  reason: string | null;
  ip: string | null;
  before: unknown;
  after: unknown;
  hash: string;
}
export interface AccessEntryView {
  id: string;
  occurredAt: string;
  actorUserId: string;
  actorRole: string | null;
  entity: string;
  entityId: string;
  fields: string[];
  reason: string;
  ip: string | null;
}
export interface ChainMonth {
  month: string;
  entries: number;
  ok: boolean;
  firstBadSeq: number | null;
  problem: string | null;
  lastScheduledCheck: { at: string; status: string } | null;
}

const bad = (m: string) => new DomainError(400, "validation_error", `Invalid request: ${m}`);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const like = (s: string) => s.replace(/[\\%_]/g, "\\$&");

interface Filters {
  limit: number;
  offset: number;
  from: string | null;
  to: string | null;
  entity: string | null;
  entityId: string | null;
  actorUserId: string | null;
  action: string | null;
}

function filters(q: Record<string, unknown>): Filters {
  const str = (k: string): string | null => (q[k] === undefined || q[k] === "" ? null : typeof q[k] === "string" ? (q[k] as string) : (() => { throw bad(`${k} must be text.`); })());
  const int = (k: string, d: number, min: number, max: number): number => {
    const v = str(k);
    if (v === null) return d;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(`${k} must be a whole number from ${min} to ${max}.`);
    return n;
  };
  const date = (k: string): string | null => {
    const v = str(k);
    if (v === null) return null;
    if (!DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) throw bad(`${k} must be a real date like 2026-03-01.`);
    return v;
  };
  const uuid = (k: string): string | null => {
    const v = str(k);
    if (v !== null && !isUuid(v)) throw bad(`${k} is not a valid id.`);
    return v;
  };
  const entity = str("entity");
  if (entity !== null && !NAME.test(entity)) throw bad("entity is not valid.");
  const action = str("action");
  if (action !== null && !NAME.test(action)) throw bad("action is not valid.");
  return { limit: int("limit", 50, 1, 200), offset: int("offset", 0, 0, 1_000_000), from: date("from"), to: date("to"), entity, entityId: uuid("entityId"), actorUserId: uuid("actorUserId"), action };
}

export class AuditViewer {
  constructor(private readonly db: Db) {}

  /** The company's owner and auditor, who hold user.read for the whole company. Nobody else reads the audit or access logs. */
  private allow(p: Principal, tenantId: string): void {
    if (p.tenantId !== tenantId || !p.grants.some((g) => g.permission === "user.read" && g.scope === "tenant")) throw forbidden();
  }

  async list(tenantId: string, principal: Principal, query: Record<string, unknown>): Promise<{ items: AuditEntryView[]; total: number }> {
    this.allow(principal, tenantId);
    const f = filters(query);
    const where = `($1::date IS NULL OR a.occurred_at >= $1::date) AND ($2::date IS NULL OR a.occurred_at < $2::date + 1) AND ($3::text IS NULL OR a.entity = $3)
                   AND ($4::uuid IS NULL OR a.entity_id = $4) AND ($5::uuid IS NULL OR a.actor_user_id = $5)
                   AND ($6::text IS NULL OR (CASE WHEN right($6, 1) = '.' THEN a.action LIKE $7 ESCAPE '\\' ELSE a.action = $6 END))`;
    const args = [f.from, f.to, f.entity, f.entityId, f.actorUserId, f.action, f.action ? `${like(f.action)}%` : null];
    return this.db.withTenant(tenantId, async (tx) => {
      const [count] = await tx.query(`SELECT count(*)::int AS n FROM audit_log a WHERE ${where}`, args);
      const rows = await tx.query(
        `SELECT a.* FROM audit_log a WHERE ${where} ORDER BY a.occurred_at DESC, a.chain_month DESC, a.seq DESC LIMIT ${f.limit} OFFSET ${f.offset}`,
        args,
      );
      return {
        total: count!["n"] as number,
        items: rows.map((r) => ({
          id: r["id"], seq: r["seq"], occurredAt: (r["occurred_at"] as Date).toISOString(), action: r["action"], entity: r["entity"], entityId: r["entity_id"],
          actorUserId: r["actor_user_id"], actorRole: r["actor_role"], reason: r["reason"], ip: r["ip"], before: r["before"], after: r["after"], hash: r["hash"],
        })),
      };
    });
  }

  async accessLog(tenantId: string, principal: Principal, query: Record<string, unknown>): Promise<{ items: AccessEntryView[]; total: number }> {
    this.allow(principal, tenantId);
    const f = filters(query);
    const where = `($1::date IS NULL OR a.occurred_at >= $1::date) AND ($2::date IS NULL OR a.occurred_at < $2::date + 1) AND ($3::text IS NULL OR a.entity = $3)
                   AND ($4::uuid IS NULL OR a.entity_id = $4) AND ($5::uuid IS NULL OR a.actor_user_id = $5)`;
    const args = [f.from, f.to, f.entity, f.entityId, f.actorUserId];
    return this.db.withTenant(tenantId, async (tx) => {
      const [count] = await tx.query(`SELECT count(*)::int AS n FROM access_log a WHERE ${where}`, args);
      const rows = await tx.query(`SELECT a.* FROM access_log a WHERE ${where} ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${f.limit} OFFSET ${f.offset}`, args);
      return {
        total: count!["n"] as number,
        items: rows.map((r) => ({
          id: r["id"], occurredAt: (r["occurred_at"] as Date).toISOString(), actorUserId: r["actor_user_id"], actorRole: r["actor_role"], entity: r["entity"], entityId: r["entity_id"],
          fields: r["fields"], reason: r["reason"], ip: r["ip"],
        })),
      };
    });
  }

  /**
   * Checks the chain of every month of this company's audit log now: each entry's number follows the one before, each links to the previous
   * hash, and each hash is what its content gives. This is the same rule the scheduled check applies (which also remembers its last
   * answer, shown beside this one); it needs no more rights than reading the log.
   */
  async verification(tenantId: string, principal: Principal): Promise<{ ok: boolean; months: ChainMonth[] }> {
    this.allow(principal, tenantId);
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `WITH x AS (
           SELECT a.chain_month, a.seq, a.hash, a.prev_hash, audit_entry_hash(a.prev_hash, a) AS calc,
                  lag(a.hash) OVER w AS prev_h, row_number() OVER w AS rn
             FROM audit_log a WINDOW w AS (PARTITION BY a.chain_month ORDER BY a.seq))
         SELECT chain_month::text AS month, count(*)::int AS entries,
                min(seq) FILTER (WHERE seq <> rn OR hash <> calc OR prev_hash <> COALESCE(prev_h, repeat('0', 64))) AS first_bad,
                (array_agg(CASE WHEN seq <> rn THEN 'an entry is missing or out of order' WHEN hash <> calc THEN 'the entry content was changed (its hash no longer matches)' WHEN prev_hash <> COALESCE(prev_h, repeat('0', 64)) THEN 'the entry does not link to the one before it' END ORDER BY seq)
                   FILTER (WHERE seq <> rn OR hash <> calc OR prev_hash <> COALESCE(prev_h, repeat('0', 64))))[1] AS problem
           FROM x GROUP BY chain_month ORDER BY chain_month`,
      );
      const checks = await tx.query(`SELECT chain_month::text AS month, status, checked_at FROM audit_chain_check`);
      const months: ChainMonth[] = rows.map((r) => {
        const c = checks.find((k) => k["month"] === r["month"]);
        return {
          month: String(r["month"]).slice(0, 7), entries: r["entries"], ok: r["first_bad"] === null, firstBadSeq: r["first_bad"], problem: r["problem"] ?? null,
          lastScheduledCheck: c ? { at: (c["checked_at"] as Date).toISOString(), status: c["status"] as string } : null,
        };
      });
      return { ok: months.every((m) => m.ok), months };
    });
  }
}
