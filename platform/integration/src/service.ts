import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import type { FieldCipher } from "@northgate/platform-tenant";
import { assertHostResolvesPublic, DomainError, forbidden, isPrivateAddress, notFound } from "@northgate/validation";

export { isPrivateAddress };

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const hex = (n: number): string => randomBytes(n).toString("hex");

/** What each scope lets an integration client do. A client has no employee record and no sensitive-field rights, ever. */
export const SCOPE_LABELS: Record<string, string> = {
  "employees:read": "Read employees",
  "employees:write": "Read and change employees",
  "attendance:read": "Read attendance",
  "attendance:write": "Read and change attendance",
  "leave:read": "Read leave",
};

export const SCOPES: Record<string, Array<[string, string]>> = {
  "employees:read": [["employee.read", "tenant"]],
  "employees:write": [["employee.read", "tenant"], ["employee.manage", "tenant"]],
  "attendance:read": [["attendance.read", "tenant"]],
  "attendance:write": [["attendance.read", "tenant"], ["attendance.manage", "tenant"]],
  "leave:read": [["leave.read", "tenant"]],
};

/** Retries after a failed delivery, in seconds: a first attempt, then these five waits, so six tries in all (BRS C13). */
export const RETRY_SECONDS = [60, 300, 1800, 7200, 21600] as const;
const TOKEN_SECONDS = 3600;
const LEASE_SECONDS = 300;

export interface WebhookTransport {
  post(url: string, headers: Record<string, string>, body: string, timeoutMs: number): Promise<{ status: number }>;
}
/** Refuse a https target whose name resolves to a private address (a public-looking name can point inside the network). */
export async function assertPublicResolution(url: string): Promise<void> {
  const u = new URL(url);
  if (u.protocol !== "https:") return; // http is only ever allowed for local development targets
  await assertHostResolvesPublic(u.hostname, "invalid_url", "The webhook URL points at a private or local address.");
}

/** A POST that never follows a redirect (a redirect could point anywhere), with a timeout. The name is resolved and checked first. */
export const fetchTransport: WebhookTransport = {
  async post(url, headers, body, timeoutMs) {
    await assertPublicResolution(url);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: "POST", headers, body, redirect: "manual", signal: ctl.signal });
      await res.arrayBuffer().catch(() => undefined);
      return { status: res.status };
    } finally {
      clearTimeout(timer);
    }
  },
};

export interface IntegrationDeps {
  db: Db;
  clock: Clock;
  cipher: FieldCipher;
  transport?: WebhookTransport;
  /** Allow http and localhost targets: for development and tests only. */
  allowLocalTargets?: boolean;
  /** Audit rows younger than this are left for the next sweep, so a slow transaction is less likely to be missed. */
  lagMs?: number;
}

export interface ClientView {
  id: string;
  name: string;
  clientId: string;
  scopes: string[];
  rateLimitPerMinute: number;
  status: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}
export interface AuthResult {
  principal: Principal;
  clientId: string;
  tenantId: string;
  scopes: string[];
}

const clientInput = z
  .object({ name: z.string().trim().min(1).max(100), scopes: z.array(z.string()).min(1).max(20), rateLimitPerMinute: z.number().int().min(1).max(10000).optional(), expiresAt: z.string().optional() })
  .strict();
const endpointInput = z.object({ name: z.string().trim().min(1).max(100), url: z.string().min(8).max(500), topics: z.array(z.string().max(80)).min(1).max(30) }).strict();
const tokenInput = z.object({ grant_type: z.string(), client_id: z.string().max(200), client_secret: z.string().max(200) }).strict();
const TOPIC = /^(\*|[a-z][a-z_]*(\.([a-z_]+|\*))*)$/;

const uuidFromHex = (h: string): string => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;

