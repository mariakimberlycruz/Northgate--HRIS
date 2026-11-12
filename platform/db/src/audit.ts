import type { Tx } from "./db.js";
import { newId } from "./ids.js";

/** Names an audit payload must never carry (compared without case, underscores or dashes): values of these never go in the audit log. */
const FORBIDDEN_KEYS = new Set([
  "salary", "basicrate", "bankaccount", "sssno", "philhealthno", "pagibigno", "tin", "password", "passwordhash", "secret", "clientsecret", "totpsecret", "totp", "token", "accesstoken", "refreshtoken",
  "apikey", "signingsecret", "jwtsigningsecret", "privatekey", "masterkey", "recoverycode",
]);
const normalise = (k: string): string => k.toLowerCase().replace(/[_\-\s]/g, "");

/** The path of the first key in a payload that names something sensitive, or null. Looks at keys at any depth, not at values. */
export function findSensitiveKey(v: unknown, path = ""): string | null {
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const hit = findSensitiveKey(v[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (v !== null && typeof v === "object") {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const here = path ? `${path}.${k}` : k;
      if (FORBIDDEN_KEYS.has(normalise(k))) return here;
      const hit = findSensitiveKey(x, here);
      if (hit) return hit;
    }
  }
  return null;
}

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
  const bad = findSensitiveKey(e.before) ?? findSensitiveKey(e.after);
  if (bad) throw new Error(`The audit payload for ${e.action} carries a sensitive key (${bad}): audit entries hold ids, field names and masked values only.`);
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
