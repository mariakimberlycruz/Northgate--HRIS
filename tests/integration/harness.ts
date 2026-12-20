import { randomBytes } from "node:crypto";
import pg from "pg";
import * as OTPAuth from "otpauth";
import { SignJWT } from "jose";
import type { INestApplication } from "@nestjs/common";
import type { WebhookTransport } from "@northgate/platform-integration";
import { buildServices, createApp, type HttpOptions, type Services } from "../../apps/api/src/compose";
import type { ActiveSeatCounter } from "@northgate/platform-tenant";
import type { SsoConfig } from "@northgate/platform-identity";
import type { StorageAdapter } from "@northgate/platform-adapters";
import { FakeEmail, FakeScanner, FakeStorage } from "./fakes";

/** No API answer may carry an activation token or link: they go to the person by e-mail and nowhere else. */
function expect_noLink(body: unknown): void {
  const text = JSON.stringify(body ?? {});
  if (/inviteToken|ownerInviteToken|activationToken|resetToken|#\/activate|[?&]token=/i.test(text)) throw new Error(`an API response carried an activation token or link: ${text.slice(0, 120)}`);
}

export const TEST_DB = "northgate_test";
// Same fake passwords as docker-compose: roles are cluster-wide, so tests must not change them.
export const APP_PW = "northgate_app_dev";
export const PLATFORM_PW = "northgate_platform_dev";
export const WORKER_PW = "northgate_worker_dev";
export const PASSWORD = "Correct-Horse-9";

const adminBase = new URL(process.env["TEST_PG_ADMIN_URL"] ?? "postgres://northgate:northgate_dev@localhost:5432/postgres");

export function urlFor(user: string, password: string, db: string): string {
  const u = new URL(adminBase.toString());
  u.username = user;
  u.password = password;
  u.pathname = `/${db}`;
  return u.toString();
}

export const testUrls = {
  adminMaintenance: urlFor(decodeURIComponent(adminBase.username), decodeURIComponent(adminBase.password), "postgres"),
  admin: urlFor(decodeURIComponent(adminBase.username), decodeURIComponent(adminBase.password), TEST_DB),
  app: urlFor("northgate_app", APP_PW, TEST_DB),
  platform: urlFor("northgate_platform", PLATFORM_PW, TEST_DB),
  worker: urlFor("northgate_worker", WORKER_PW, TEST_DB),
};

export class FakeClock {
  private t = Date.now();
  now(): Date {
    return new Date(this.t);
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

export interface Creds {
  email: string;
  password: string;
}
export interface TestTenant {
  tenantId: string;
  slug: string;
  owner: Creds & { userId?: string };
}
export interface TestUser extends Creds {
  userId: string;
}
export interface Resp<T = any> {
  status: number;
  body: T;
}

let counter = 0;
const uniq = () => `${Date.now().toString(36)}${(counter++).toString(36)}${randomBytes(2).toString("hex")}`;

export interface TestContext {
  services: Services;
  /** In-memory object store and virus scanner behind the documents service. */
  storage: FakeStorage;
  scanner: FakeScanner;
  /** The mail server behind invitations and password resets: the only place their links appear. */
  email: FakeEmail;
  app: INestApplication;
  clock: FakeClock;
  jwtSecret: string;
  baseUrl: string;
  admin: pg.Pool;
  http(method: string, path: string, opts?: { body?: unknown; token?: string }): Promise<Resp>;
  platformToken(): Promise<string>;
  newTenant(label: string, opts?: { seatLimit?: number }): Promise<TestTenant>;
  addUser(tenant: TestTenant, roleKey: string): Promise<TestUser>;
  /** Log in; for MFA-privileged users this enrolls on first use and supplies a TOTP afterwards. */
  signIn(tenant: Pick<TestTenant, "slug">, creds: Creds): Promise<{ accessToken: string; refreshToken?: string; scope: string }>;
  rawLogin(slug: string, creds: Creds, extra?: Record<string, unknown>): Promise<Resp>;
  totpCode(creds: Creds, slug: string, stepsAhead?: number): string;
  totpOf(secret: string, stepsAhead?: number): string;
  secretFor(slug: string, email: string): string | undefined;
  signRawToken(claims: Record<string, unknown>): Promise<string>;
  openApi(): any;
  close(): Promise<void>;
}

export async function createTestContext(opts: { seatCounter?: ActiveSeatCounter; webhookTransport?: WebhookTransport; http?: HttpOptions; storage?: StorageAdapter; noEmail?: boolean; sso?: SsoConfig; clientRuleSignoff?: boolean } = {}): Promise<TestContext> {
  const clock = new FakeClock();
  // a live store (Azurite, SeaweedFS) may stand in for the fake in a test that says so; ctx.storage is then that store
  const storage = (opts.storage as FakeStorage | undefined) ?? new FakeStorage();
  const scanner = new FakeScanner();
  const email = new FakeEmail();
  const jwtSecret = randomBytes(48).toString("base64url");
  const services = buildServices({
    appUrl: testUrls.app,
    platformUrl: testUrls.platform,
    workerUrl: testUrls.worker,
    storage,
    scanner,
    invitationMail: opts.noEmail ? null : email,
    webBaseUrl: "http://web.test",
    jwtSecret,
    kmsMasterKey: randomBytes(32),
    clock,
    ...(opts.seatCounter ? { seatCounter: opts.seatCounter } : {}),
    ...(opts.webhookTransport ? { webhookTransport: opts.webhookTransport } : {}),
    allowLocalWebhookTargets: true,
    webhookLagMs: 0,
    ...(opts.sso ? { sso: opts.sso } : {}),
    clientRuleSignoff: opts.clientRuleSignoff ?? false,
  });
  const app = await createApp(services, opts.http ?? {});
  await app.listen(0, "127.0.0.1");
  const port = (app.getHttpServer().address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const admin = new pg.Pool({ connectionString: testUrls.admin, max: 2 });
  const secrets = new Map<string, string>();
  const key = (slug: string, email: string) => `${slug}|${email.toLowerCase()}`;

  const http: TestContext["http"] = async (method, path, o = {}) => {
    const res = await fetch(baseUrl + path, {
      method,
      headers: {
        ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      },
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      /* keep text */
    }
    return { status: res.status, body };
  };

  const totp = (secret: string, stepsAhead = 0) =>
    new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30 }).generate({
      timestamp: clock.now().getTime() + stepsAhead * 30_000,
    });

  const ctx: TestContext = {
    services,
    storage,
    scanner,
    email,
    app,
    clock,
    jwtSecret,
    baseUrl,
    admin,
    http,
    totpOf: (secret, stepsAhead = 0) => totp(secret, stepsAhead),
    totpCode: (creds, slug, stepsAhead = 0) => totp(secrets.get(key(slug, creds.email))!, stepsAhead),
    secretFor: (slug, email) => secrets.get(key(slug, email)),

    async rawLogin(slug, creds, extra = {}) {
      return http("POST", "/v1/auth/login", { body: { tenantSlug: slug, email: creds.email, password: creds.password, ...extra } });
    },

    async signIn(tenant, creds) {
      const known = secrets.get(key(tenant.slug, creds.email));
      if (known) clock.advance(30_000); // a fresh TOTP step, so replay protection does not trip
      let res = await ctx.rawLogin(tenant.slug, creds, known ? { totpCode: totp(known) } : {});
      if (res.status !== 200) throw new Error(`login failed ${res.status} ${JSON.stringify(res.body)}`);
      if (res.body.scope === "mfa_enrollment") {
        const enroll = await http("POST", "/v1/auth/mfa/enroll", { token: res.body.accessToken });
        if (enroll.status !== 200) throw new Error(`enroll failed ${enroll.status} ${JSON.stringify(enroll.body)}`);
        secrets.set(key(tenant.slug, creds.email), enroll.body.secret);
        res = await http("POST", "/v1/auth/mfa/verify", {
          token: res.body.accessToken,
          body: { code: totp(enroll.body.secret) },
        });
        if (res.status !== 200) throw new Error(`verify failed ${res.status} ${JSON.stringify(res.body)}`);
      }
      return res.body;
    },

    async newTenant(label, o = {}) {
      const slug = `${label}-${uniq()}`;
      const ownerEmail = `owner@${slug}.test`;
      const admin1 = await ctx.platformToken();
      const created = await http("POST", "/v1/platform/tenants", {
        token: admin1,
        body: { name: `Tenant ${slug}`, slug, seatLimit: o.seatLimit ?? 10, ownerEmail, ownerName: "Owner" },
      });
      if (created.status !== 201) throw new Error(`create tenant failed ${created.status} ${JSON.stringify(created.body)}`);
      expect_noLink(created.body);
      const act = await http("POST", "/v1/auth/activate", {
        body: { tenantSlug: slug, token: email.tokenFor(ownerEmail), password: PASSWORD },
      });
      if (act.status !== 204) throw new Error(`activate failed ${act.status} ${JSON.stringify(act.body)}`);
      return { tenantId: created.body.tenantId, slug, owner: { email: ownerEmail, password: PASSWORD } };
    },

    async addUser(tenant, roleKey) {
      const address = `${roleKey}.${uniq()}@${tenant.slug}.test`;
      const owner = await ctx.signIn(tenant, tenant.owner);
      const created = await http("POST", "/v1/users", {
        token: owner.accessToken,
        body: { email: address, displayName: `${roleKey} user`, roleKeys: [roleKey] },
      });
      if (created.status !== 201) throw new Error(`add user failed ${created.status} ${JSON.stringify(created.body)}`);
      expect_noLink(created.body);
      const act = await http("POST", "/v1/auth/activate", {
        body: { tenantSlug: tenant.slug, token: email.tokenFor(address), password: PASSWORD },
      });
      if (act.status !== 204) throw new Error(`activate failed ${act.status} ${JSON.stringify(act.body)}`);
      return { email: address, password: PASSWORD, userId: created.body.userId };
    },

    async platformToken() {
      if (!platform) {
        const slug = `platform-${uniq()}`;
        const email = `root@${slug}.test`;
        const { inviteToken } = await services.provisioning.bootstrapPlatform({ slug, adminEmail: email, adminName: "Root" });
        await services.auth.activate({ tenantSlug: slug, token: inviteToken, password: PASSWORD });
        platform = { slug, creds: { email, password: PASSWORD } };
      }
      return (await ctx.signIn(platform, platform.creds)).accessToken;
    },

    async signRawToken(claims) {
      return new SignJWT(claims)
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer("northgate-hris")
        .setAudience("northgate-api")
        .setIssuedAt(Math.floor(clock.now().getTime() / 1000))
        .setExpirationTime(Math.floor(clock.now().getTime() / 1000) + 600)
        .sign(new TextEncoder().encode(jwtSecret));
    },

    openApi: () => services.openApi(app),

    async close() {
      await app.close();
      await admin.end();
      await services.close();
    },
  };
  let platform: { slug: string; creds: Creds } | undefined;
  return ctx;
}
