import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServices, type Services } from "../../apps/api/src/compose";
import { DEMO_PLATFORM_SLUG, DEMO_SLUG, DemoCleanupRefused, assertLocalDatabase, cleanupDemo, isPrivateAddress, loadPackManifest, seedDemo, type DemoSummary } from "../../apps/api/src/demo";
import { fingerprint, lockDemoPayroll, lockedRuns, prepareDatabase } from "./demo-helpers";
import { FakeScanner, FakeStorage } from "./fakes";
import { APP_PW, FakeClock, PASSWORD, PLATFORM_PW, WORKER_PW, testUrls, urlFor } from "./harness";

// D166 safeguards: the demo cleanup bypasses the database guards, so it must refuse anything that is not plainly the demo, fail loudly, change
// nothing, and never leave the bypass on. Every refusal below is checked by comparing the row counts of EVERY table before and after. Fake data only.
const adminUrl = new URL(testUrls.adminMaintenance);
const ADMIN_USER = decodeURIComponent(adminUrl.username);
const ADMIN_PW = decodeURIComponent(adminUrl.password);
const DB = `northgate_democlean_${randomBytes(4).toString("hex")}`;
const ADMIN_URL = urlFor(ADMIN_USER, ADMIN_PW, DB);
const store = new FakeStorage();
let maint: pg.Client;
let admin: pg.Pool;
let s: Services;
let demoSummary: DemoSummary; // the summary of the demo as last seeded
const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;

