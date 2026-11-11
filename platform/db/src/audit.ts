import type { Tx } from "./db.js";
import { newId } from "./ids.js";

export interface AuditEntry {
  tenantId: string;
  /** Dotted verb, e.g. "payroll_run.lock", "auth.lockout". */
  action: string;
  entity: string;
  entityId?: string | null;
  actorUserId?: string | null;
  actorRole?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
  ip?: string | null;
  requestId?: string | null;
  occurredAt: Date;
}

/**
 * Appends an entry to the tenant's hash chain. Call it inside the SAME transaction as the change it describes, so the
 * two commit or fail together (BRS C3). Sequence and hashes are computed by the database; the caller cannot set them.
 * Entries hold ids, field names and masked values, never plaintext sensitive values.
 */
export async function recordAudit(tx: Tx, e: AuditEntry): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (id, tenant_id, actor_user_id, actor_role, action, entity, entity_id, before, after, reason, ip, request_id, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      newId(), e.tenantId, e.actorUserId ?? null, e.actorRole ?? null, e.action, e.entity, e.entityId ?? null,
      e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null,
      e.reason ?? null, e.ip ?? null, e.requestId ?? null, e.occurredAt,
    ],
  );
}

export interface SecurityEvent {
  tenantId: string;
  eventType: string;
  occurredAt: Date;
  actorUserId?: string | null;
  entity?: string;
  entityId?: string | null;
  details?: Record<string, unknown>;
  ip?: string | null;
}

/** Block 2 call shape, now backed by the hash-chained audit_log. */
export async function recordSecurityEvent(tx: Tx, e: SecurityEvent): Promise<void> {
  await recordAudit(tx, {
    tenantId: e.tenantId,
    action: e.eventType,
    entity: e.entity ?? "tenant",
    entityId: e.entityId ?? null,
    actorUserId: e.actorUserId ?? null,
    after: e.details ?? {},
    ip: e.ip ?? null,
    occurredAt: e.occurredAt,
  });
}