/** Is a webhook target one we are willing to call? https only, no credentials in the URL, no private or loopback address. */
export function checkTarget(raw: string, allowLocal: boolean): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw fail(400, "invalid_url", "The webhook URL is not a valid URL.");
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  if (u.username || u.password) throw fail(400, "invalid_url", "The webhook URL cannot carry a user name or password.");
  if (u.protocol !== "https:" && !(allowLocal && local && u.protocol === "http:")) throw fail(400, "invalid_url", "The webhook URL must start with https://.");
  if (!(allowLocal && local)) {
    const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
    const [a, b] = v4 ? [Number(v4[1]), Number(v4[2])] : [-1, -1];
    const privateV4 = v4 !== null && (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127));
    const privateV6 = host.includes(":") && (host === "::1" || host === "::" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith("::ffff:"));
    if (local || privateV4 || privateV6 || host.endsWith(".internal") || host.endsWith(".local") || !host.includes(".") && !host.includes(":")) {
      throw fail(400, "invalid_url", "The webhook URL points at a private or local address.");
    }
  }
  return u;
}

const topicMatches = (patterns: string[], topic: string): boolean =>
  patterns.some((p) => p === "*" || p === topic || (p.endsWith(".*") && topic.startsWith(p.slice(0, -1))));

/**
 * The integration layer (BRS C13): API clients with scoped keys and an OAuth2 client-credentials grant, per-client rate limits and
 * revocation; outbound webhooks signed with HMAC-SHA256, retried with back-off and logged per attempt. Events come from the audit log,
 * which is written in the same transaction as every business change, so a webhook never announces something that did not happen.
 */
export class IntegrationService {
  private readonly windows = new Map<string, { minute: number; count: number }>();
  constructor(private readonly d: IntegrationDeps) {}

  private need(p: Principal, tenantId: string): void {
    if (p.tenantId !== tenantId || !p.grants.some((g) => g.permission === "integration.manage")) throw forbidden();
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Clients and keys
  // -------------------------------------------------------------------------------------------------------------------

  private view(r: Row, tenantId: string): ClientView {
    return {
      id: r["id"], name: r["name"], clientId: `ngk_${tenantId.replace(/-/g, "")}_${r["key_prefix"]}`, scopes: r["scopes"], rateLimitPerMinute: r["rate_limit_per_minute"], status: r["status"],
      expiresAt: r["expires_at"] ? (r["expires_at"] as Date).toISOString() : null, lastUsedAt: r["last_used_at"] ? (r["last_used_at"] as Date).toISOString() : null,
    };
  }

  /** Creates a client. The key is returned once and is not stored: only its hash is. */
  async createClient(tenantId: string, principal: Principal, input: unknown): Promise<ClientView & { key: string; secret: string }> {
    this.need(principal, tenantId);
    const r = clientInput.safeParse(input);
    if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    const v = r.data;
    for (const s of v.scopes) if (!SCOPES[s]) throw fail(400, "unknown_scope", `Unknown scope "${s}". Known scopes: ${Object.keys(SCOPES).join(", ")}.`);
    let expires: Date | null = null;
    if (v.expiresAt !== undefined) {
      expires = new Date(v.expiresAt);
      if (Number.isNaN(expires.getTime()) || expires <= this.d.clock.now()) throw fail(400, "validation_error", "Invalid request: expiresAt must be a date in the future.");
    }
    const prefix = hex(6);
    const secret = hex(32);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const id = newId();
      await tx.query(
        `INSERT INTO api_client (id, tenant_id, name, key_prefix, secret_hash, scopes, rate_limit_per_minute, expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, tenantId, v.name, prefix, sha(secret), [...new Set(v.scopes)], v.rateLimitPerMinute ?? 60, expires, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "api_client.create", entity: "api_client", entityId: id, actorUserId: principal.userId, after: { name: v.name, scopes: v.scopes, prefix }, occurredAt: this.d.clock.now() });
      const row = (await tx.query(`SELECT * FROM api_client WHERE id = $1`, [id]))[0]!;
      const view = this.view(row, tenantId);
      return { ...view, secret, key: `${view.clientId}_${secret}` };
    });
  }

  /** What a key may be allowed to do, in words, for the screen that creates keys. */
  scopes(tenantId: string, principal: Principal): { scopes: Array<{ key: string; label: string; allows: string[] }> } {
    this.need(principal, tenantId);
    return { scopes: Object.keys(SCOPES).map((key) => ({ key, label: SCOPE_LABELS[key] ?? key, allows: [...new Set(SCOPES[key]!.map(([permission]) => permission))] })) };
  }

  async listClients(tenantId: string, principal: Principal): Promise<{ items: ClientView[] }> {
    this.need(principal, tenantId);
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM api_client WHERE deleted_at IS NULL ORDER BY created_at, id`));
    return { items: rows.map((r) => this.view(r, tenantId)) };
  }

