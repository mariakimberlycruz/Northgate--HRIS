import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import type { KmsAdapter } from "@northgate/platform-adapters";
import { newId, recordAudit, type Db, type Tx } from "@northgate/platform-db";

/** Looks up a tenant's wrapped data keys. Versioned so keys can rotate without re-encrypting old data. */
export interface DataKeyStore {
  latest(tenantId: string, tx?: Tx): Promise<{ version: number; wrapped: Uint8Array } | null>;
  byVersion(tenantId: string, version: number, tx?: Tx): Promise<Uint8Array | null>;
}

export class InMemoryDataKeyStore implements DataKeyStore {
  private readonly keys = new Map<string, Uint8Array[]>();
  async addKey(tenantId: string, wrapped: Uint8Array): Promise<number> {
    const list = this.keys.get(tenantId) ?? [];
    list.push(wrapped);
    this.keys.set(tenantId, list);
    return list.length;
  }
  async latest(tenantId: string) {
    const list = this.keys.get(tenantId);
    return list?.length ? { version: list.length, wrapped: list[list.length - 1]! } : null;
  }
  async byVersion(tenantId: string, version: number) {
    return this.keys.get(tenantId)?.[version - 1] ?? null;
  }
}

export class PgDataKeyStore implements DataKeyStore {
  constructor(private readonly db: Db) {}

  private read<T>(tenantId: string, tx: Tx | undefined, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return tx ? fn(tx) : this.db.withTenant(tenantId, fn);
  }
  async latest(tenantId: string, tx?: Tx) {
    const rows = await this.read(tenantId, tx, (t) =>
      t.query(`SELECT key_version, wrapped_key FROM tenant_data_key WHERE deleted_at IS NULL ORDER BY key_version DESC LIMIT 1`),
    );
    return rows[0] ? { version: rows[0]["key_version"] as number, wrapped: rows[0]["wrapped_key"] as Uint8Array } : null;
  }
  async byVersion(tenantId: string, version: number, tx?: Tx) {
    const rows = await this.read(tenantId, tx, (t) =>
      t.query(`SELECT wrapped_key FROM tenant_data_key WHERE key_version = $1 AND deleted_at IS NULL`, [version]),
    );
    return (rows[0]?.["wrapped_key"] as Uint8Array | undefined) ?? null;
  }
}

const FORMAT = 1;
const IV = 12;
const TAG = 16;

/**
 * AES-256-GCM field encryption with per-tenant data keys.
 * Blob layout: [format 1B][key version 1B][iv 12B][tag 16B][ciphertext].
 * The `aad` string binds a ciphertext to its table, column and row so it cannot be moved elsewhere.
 */
export class FieldCipher {
  private readonly cache = new Map<string, Buffer>();

  constructor(
    private readonly kms: KmsAdapter,
    private readonly store: DataKeyStore,
  ) {}

  static async newWrappedKey(kms: KmsAdapter): Promise<Uint8Array> {
    return kms.wrap(randomBytes(32));
  }

  private async key(tenantId: string, version: number, tx?: Tx): Promise<Buffer> {
    const id = `${tenantId}:${version}`;
    const hit = this.cache.get(id);
    if (hit) return hit;
    const wrapped = await this.store.byVersion(tenantId, version, tx);
    if (!wrapped) throw new Error(`No data key v${version} for tenant`);
    const key = Buffer.from(await this.kms.unwrap(wrapped));
    this.cache.set(id, key);
    return key;
  }

  /**
   * A keyed fingerprint for equality lookups on encrypted values (duplicate detection). HMAC-SHA256 under a key derived
   * from the tenant's FIRST data key, so it stays stable when keys rotate and cannot be reproduced without the key.
   */
  async blindIndex(tenantId: string, label: string, value: string, tx?: Tx): Promise<string> {
    const key = await this.key(tenantId, 1, tx);
    const derived = Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), "northgate-blind-index", 32));
    return createHmac("sha256", derived).update(`${label}:${value}`).digest("hex");
  }

  async encrypt(tenantId: string, plaintext: string | Uint8Array, aad: string, tx?: Tx): Promise<Uint8Array> {
    const latest = await this.store.latest(tenantId, tx);
    if (!latest) throw new Error("Tenant has no data key");
    const key = await this.key(tenantId, latest.version, tx);
    const iv = randomBytes(IV);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([cipher.update(typeof plaintext === "string" ? Buffer.from(plaintext) : plaintext), cipher.final()]);
    return Buffer.concat([Buffer.from([FORMAT, latest.version]), iv, cipher.getAuthTag(), ct]);
  }

  async decrypt(tenantId: string, blob: Uint8Array, aad: string, tx?: Tx): Promise<Uint8Array> {
    const buf = Buffer.from(blob);
    if (buf.length < 2 + IV + TAG || buf[0] !== FORMAT) throw new Error("Unrecognised ciphertext");
    const key = await this.key(tenantId, buf[1]!, tx);
    const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(2, 2 + IV));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(buf.subarray(2 + IV, 2 + IV + TAG));
    return Buffer.concat([decipher.update(buf.subarray(2 + IV + TAG)), decipher.final()]);
  }

  async decryptString(tenantId: string, blob: Uint8Array, aad: string, tx?: Tx): Promise<string> {
    return Buffer.from(await this.decrypt(tenantId, blob, aad, tx)).toString("utf8");
  }
}

/** Inserts a tenant's first data key. Call inside the tenant's own transaction. */
export async function createTenantDataKey(tx: Tx, kms: KmsAdapter, tenantId: string): Promise<void> {
  await tx.query(`INSERT INTO tenant_data_key (id, tenant_id, key_version, wrapped_key) VALUES ($1,$2,1,$3)`, [
    newId(),
    tenantId,
    Buffer.from(await FieldCipher.newWrappedKey(kms)),
  ]);
}

/**
 * Adds the next data key version for a tenant. New writes use it at once; everything already stored keeps its version byte and still
 * decrypts, so nothing is re-encrypted and nothing stops. The change and its audit row commit together (call inside the tenant's own
 * transaction). The version is one byte in the blob, so a tenant can have at most 255 versions.
 */
export async function rotateTenantDataKey(tx: Tx, kms: KmsAdapter, tenantId: string, actorUserId: string | null, now: Date): Promise<{ from: number; to: number }> {
  const rows = await tx.query(`SELECT max(key_version) AS v FROM tenant_data_key WHERE deleted_at IS NULL`);
  const from = Number(rows[0]?.["v"] ?? 0);
  if (from < 1) throw new Error("Tenant has no data key to rotate");
  if (from >= 255) throw new Error("Tenant already has the maximum number of data key versions");
  const to = from + 1;
  await tx.query(`INSERT INTO tenant_data_key (id, tenant_id, key_version, wrapped_key) VALUES ($1,$2,$3,$4)`, [newId(), tenantId, to, Buffer.from(await FieldCipher.newWrappedKey(kms))]);
  await recordAudit(tx, { tenantId, actorUserId, action: "tenant.data_key_rotated", entity: "tenant_data_key", entityId: tenantId, before: { keyVersion: from }, after: { keyVersion: to }, occurredAt: now });
  return { from, to };
}