/** Row counts of every table in the database: the proof that a refused cleanup changed nothing. */
const census = async (): Promise<Record<string, number>> => {
  const tables = (await q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).map((r) => r.table_name as string);
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = (await q(`SELECT count(*)::int AS n FROM "${t}"`))[0].n;
  return out;
};
/** Changes a column the application roles cannot (the owner role with the triggers off, as a person with database access could). */
const asOwner = async (sql: string, params: unknown[] = []) => {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, params);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
};
/** Removes one company completely, as the owner role with the triggers off (test set-up only). */
const wipe = async (tenantId: string) => {
  for (const tbl of (await q(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id'`)).map((r) => r.table_name as string)) await asOwner(`DELETE FROM "${tbl}" WHERE tenant_id = $1`, [tenantId]);
};

beforeAll(async () => {
  maint = new pg.Client({ connectionString: testUrls.adminMaintenance });
  await maint.connect();
  await maint.query(`CREATE DATABASE ${DB}`);
  await prepareDatabase(ADMIN_URL, { appPassword: APP_PW, platformPassword: PLATFORM_PW, workerPassword: WORKER_PW });
  admin = new pg.Pool({ connectionString: ADMIN_URL, max: 3 });
  s = buildServices({
    appUrl: urlFor("northgate_app", APP_PW, DB), platformUrl: urlFor("northgate_platform", PLATFORM_PW, DB), workerUrl: urlFor("northgate_worker", WORKER_PW, DB),
    storage: store, scanner: new FakeScanner(), jwtSecret: randomBytes(48).toString("base64url"), kmsMasterKey: randomBytes(32), clock: new FakeClock(),
  });
}, 120_000);

afterAll(async () => {
  await s?.close();
  await admin?.end().catch(() => undefined);
  await maint?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => undefined);
  await maint?.end().catch(() => undefined);
}, 60_000);

const demoIds = async () => (await q(`SELECT id FROM tenant WHERE slug = ANY($1)`, [[DEMO_SLUG, DEMO_PLATFORM_SLUG]])).map((r) => r.id as string);
const refused = async (run: () => Promise<unknown>, words: RegExp) => {
  const before = await census();
  await expect(run()).rejects.toThrow(DemoCleanupRefused);
  await expect(run()).rejects.toThrow(words);
  expect(await census(), "a refused cleanup must change nothing").toEqual(before);
};

describe("the demo company is marked as demo, and the mark cannot be added or removed afterwards", () => {
  it("the seed marks both companies; no other company is marked", async () => {
    demoSummary = await seedDemo(s, { manifest: loadPackManifest(), password: PASSWORD });
    expect((await q(`SELECT slug FROM tenant WHERE is_demo ORDER BY slug`)).map((r) => r.slug)).toEqual([DEMO_SLUG, DEMO_PLATFORM_SLUG].sort());
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE NOT is_demo`))[0].n).toBe(0);
  }, 120_000);

  it("the platform role (which creates and updates companies) cannot change the mark on an existing company, either way", async () => {
    const real = await s.provisioning.provisionTenant({ name: "A real company (fake)", slug: "other-real-co", seatLimit: 5, ownerEmail: "o@other-real-co.test", ownerName: "O" });
    const platform = new pg.Pool({ connectionString: urlFor("northgate_platform", PLATFORM_PW, DB), max: 1 });
    try {
      await expect(platform.query(`UPDATE tenant SET is_demo = true WHERE id = $1`, [real.tenantId])).rejects.toThrow(/demo/i);
      await expect(platform.query(`UPDATE tenant SET is_demo = false WHERE slug = $1`, [DEMO_SLUG])).rejects.toThrow(/demo/i);
      await expect(platform.query(`UPDATE tenant SET name = name WHERE id = $1`, [real.tenantId])).resolves.toBeTruthy(); // other updates still work
    } finally {
      await platform.end();
    }
    expect((await q(`SELECT is_demo FROM tenant WHERE id = $1`, [real.tenantId]))[0].is_demo).toBe(false);
    expect((await q(`SELECT is_demo FROM tenant WHERE slug = $1`, [DEMO_SLUG]))[0].is_demo).toBe(true);
  });
});

describe("refuses a database that is not on this machine", () => {
  it("accepts only localhost, loopback addresses and a single-word host such as the compose service name", () => {
    for (const ok of ["postgres://u:p@localhost:5432/d", "postgres://u:p@127.0.0.1/d", "postgres://u:p@[::1]:5432/d", "postgres://u:p@postgres:5432/d", "postgres://u:p@db.localhost/d"]) expect(() => assertLocalDatabase(ok), ok).not.toThrow();
    for (const bad of [
      "postgres://u:p@db.example.com:5432/d",
      "postgres://u:p@prod.postgres.database.azure.com/d",
      "postgres://u:p@10.0.0.5/d",
      "postgres://u:p@127.0.0.1.evil.example/d",
      "postgres://u:p@localhost.evil.com/d",
      "postgres://u:p@192.168.1.20/d",
      "postgres://u:p@8.8.8.8/d",
      "not a url",
      "",
    ]) expect(() => assertLocalDatabase(bad), bad).toThrow(DemoCleanupRefused);
  });

  it("reads the address the server really answers from: only loopback and private ranges are accepted", () => {
    for (const ok of ["127.0.0.1", "::1", "172.18.0.2", "172.31.255.1", "10.1.2.3", "192.168.0.9", "fd12:3456::1"]) expect(isPrivateAddress(ok), ok).toBe(true);
    for (const bad of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "52.1.2.3", "2001:db8::1", "", "garbage"]) expect(isPrivateAddress(bad), bad).toBe(false);
  });

  it("refuses before connecting, and says so loudly (nothing to connect to is not the reason it failed)", async () => {
    await expect(cleanupDemo({ adminUrl: "postgres://northgate:x@db.example.com:5432/northgate", storage: store })).rejects.toThrow(DemoCleanupRefused);
    await expect(cleanupDemo({ adminUrl: "postgres://northgate:x@db.example.com:5432/northgate", storage: store })).rejects.toThrow(/not on this machine|local/i);
  });
});

describe("refuses a company that is not the demo", () => {
  it("a real company that happens to hold the demo's company code is not removed, and neither is anything else", async () => {
    expect((await cleanupDemo({ adminUrl: ADMIN_URL, storage: store })).companies).toBe(2); // the real company "other-real-co" is not touched
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE slug = 'other-real-co'`))[0].n).toBe(1);
    const squatter = await s.provisioning.provisionTenant({ name: "Squatter (fake)", slug: DEMO_SLUG, seatLimit: 5, ownerEmail: "o@squat.test", ownerName: "O" });
    await refused(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store }), /not marked as demo/);
    expect((await q(`SELECT count(*)::int AS n FROM app_user WHERE tenant_id = $1`, [squatter.tenantId]))[0].n).toBe(1);
    await wipe(squatter.tenantId);
  }, 120_000);

  it("a demo company whose mark has been removed is not removed", async () => {
    demoSummary = await seedDemo(s, { manifest: loadPackManifest(), password: PASSWORD });
    await asOwner(`UPDATE tenant SET is_demo = false WHERE slug = $1`, [DEMO_PLATFORM_SLUG]);
    await refused(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store }), /not marked as demo/);
    expect((await demoIds()).length).toBe(2);
  }, 120_000);

  it("refuses a company id that is not one of the two demo companies, even a real one, and even when asked together with the demo", async () => {
    await asOwner(`UPDATE tenant SET is_demo = true WHERE slug = $1`, [DEMO_PLATFORM_SLUG]);
    const other = (await q(`SELECT id FROM tenant WHERE slug = 'other-real-co'`))[0].id as string;
    const [one] = await demoIds();
    await refused(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, companyIds: [other] }), /not one of the two demo companies/);
    await refused(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, companyIds: [one!, other] }), /not one of the two demo companies/);
    await refused(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, companyIds: ["00000000-0000-0000-0000-000000000000"] }), /not one of the two demo companies/);
    await refused(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, companyIds: ["x'; DROP TABLE tenant; --"] }), /not one of the two demo companies/);
  });

  it("refuses a demo company code that has the wrong kind of company behind it (a customer where the platform stand-in belongs)", async () => {
    await asOwner(`UPDATE tenant SET kind = 'customer' WHERE slug = $1`, [DEMO_PLATFORM_SLUG]);
    await refused(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store }), /kind/);
    await asOwner(`UPDATE tenant SET kind = 'platform' WHERE slug = $1`, [DEMO_PLATFORM_SLUG]);
  });
});

