import { createEmail, type EmailAdapter, type EmailMessage } from "@northgate/platform-adapters";
import { newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { assertHostResolvesPublic, DomainError, forbidden } from "@northgate/validation";
import { z } from "zod";

// A company's own mail server (D188). The owner (tenant.manage) sets host, port, security, login and sender; the password is encrypted
// with the company's data key, never returned, and kept when a save leaves it out. `mailFor` gives the sending code (notifications,
// invitations) the company's server when one is set and switched on, otherwise null so the caller uses the system's server.
// Like webhooks (checkTarget), private and local hosts are refused unless the deployment allows them (development, for Mailpit), and only
// the usual mail ports are accepted, so the setting cannot be used to reach other machines on the internal network.

const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const ADDRESS = /^[^\s@<>,;"'()[\]\\]+@[^\s@<>,;"'()[\]\\]+\.[^\s@<>,;"'()[\]\\]+$/;
const MAIL_PORTS = new Set([25, 465, 587, 2525]);

/** The structural part of the field cipher this needs (the tenant package is not a dependency of this one). */
export interface MailCipher {
  encrypt(tenantId: string, plaintext: string | Uint8Array, aad: string, tx?: Tx): Promise<Uint8Array>;
  decryptString(tenantId: string, blob: Uint8Array, aad: string, tx?: Tx): Promise<string>;
}

export interface MailSettingsDeps {
  db: Db;
  clock: Clock;
  cipher: MailCipher | null;
  /** Development only: allow localhost / private hosts and any port (Mailpit). */
  allowLocalHosts?: boolean;
  /** Tests: build the adapter differently (a fake transport). */
  makeAdapter?: (o: { host: string; port: number; security: "ssl" | "starttls" | "none"; user?: string; pass?: string; from: string }) => EmailAdapter;
}

export interface MailSettingsView {
  configured: boolean;
  enabled: boolean;
  host: string;
  port: number;
  security: "ssl" | "starttls" | "none";
  username: string | null;
  hasPassword: boolean;
  fromAddress: string;
  fromName: string | null;
  lastTest: { at: string; ok: boolean; error: string | null } | null;
  updatedAt: string | null;
}

const input = z
  .object({
    enabled: z.boolean(),
    host: z.string().trim().toLowerCase().regex(/^[a-z0-9.-]{1,253}$/, "Use a host name like smtp.office365.com"),
    port: z.number().int().min(1).max(65535),
    security: z.enum(["ssl", "starttls", "none"]),
    username: z.string().trim().max(254).nullable().optional(),
    // omitted = keep the stored password; "" = remove it
    password: z.string().max(500).optional(),
    fromAddress: z.string().trim().max(254).regex(ADDRESS, "Use one plain e-mail address"),
    fromName: z.string().trim().max(100).nullable().optional(),
  })
  .strict();
const testInput = z.object({ to: z.string().trim().max(254).regex(ADDRESS, "Use one plain e-mail address") }).strict();

/** Name-only check of a mail host (no DNS lookup), the same rules webhooks use for their target. */
export function checkMailHost(host: string, port: number, security: string, allowLocal: boolean): void {
  const local = host === "localhost" || host.endsWith(".localhost");
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  const [a, b] = v4 ? [Number(v4[1]), Number(v4[2])] : [-1, -1];
  const privateV4 = v4 !== null && (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127));
  const internalName = host.endsWith(".internal") || host.endsWith(".local") || !host.includes(".");
  if (allowLocal) return;
  if (local || privateV4 || internalName) throw fail(400, "invalid_mail_host", "The mail server must be a public host name, like smtp.office365.com or smtp.gmail.com.");
  if (!MAIL_PORTS.has(port)) throw fail(400, "invalid_mail_port", "Use a mail port: 587 (STARTTLS, most common), 465 (SSL), 25 or 2525.");
  if (security === "none") throw fail(400, "insecure_mail", "A mail server on the internet must use SSL or STARTTLS, so the password is never sent in the clear.");
}

export class MailSettingsService {
  private readonly cache = new Map<string, { version: number; adapter: EmailAdapter }>();