  async revokeClient(tenantId: string, principal: Principal, id: string): Promise<ClientView> {
    if (!isUuid(id)) throw notFound("API client");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx.query(`SELECT * FROM api_client WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!c) throw notFound("API client");
      this.need(principal, tenantId);
      if (c["status"] !== "revoked") {
        await tx.query(`UPDATE api_client SET status = 'revoked', revoked_at = now(), revoked_by = $2, updated_by = $2 WHERE id = $1`, [id, principal.userId]);
        await tx.query(`DELETE FROM api_client_token WHERE client_id = $1`, [id]);
        await recordAudit(tx, { tenantId, action: "api_client.revoke", entity: "api_client", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      }
      return this.view((await tx.query(`SELECT * FROM api_client WHERE id = $1`, [id]))[0]!, tenantId);
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Authenticating a request
  // -------------------------------------------------------------------------------------------------------------------

  private principalFor(tenantId: string, clientId: string, scopes: string[]): Principal {
    const grants = new Map<string, { permission: string; scope: string }>();
    for (const s of scopes) for (const [permission, scope] of SCOPES[s] ?? []) grants.set(`${permission}|${scope}`, { permission, scope });
    return { userId: clientId, tenantId, tenantKind: "customer", roles: ["integration_client"], grants: [...grants.values()] as Principal["grants"], fieldRules: [] };
  }

  private rate(clientId: string, limit: number): void {
    const minute = Math.floor(this.d.clock.now().getTime() / 60_000);
    const w = this.windows.get(clientId);
    if (!w || w.minute !== minute) {
      this.windows.set(clientId, { minute, count: 1 });
      if (this.windows.size > 5000) for (const k of [...this.windows.keys()].slice(0, 1000)) this.windows.delete(k);
      return;
    }
    w.count++;
    if (w.count > limit) throw fail(429, "rate_limited", `This client may make ${limit} requests a minute. Try again shortly.`, { retryAfterSeconds: 60 - Math.floor((this.d.clock.now().getTime() % 60_000) / 1000) });
  }

  /**
   * Authenticates an API key (ngk_<tenant>_<prefix>_<secret>) or a token from the OAuth grant (ngt_<tenant>_<token>). Every failure is the
   * same 401, so a caller cannot tell a wrong secret from a revoked or expired client. Applies the client's rate limit.
   */
  async authenticate(raw: string): Promise<AuthResult> {
    const bad = () => fail(401, "invalid_credentials", "The API credentials are not valid.");
    const key = /^ngk_([0-9a-f]{32})_([0-9a-f]{12})_([0-9a-f]{64})$/.exec(raw);
    const token = /^ngt_([0-9a-f]{32})_([0-9a-f]{64})$/.exec(raw);
    const m = key ?? token;
    if (!m) throw bad();
    const tenantId = uuidFromHex(m[1]!);
    const now = this.d.clock.now();
    const found = await this.d.db
      .withTenant(tenantId, async (tx) => {
        if (key) {
          const [c] = await tx.query(`SELECT * FROM api_client WHERE key_prefix = $1 AND deleted_at IS NULL`, [key[2]]);
          if (!c) return null;
          const a = Buffer.from(sha(key[3]!), "hex");
          const b = Buffer.from(c["secret_hash"], "hex");
          return a.length === b.length && timingSafeEqual(a, b) ? c : null;
        }
        const [t] = await tx.query(`SELECT c.* FROM api_client_token t JOIN api_client c ON c.id = t.client_id AND c.tenant_id = t.tenant_id WHERE t.token_hash = $1 AND t.expires_at > $2 AND c.deleted_at IS NULL`, [sha(raw), now]);
        return t ?? null;
      })
      .catch(() => null);
    if (!found || found["status"] !== "active" || (found["expires_at"] && (found["expires_at"] as Date) <= now)) throw bad();
    this.rate(found["id"], found["rate_limit_per_minute"]);
    // last use, at most once a minute
    if (!found["last_used_at"] || now.getTime() - (found["last_used_at"] as Date).getTime() > 60_000) {
      await this.d.db.withTenant(tenantId, (tx) => tx.query(`UPDATE api_client SET last_used_at = $2 WHERE id = $1`, [found["id"], now])).catch(() => undefined);
    }
    return { principal: this.principalFor(tenantId, found["id"], found["scopes"]), clientId: found["id"], tenantId, scopes: found["scopes"] };
  }

  /** OAuth2 client-credentials grant: client_id is the key's public part, client_secret its secret. Gives an hour-long bearer token. */
  async issueToken(input: unknown): Promise<{ access_token: string; token_type: "Bearer"; expires_in: number; scope: string }> {
    const r = tokenInput.safeParse(input);
    if (!r.success) throw fail(400, "invalid_request", "grant_type, client_id and client_secret are required.");
    if (r.data.grant_type !== "client_credentials") throw fail(400, "unsupported_grant_type", "Only client_credentials is supported.");
    const auth = await this.authenticate(`${r.data.client_id}_${r.data.client_secret}`).catch(() => {
      throw fail(401, "invalid_client", "The client credentials are not valid.");
    });
    const token = `ngt_${auth.tenantId.replace(/-/g, "")}_${hex(32)}`;
    const expires = new Date(this.d.clock.now().getTime() + TOKEN_SECONDS * 1000);
    await this.d.db.withTenant(auth.tenantId, async (tx) => {
      await tx.query(`INSERT INTO api_client_token (id, tenant_id, client_id, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5)`, [newId(), auth.tenantId, auth.clientId, sha(token), expires]);
      await tx.query(`DELETE FROM api_client_token WHERE expires_at < $1`, [this.d.clock.now()]);
    });
    return { access_token: token, token_type: "Bearer", expires_in: TOKEN_SECONDS, scope: auth.scopes.join(" ") };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Webhook endpoints
  // -------------------------------------------------------------------------------------------------------------------

  /** Creates an endpoint. Its signing secret is returned once. */
  async createEndpoint(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string; secret: string }> {
    this.need(principal, tenantId);
    const r = endpointInput.safeParse(input);
    if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    const v = r.data;
    checkTarget(v.url, this.d.allowLocalTargets ?? false);
    for (const t of v.topics) if (!TOPIC.test(t)) throw fail(400, "invalid_topic", `"${t}" is not a topic. Use an audit action like employee.create, a prefix like employee.*, or *.`);
    const secret = `whsec_${hex(32)}`;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const id = newId();
      const sealed = await this.d.cipher.encrypt(tenantId, secret, `webhook_endpoint.secret_enc.${id}`, tx);
      await tx.query(`INSERT INTO webhook_endpoint (id, tenant_id, name, url, secret_enc, topics, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, tenantId, v.name, v.url, sealed, [...new Set(v.topics)], principal.userId]);
      // events from now on, never a replay of history
      await tx.query(`INSERT INTO webhook_cursor (tenant_id, last_occurred_at, last_audit_id) SELECT $1, now(), '00000000-0000-0000-0000-000000000000' WHERE NOT EXISTS (SELECT 1 FROM webhook_cursor)`, [tenantId]);
      await recordAudit(tx, { tenantId, action: "webhook_endpoint.create", entity: "webhook_endpoint", entityId: id, actorUserId: principal.userId, after: { name: v.name, url: v.url, topics: v.topics }, occurredAt: this.d.clock.now() });
      return { id, secret };
    });
  }

  async listEndpoints(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId);
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT id, name, url, topics, active FROM webhook_endpoint WHERE deleted_at IS NULL ORDER BY created_at, id`));
    return { items: rows.map((r) => ({ id: r["id"], name: r["name"], url: r["url"], topics: r["topics"], active: r["active"] })) };
  }

  async setEndpointActive(tenantId: string, principal: Principal, id: string, active: unknown): Promise<{ id: string; active: boolean }> {
    if (!isUuid(id)) throw notFound("Webhook endpoint");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id FROM webhook_endpoint WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!e) throw notFound("Webhook endpoint");
      this.need(principal, tenantId);
      if (typeof active !== "boolean") throw fail(400, "validation_error", "Invalid request: active must be true or false.");
      await tx.query(`UPDATE webhook_endpoint SET active = $2, updated_by = $3 WHERE id = $1`, [id, active, principal.userId]);
      await recordAudit(tx, { tenantId, action: "webhook_endpoint.active", entity: "webhook_endpoint", entityId: id, actorUserId: principal.userId, after: { active }, occurredAt: this.d.clock.now() });
      return { id, active };
    });
  }

  async deleteEndpoint(tenantId: string, principal: Principal, id: string): Promise<{ id: string }> {
    if (!isUuid(id)) throw notFound("Webhook endpoint");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id FROM webhook_endpoint WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!e) throw notFound("Webhook endpoint");
      this.need(principal, tenantId);
      await tx.query(`UPDATE webhook_endpoint SET deleted_at = now(), active = false, updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await tx.query(`UPDATE webhook_delivery SET status = 'failed', next_attempt_at = NULL, last_error = 'endpoint deleted' WHERE endpoint_id = $1 AND status = 'pending'`, [id]);
      await recordAudit(tx, { tenantId, action: "webhook_endpoint.delete", entity: "webhook_endpoint", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listDeliveries(tenantId: string, principal: Principal, o: { endpointId?: unknown; status?: unknown }): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId);
    if (o.endpointId !== undefined && !isUuid(o.endpointId)) throw fail(400, "validation_error", "endpointId must be an id.");
    if (o.status !== undefined && !["pending", "delivered", "failed"].includes(String(o.status))) throw fail(400, "validation_error", "Unknown status.");
    const rows = await this.d.db.withTenant(tenantId, async (tx) => {
      const ds = await tx.query(`SELECT * FROM webhook_delivery WHERE ($1::uuid IS NULL OR endpoint_id = $1) AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC, id LIMIT 200`, [o.endpointId ?? null, o.status ?? null]);
      const ids = ds.map((x) => x["id"]);
      const attempts = ids.length === 0 ? [] : await tx.query(`SELECT * FROM webhook_attempt WHERE delivery_id = ANY($1::uuid[]) ORDER BY delivery_id, attempt`, [ids]);
      return ds.map((x) => ({ d: x, a: attempts.filter((y) => y["delivery_id"] === x["id"]) }));
    });
    return {
      items: rows.map(({ d, a }) => ({
        id: d["id"], endpointId: d["endpoint_id"], eventId: d["event_id"], topic: d["topic"], status: d["status"], attempts: d["attempts"], nextAttemptAt: d["next_attempt_at"] ? (d["next_attempt_at"] as Date).toISOString() : null,
        lastStatus: d["last_status"], lastError: d["last_error"], deliveredAt: d["delivered_at"] ? (d["delivered_at"] as Date).toISOString() : null,
        log: a.map((y) => ({ attempt: y["attempt"], httpStatus: y["http_status"], error: y["error"], durationMs: y["duration_ms"], at: (y["attempted_at"] as Date).toISOString() })),
      })),
    };
  }

  /** Puts a failed delivery back in the queue, to be tried now. */
  async redeliver(tenantId: string, principal: Principal, id: string): Promise<{ id: string; status: string }> {
    if (!isUuid(id)) throw notFound("Delivery");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [x] = await tx.query(`SELECT d.id, d.status, e.active FROM webhook_delivery d JOIN webhook_endpoint e ON e.id = d.endpoint_id AND e.deleted_at IS NULL WHERE d.id = $1 FOR UPDATE OF d`, [id]);
      if (!x) throw notFound("Delivery");
      this.need(principal, tenantId);
      if (x["status"] !== "failed") throw fail(409, "not_failed", `Only a failed delivery can be sent again; this one is ${x["status"]}.`);
      if (!x["active"]) throw fail(409, "endpoint_inactive", "The endpoint is switched off.");
      await tx.query(`UPDATE webhook_delivery SET status = 'pending', next_attempt_at = $2, attempts = 0, last_error = NULL WHERE id = $1`, [id, this.d.clock.now()]);
      await recordAudit(tx, { tenantId, action: "webhook_delivery.redeliver", entity: "webhook_delivery", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return { id, status: "pending" };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Turning events into deliveries, and delivering
  // -------------------------------------------------------------------------------------------------------------------

  async sweepAll(): Promise<{ tenants: number; queued: number; delivered: number; failed: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const total = { tenants: 0, queued: 0, delivered: 0, failed: 0 };
    const problems: string[] = [];
    for (const t of tenants) {
      try {
        const active = await this.d.db.withTenant(t["id"], (tx) => tx.query(`SELECT 1 FROM webhook_endpoint WHERE active AND deleted_at IS NULL LIMIT 1`));
        if (active.length === 0) continue;
        const r = await this.sweep(t["id"]);
        total.tenants++;
        total.queued += r.queued;
        total.delivered += r.delivered;
        total.failed += r.failed;
      } catch (e) {
        problems.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (problems.length > 0) throw new Error(`webhook sweep had ${problems.length} problem(s): ${problems.slice(0, 5).join("; ")}`);
    return total;
  }

  /** One tenant: queue deliveries for new audit events, then send what is due. */
  async sweep(tenantId: string): Promise<{ queued: number; delivered: number; failed: number }> {
    const queued = await this.queueEvents(tenantId);
    const sent = await this.deliverDue(tenantId);
    return { queued, ...sent };
  }

  async queueEvents(tenantId: string): Promise<number> {
    const lag = this.d.lagMs ?? 2000;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx.query(`SELECT * FROM webhook_cursor FOR UPDATE`);
      if (!cur) return 0;
      const endpoints = await tx.query(`SELECT id, topics FROM webhook_endpoint WHERE active AND deleted_at IS NULL`);
      const events = await tx.query(
        `SELECT id, action, entity, entity_id, occurred_at, created_at FROM audit_log WHERE (created_at, id) > ($1::timestamptz, $2::uuid) AND created_at <= now() - ($3 || ' milliseconds')::interval ORDER BY created_at, id LIMIT 500`,
        [cur["last_occurred_at"], cur["last_audit_id"], String(lag)],
      );
      let queued = 0;
      for (const ev of events) {
        for (const ep of endpoints) {
          if (!topicMatches(ep["topics"], ev["action"])) continue;
          const payload = { id: ev["id"], type: ev["action"], occurredAt: (ev["occurred_at"] as Date).toISOString(), tenantId, entity: ev["entity"], entityId: ev["entity_id"] };
          const res = await tx.query(
            `INSERT INTO webhook_delivery (id, tenant_id, endpoint_id, event_id, topic, payload, next_attempt_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (endpoint_id, event_id) DO NOTHING RETURNING id`,
            [newId(), tenantId, ep["id"], ev["id"], ev["action"], JSON.stringify(payload), this.d.clock.now()],
          );
          queued += res.length;
        }
      }
      const last = events[events.length - 1];
      if (last) await tx.query(`UPDATE webhook_cursor SET last_occurred_at = $1, last_audit_id = $2, updated_at = now() WHERE tenant_id = $3`, [last["created_at"], last["id"], tenantId]);
      return queued;
    });
  }

  async deliverDue(tenantId: string): Promise<{ delivered: number; failed: number }> {
    const now = this.d.clock.now();
    // claim: a short lease, so two sweeps never send the same delivery at once
    const claimed = await this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `SELECT d.*, e.url, e.secret_enc, e.active FROM webhook_delivery d JOIN webhook_endpoint e ON e.id = d.endpoint_id
          WHERE d.status = 'pending' AND d.next_attempt_at <= $1 ORDER BY d.next_attempt_at, d.id LIMIT 50 FOR UPDATE OF d SKIP LOCKED`,
        [now],
      );
      const out: Array<{ row: Row; secret: string }> = [];
      for (const r of rows) {
        if (!r["active"]) {
          await tx.query(`UPDATE webhook_delivery SET status = 'failed', next_attempt_at = NULL, last_error = 'endpoint switched off' WHERE id = $1`, [r["id"]]);
          continue;
        }
        const secret = await this.d.cipher.decryptString(tenantId, r["secret_enc"], `webhook_endpoint.secret_enc.${r["endpoint_id"]}`, tx);
        await tx.query(`UPDATE webhook_delivery SET next_attempt_at = $2 WHERE id = $1`, [r["id"], new Date(now.getTime() + LEASE_SECONDS * 1000)]);
        out.push({ row: r, secret });
      }
      return out;
    });
    const transport = this.d.transport ?? fetchTransport;
    let delivered = 0;
    let failed = 0;
    for (const { row, secret } of claimed) {
      const body = JSON.stringify(row["payload"]);
      const t = Math.floor(now.getTime() / 1000);
      const signature = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
      const started = Date.now();
      let status: number | null = null;
      let error: string | null = null;
      try {
        checkTarget(row["url"], this.d.allowLocalTargets ?? false);
        const res = await transport.post(row["url"], {
          "content-type": "application/json", "user-agent": "Northgate-Webhooks/1", "northgate-event": row["topic"], "northgate-delivery": row["id"], "northgate-signature": `t=${t},v1=${signature}`,
        }, body, 10_000);
        status = res.status;
        if (status < 200 || status > 299) error = `the endpoint answered ${status}`;
      } catch (e) {
        error = e instanceof Error ? e.message.slice(0, 300) : "delivery failed";
      }
      const ms = Date.now() - started;
      const attempt = (row["attempts"] as number) + 1;
      const ok = error === null;
      // a 4xx other than "slow down" will not get better by trying again; a 5xx, a timeout and a network error might
      const permanent = status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
      const wait = RETRY_SECONDS[attempt - 1];
      const giveUp = !ok && (permanent || wait === undefined);
      await this.d.db.withTenant(tenantId, async (tx) => {
        await tx.query(`INSERT INTO webhook_attempt (id, tenant_id, delivery_id, attempt, http_status, error, duration_ms, attempted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [newId(), tenantId, row["id"], attempt, status, error, ms, this.d.clock.now()]);
        await tx.query(
          `UPDATE webhook_delivery SET attempts = $2, last_status = $3, last_error = $4, status = $5, next_attempt_at = $6, delivered_at = $7 WHERE id = $1`,
          [row["id"], attempt, status, error, ok ? "delivered" : giveUp ? "failed" : "pending", ok || giveUp ? null : new Date(now.getTime() + (wait ?? 0) * 1000), ok ? this.d.clock.now() : null],
        );
      });
      if (ok) delivered++;
      else if (giveUp) failed++;
    }
    return { delivered, failed };
  }
}

export type { Tx };