describe("a check that fails after the guards are switched off rolls everything back", () => {
  beforeAll(async () => {
    // real data that could be damaged: both demo companies, a locked payroll run, an audit trail, and a real company beside them
    expect((await demoIds()).length, "both demo companies are loaded").toBe(2);
    expect(await lockDemoPayroll(s, q, demoSummary)).toBeGreaterThan(0);
  }, 240_000);
  /** Both of the hook cases: refused, and the audit log and every payroll table are the same rows, with the locked run still locked. */
  const untouched = async (run: () => Promise<unknown>, words: RegExp) => {
    const before = { fp: await fingerprint(q), locked: await lockedRuns(q), census: await census() };
    expect(before.locked).toBeGreaterThan(0);
    expect(before.fp["audit_log"]!.rows).toBeGreaterThan(100);
    expect(before.fp["payroll_line"]!.rows).toBeGreaterThan(50);
    expect((await demoIds()).length, "both demo companies are present").toBe(2);
    await expect(run()).rejects.toThrow(DemoCleanupRefused);
    await expect(run()).rejects.toThrow(words); // refused for THIS reason, not some earlier check
    expect(await fingerprint(q), "the same rows, not just the same number").toEqual(before.fp);
    expect(await lockedRuns(q)).toBe(before.locked);
    expect(await census()).toEqual(before.census);
  };
  it("a company that stops being marked while the cleanup is running: nothing is deleted and the guards are still on", async () => {
    const flip = async (c: pg.ClientBase) => {
      await c.query(`UPDATE tenant SET is_demo = false WHERE slug = $1`, [DEMO_SLUG]); // in the cleanup's own transaction, after the first checks
    };
    await untouched(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, afterBypass: flip }), /not marked as demo/);
    expect((await q(`SELECT is_demo FROM tenant WHERE slug = $1`, [DEMO_SLUG]))[0].is_demo, "the change made inside the transaction was rolled back too").toBe(true);
    // the bypass is not left on: an ordinary connection of the owner role is still stopped by the audit log's guard
    const [id] = await demoIds();
    const audit = (await fingerprint(q))["audit_log"];
    await expect(q(`DELETE FROM audit_log WHERE tenant_id = $1`, [id])).rejects.toThrow();
    expect((await fingerprint(q))["audit_log"]).toEqual(audit);
  });

  it("a delete that would remove a company that is not in the list: refused after the deletes ran, and rolled back", async () => {
    const alsoDeleteAnother = async (c: pg.ClientBase) => {
      await c.query(`DELETE FROM tenant WHERE slug = 'other-real-co'`); // a stray statement inside the transaction, as a bug might make
    };
    await untouched(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, afterDelete: alsoDeleteAnother }), /would have removed 3 companies instead of 2/);
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE slug = 'other-real-co'`))[0].n).toBe(1);
  });

  it("stored files are only removed after the database change has been committed, never on a refusal", async () => {
    const [id] = await demoIds();
    await store.put(`tenants/${id}/documents/z/v1`, Buffer.from("fake"), "application/octet-stream");
    const before = await store.list(`tenants/${id}/`); // this file and the seed's sample payslips (D175)
    expect(before.length).toBeGreaterThanOrEqual(1);
    await expect(cleanupDemo({ adminUrl: ADMIN_URL, storage: store, afterBypass: async (c) => { await c.query(`UPDATE tenant SET is_demo = false WHERE slug = $1`, [DEMO_SLUG]); } })).rejects.toThrow(DemoCleanupRefused);
    expect(await store.list(`tenants/${id}/`)).toEqual(before);
  });

  it("with every check passing, it still works (and removes the two demo companies only)", async () => {
    const r = await cleanupDemo({ adminUrl: ADMIN_URL, storage: store });
    expect(r.companies).toBe(2);
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE slug = ANY($1)`, [[DEMO_SLUG, DEMO_PLATFORM_SLUG]]))[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE slug = 'other-real-co'`))[0].n).toBe(1);
  });
});