  constructor(private readonly d: MailSettingsDeps) {}

  private need(p: Principal, tenantId: string, write: boolean) {
    const ok = p.tenantId === tenantId && (write ? ["tenant.manage"] : ["tenant.manage", "tenant.read"]).some((x) => authorize(p, x, { tenantId }).allowed);
    if (!ok) throw forbidden();
  }

  async get(tenantId: string, principal: Principal): Promise<MailSettingsView> {
    this.need(principal, tenantId, false);
    return this.d.db.withTenant(tenantId, async (tx) => view((await tx.query(`SELECT * FROM tenant_mail_settings WHERE deleted_at IS NULL LIMIT 1`))[0]));
  }

  async update(tenantId: string, principal: Principal, body: unknown): Promise<MailSettingsView> {
    this.need(principal, tenantId, true);
    const v = parse(input, body);
    checkMailHost(v.host, v.port, v.security, this.d.allowLocalHosts ?? false);
    if (!this.d.cipher) throw fail(503, "unavailable", "Mail settings cannot be saved on this service.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx.query(`SELECT * FROM tenant_mail_settings WHERE deleted_at IS NULL LIMIT 1 FOR UPDATE`);
      const id: string = cur?.["id"] ?? newId();
      let passwordEnc: Uint8Array | null = cur?.["password_enc"] ?? null;
      if (v.password !== undefined) passwordEnc = v.password === "" ? null : await this.d.cipher!.encrypt(tenantId, v.password, `tenant_mail_settings.password_enc.${id}`, tx);
      const user = v.username ? v.username : null;
      if (v.enabled && user && !passwordEnc) throw fail(400, "password_required", "Enter the password for this mail account.");
      const args = [id, tenantId, v.enabled, v.host, v.port, v.security, user, passwordEnc ? Buffer.from(passwordEnc) : null, v.fromAddress, v.fromName || null, principal.userId];
      if (cur) {
        await tx.query(
          `UPDATE tenant_mail_settings SET enabled = $3, host = $4, port = $5, security = $6, username = $7, password_enc = $8, from_address = $9, from_name = $10, updated_by = $11,
                  version = version + 1, last_test_at = NULL, last_test_ok = NULL, last_test_error = NULL WHERE id = $1 AND tenant_id = $2`,
          args,
        );
      } else {
        await tx.query(
          `INSERT INTO tenant_mail_settings (id, tenant_id, enabled, host, port, security, username, password_enc, from_address, from_name, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          args,
        );
      }
      // the audit names what changed, never the password
      await recordAudit(tx, {
        tenantId, action: "mail_settings.update", entity: "tenant_mail_settings", entityId: id, actorUserId: principal.userId,
        after: { enabled: v.enabled, host: v.host, port: v.port, security: v.security, username: user, fromAddress: v.fromAddress, passwordChanged: v.password !== undefined }, occurredAt: this.d.clock.now(),
      });
      this.cache.delete(tenantId);
      return view((await tx.query(`SELECT * FROM tenant_mail_settings WHERE id = $1`, [id]))[0]);
    });
  }

  /** Sends one short message through the saved settings (switched on or not), and records whether it worked. */
  async test(tenantId: string, principal: Principal, body: unknown): Promise<{ ok: boolean; error: string | null }> {
    this.need(principal, tenantId, true);
    const v = parse(testInput, body);
    const adapter = await this.adapter(tenantId, true);
    if (!adapter) throw fail(409, "not_configured", "Save the mail server settings first.");
    let error: string | null = null;
    try {
      await this.assertPublic(adapter.host);
      await adapter.adapter.send({ to: v.to, subject: "Northgate HRIS: test e-mail", text: "This is a test from Northgate HRIS. Your company's mail server settings work.", ...(adapter.fromName ? { fromName: adapter.fromName } : {}) });
    } catch (e) {
      // the server's answer, without anything that could be the password
      error = (e instanceof Error ? e.message : String(e)).replace(/(pass(word)?|auth)[^\s]*\s*[:=]\s*\S+/gi, "$1=…").slice(0, 300);
    }
    await this.d.db.withTenant(tenantId, async (tx) => {
      await tx.query(`UPDATE tenant_mail_settings SET last_test_at = $1, last_test_ok = $2, last_test_error = $3 WHERE deleted_at IS NULL`, [this.d.clock.now(), error === null, error]);
      await recordAudit(tx, { tenantId, action: "mail_settings.test", entity: "tenant_mail_settings", entityId: tenantId, actorUserId: principal.userId, after: { ok: error === null }, occurredAt: this.d.clock.now() });
    });
    return { ok: error === null, error };
  }

  /**
   * The company's own mail sender when its settings are switched on, else null (the caller then uses the system's server). The sender
   * name is the company's chosen one when set. Cached per company and settings version.
   */
  async mailFor(tenantId: string): Promise<{ send(m: EmailMessage): Promise<void> } | null> {
    const a = await this.adapter(tenantId, false);
    if (!a) return null;
    return { send: async (m) => { await this.assertPublic(a.host); return a.adapter.send({ ...m, ...(a.fromName ? { fromName: a.fromName } : {}) }); } };
  }

  /** The name is resolved at every send: a public-looking mail host can be made to point at an address inside the network. */
  private async assertPublic(host: string): Promise<void> {
    if (this.d.allowLocalHosts) return;
    await assertHostResolvesPublic(host, "invalid_mail_host", "The mail server's name points at a private or local address.");
  }

  private async adapter(tenantId: string, evenIfOff: boolean): Promise<{ adapter: EmailAdapter; fromName: string | null; host: string } | null> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(`SELECT * FROM tenant_mail_settings WHERE deleted_at IS NULL LIMIT 1`);
      if (!r || (!r["enabled"] && !evenIfOff)) return null;
      // a stored setting is checked again before use, in case the deployment no longer allows local hosts
      checkMailHost(r["host"], r["port"], r["security"], this.d.allowLocalHosts ?? false);
      const hit = this.cache.get(tenantId);
      if (hit && hit.version === r["version"]) return { adapter: hit.adapter, fromName: r["from_name"] ?? null, host: r["host"] as string };
      let pass: string | undefined;
      if (r["password_enc"]) {
        if (!this.d.cipher) throw new Error("This service cannot read the company's mail password.");
        // the company's mail password, decrypted only to hand to its own mail server (reviewed in tests/security/sensitive-decrypt.test.ts)
        pass = await this.d.cipher.decryptString(tenantId, r["password_enc"] as Uint8Array, `tenant_mail_settings.password_enc.${r["id"]}`, tx);
      }
      const o = { host: r["host"] as string, port: r["port"] as number, security: r["security"] as "ssl" | "starttls" | "none", ...(r["username"] ? { user: r["username"] as string } : {}), ...(pass !== undefined ? { pass } : {}), from: r["from_address"] as string };
      const adapter = this.d.makeAdapter ? this.d.makeAdapter(o) : createEmail("smtp", { from: o.from, smtp: o });
      this.cache.set(tenantId, { version: r["version"], adapter });
      return { adapter, fromName: r["from_name"] ?? null, host: r["host"] as string };
    });
  }

}

function view(r: Record<string, any> | undefined): MailSettingsView {
  if (!r) return { configured: false, enabled: false, host: "", port: 587, security: "starttls", username: null, hasPassword: false, fromAddress: "", fromName: null, lastTest: null, updatedAt: null };
  return {
    configured: true, enabled: r["enabled"], host: r["host"], port: r["port"], security: r["security"], username: r["username"] ?? null, hasPassword: Boolean(r["password_enc"]),
    fromAddress: r["from_address"], fromName: r["from_name"] ?? null,
    lastTest: r["last_test_at"] ? { at: (r["last_test_at"] as Date).toISOString(), ok: Boolean(r["last_test_ok"]), error: r["last_test_error"] ?? null } : null,
    updatedAt: r["updated_at"] ? (r["updated_at"] as Date).toISOString() : null,
  };
}

function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new DomainError(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`, r.error.issues);
  return r.data;
}
