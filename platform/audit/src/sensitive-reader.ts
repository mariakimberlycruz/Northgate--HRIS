import { newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { fieldVisible, type Principal } from "@northgate/platform-identity";
import type { FieldCipher } from "@northgate/platform-tenant";
import { DomainError, forbidden } from "@northgate/validation";

export interface SensitiveField {
  /** Field key as used by the field rules, e.g. "salary", "sss_no". */
  key: string;
  /** The stored ciphertext. */
  blob: Uint8Array;
  /** Binds the ciphertext to its table, column and row; must match what was used to encrypt. */
  aad: string;
}

export interface ReadContext {
  principal: Principal;
  /** Why the caller needs the value. Required, and recorded. */
  reason: string;
  ip?: string | null;
  requestId?: string | null;
}

export interface ReadTarget {
  entity: string;
  entityId: string;
}

/**
 * The one way to decrypt salary, ID and bank fields (BRS C3, 13.1).
 *  - Field rules are checked first (deny wins, sensitive fields hidden by default). A read that includes any field the
 *    caller may not see is refused as a whole, and the refusal is audited in its own transaction (the caller's
 *    transaction is about to roll back).
 *  - On success, exactly one access_log row is written in the caller's transaction, after the values decrypted.
 *    The row names the fields, never the values.
 */
export class SensitiveReader {
  constructor(
    private readonly db: Db,
    private readonly cipher: FieldCipher,
    private readonly clock: Clock,
  ) {}

  async read(tx: Tx, ctx: ReadContext, target: ReadTarget, fields: SensitiveField[]): Promise<Record<string, string>> {
    const { principal } = ctx;
    // the principal's tenant must be the tenant this transaction is scoped to
    const [scope] = await tx.query<{ t: string | null }>(`SELECT app_tenant_id()::text AS t`);
    if (scope?.t !== principal.tenantId) throw forbidden();
    if (fields.length === 0) throw new DomainError(400, "no_fields", "No fields requested.");
    if (ctx.reason.trim().length === 0) {
      throw new DomainError(400, "reason_required", "A reason is required to read sensitive fields.");
    }

    const denied = fields.filter((f) => !fieldVisible(principal, f.key)).map((f) => f.key);
    if (denied.length > 0) {
      await this.db.withTenant(principal.tenantId, (own) =>
        recordAudit(own, {
          tenantId: principal.tenantId,
          action: "sensitive_read.denied",
          entity: target.entity,
          entityId: target.entityId,
          actorUserId: principal.userId,
          actorRole: principal.roles.join(","),
          after: { fields: fields.map((f) => f.key), denied },
          reason: ctx.reason,
          ip: ctx.ip ?? null,
          requestId: ctx.requestId ?? null,
          occurredAt: this.clock.now(),
        }),
      );
      throw forbidden("You do not have permission to view these fields.");
    }

    const out: Record<string, string> = {};
    for (const f of fields) out[f.key] = await this.cipher.decryptString(principal.tenantId, f.blob, f.aad, tx);

    await tx.query(
      `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, ip, request_id, occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        newId(), principal.tenantId, principal.userId, principal.roles.join(","), target.entity, target.entityId,
        fields.map((f) => f.key), ctx.reason.trim(), ctx.ip ?? null, ctx.requestId ?? null, this.clock.now(),
      ],
    );
    return out;
  }
}
