import type { KmsAdapter } from "@northgate/platform-adapters";
import { recordAudit, type Db } from "@northgate/platform-db";

export interface RewrapOptions {
  /** Only these companies (tests). Default: every company that has a data key. */
  tenantIds?: string[];
  /** Work out and check everything, change nothing. */
  dryRun?: boolean;
  now: Date;
  /** Names for the audit entry only (for example "local" and "azure-key-vault"). Never keys or addresses. */
  fromName: string;
  toName: string;
}

export interface RewrapResult {
  tenants: number;
  keys: number;
  rewrapped: number;
  wouldRewrap: number;
  alreadyDone: number;
  dryRun: boolean;
}

const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/**
 * Moves every company's wrapped data keys from one master key to another (changing KMS provider, or rotating the master key to a new
 * one). The data keys themselves do not change, so nothing that is encrypted is touched and nothing stops. For each stored key: open it with the old
 * master, wrap it with the new one, open THAT with the new one and check it is the same bytes, and only then replace the row.
 * One company is one transaction with its audit entry. A key that is already under the new master is left alone, so a run that
 * stopped halfway can simply be run again. A key that NEITHER master can open stops the whole run: it is never skipped.
 */
export async function rewrapDataKeys(db: Db, from: KmsAdapter, to: KmsAdapter, o: RewrapOptions): Promise<RewrapResult> {
  const result: RewrapResult = { tenants: 0, keys: 0, rewrapped: 0, wouldRewrap: 0, alreadyDone: 0, dryRun: o.dryRun === true };
  const tenants = o.tenantIds ?? (await db.withPlatform((tx) => tx.query(`SELECT id FROM tenant ORDER BY id`))).map((r) => r["id"] as string);
  for (const tenantId of tenants) {
    await db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT id, key_version, wrapped_key FROM tenant_data_key WHERE deleted_at IS NULL ORDER BY key_version FOR UPDATE`);
      if (rows.length === 0) return;
      result.tenants++;
      let moved = 0;
      for (const r of rows) {
        result.keys++;
        const wrapped = r["wrapped_key"] as Uint8Array;
        let plain: Uint8Array | null = null;
        try {
          plain = await from.unwrap(wrapped);
        } catch {
          // not under the old master: fine only if it is already under the new one
          try {
            await to.unwrap(wrapped);
            result.alreadyDone++;
            continue;
          } catch {
            throw new Error(`Data key v${r["key_version"]} of company ${tenantId} can be opened by neither the old nor the new master key; nothing was changed for it`);
          }
        }
        const sealed = await to.wrap(plain);
        const back = await to.unwrap(sealed);
        if (!same(back, plain)) throw new Error(`The new master key did not give the data key back (verify failed) for company ${tenantId}, v${r["key_version"]}; nothing was changed for it`);
        if (o.dryRun) {
          result.wouldRewrap++;
        } else {
          await tx.query(`UPDATE tenant_data_key SET wrapped_key = $2 WHERE id = $1`, [r["id"], Buffer.from(sealed)]);
          result.rewrapped++;
          moved++;
        }
      }
      if (moved > 0) {
        await recordAudit(tx, {
          tenantId, actorUserId: null, action: "tenant.master_key_rewrapped", entity: "tenant_data_key", entityId: tenantId,
          after: { from: o.fromName, to: o.toName, keys: moved }, occurredAt: o.now,
        });
      }
    });
  }
  return result;
}
