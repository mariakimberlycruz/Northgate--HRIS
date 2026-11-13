import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServices, type Services } from "../../apps/api/src/compose";
import { DEMO_PLATFORM_SLUG, DEMO_SLUG, DemoCleanupRefused, cleanupDemo, loadPackManifest, parseCleanupArgs, seedDemo, type DemoSummary } from "../../apps/api/src/demo";
import { fingerprint as fingerprintOf, lockedRuns as lockedRunsOf, lockDemoPayroll, prepareDatabase } from "./demo-helpers";
import { FakeScanner, FakeStorage } from "./fakes";
import { APP_PW, FakeClock, PASSWORD, PLATFORM_PW, WORKER_PW, testUrls, urlFor } from "./harness";

// D167, the evidence: with the demo loaded, a locked payroll run and a real audit trail, every refusal leaves the audit log and the locked payroll
// EXACTLY as it was: not just the same number of rows, the same rows (a checksum over the whole of every row), and the audit chain still verifies.
// The live-stack run of the same three refusals is in progress.md. Fake data only.
const adminUrl = new URL(testUrls.adminMaintenance);
const ADMIN_USER = decodeURIComponent(adminUrl.username);
const ADMIN_PW = decodeURIComponent(adminUrl.password);
const DB = `northgate_evidence_${randomBytes(4).toString("hex")}`;
const ADMIN_URL = urlFor(ADMIN_USER, ADMIN_PW, DB);
const store = new FakeStorage();
let maint: pg.Client;
let admin: pg.Pool;
let s: Services;
let summary: DemoSummary;
let realCompany: string;
const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;

const fingerprint = () => fingerprintOf(q);
const lockedRuns = () => lockedRunsOf(q);
const census = async (): Promise<Record<string, number>> => {
  const out: Record<string, number> = {};
  for (const t of (await q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).map((r) => r.table_name as string)) out[t] = (await q(`SELECT count(*)::int AS n FROM "${t}"`))[0].n;
  return out;
};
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
/** Runs one refusal and proves the audit log and the locked payroll are byte-for-byte what they were. */
const refusedAndUntouched = async (run: () => Promise<unknown>, words: RegExp) => {
  const before = { fp: await fingerprint(), locked: await lockedRuns(), census: await census() };
  expect(before.locked, "the evidence needs a locked run to protect").toBeGreaterThan(0);
  expect(before.fp["audit_log"]!.rows).toBeGreaterThan(100);
  expect(before.fp["payroll_line"]!.rows).toBeGreaterThan(50);
  await expect(run()).rejects.toThrow(DemoCleanupRefused);
  await expect(run()).rejects.toThrow(words);
  expect(await fingerprint(), "audit log and every payroll table are the same rows").toEqual(before.fp);
  expect(await lockedRuns()).toBe(before.locked);
  expect(await census(), "and so is every other table").toEqual(before.census);
  const report = await s.chain.verifyAll();
  expect(report.broken, "the audit chain still verifies").toEqual([]);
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
  summary = await seedDemo(s, { manifest: loadPackManifest(), password: PASSWORD });
  // a locked payroll run, as the demo's own payroll officer and approver would make it
  expect(await lockDemoPayroll(s, q, summary)).toBeGreaterThan(0);
  // a real company beside the demo, with its own people and audit entries
  realCompany = (await s.provisioning.provisionTenant({ name: "A real company (fake)", slug: "real-co-evidence", seatLimit: 5, ownerEmail: "o@real-co-evidence.test", ownerName: "O" })).tenantId;
}, 240_000);

afterAll(async () => {
  await s?.close();
  await admin?.end().catch(() => undefined);
  await maint?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => undefined);
  await maint?.end().catch(() => undefined);
}, 60_000);

describe("the three D167 refusals leave the audit log and the locked payroll exactly as they were", () => {
  it("a company id that is not one of the two demo companies (a real company; an id that does not exist; the demo and a real one together)", async () => {
    const [demoId] = (await q(`SELECT id FROM tenant WHERE slug = $1`, [DEMO_SLUG])).map((r) => r.id as string);
    await refusedAndUntouched(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, companyIds: [realCompany] }), /not one of the two demo companies/);
    await refusedAndUntouched(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, companyIds: [randomUUID()] }), /not one of the two demo companies/);
    await refusedAndUntouched(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, companyIds: [demoId!, realCompany] }), /not one of the two demo companies/);
  });

  it("a company that is not marked as demo", async () => {
    await asOwner(`UPDATE tenant SET is_demo = false WHERE slug = $1`, [DEMO_SLUG]);
    try {
      await refusedAndUntouched(() => cleanupDemo({ adminUrl: ADMIN_URL, storage: store }), /not marked as demo/);
    } finally {
      await asOwner(`UPDATE tenant SET is_demo = true WHERE slug = $1`, [DEMO_SLUG]);
    }
    expect((await q(`SELECT is_demo FROM tenant WHERE slug = $1`, [DEMO_SLUG]))[0].is_demo).toBe(true);
  });

  it("a database that is not on this machine (refused before any connection is made)", async () => {
    await refusedAndUntouched(() => cleanupDemo({ adminUrl: `postgres://northgate:x@db.example.com:5432/northgate`, storage: store }), /not on this machine/);
    await refusedAndUntouched(() => cleanupDemo({ adminUrl: `postgres://northgate:x@10.20.30.40:5432/northgate`, storage: store }), /not on this machine/);
  });

  it("a check that fails after the guards were switched off (a company loses its mark mid-way)", async () => {
    await refusedAndUntouched(
      () => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, afterBypass: async (c) => { await c.query(`UPDATE tenant SET is_demo = false WHERE slug = $1`, [DEMO_PLATFORM_SLUG]); } }),
      /not marked as demo/,
    );
    expect((await q(`SELECT is_demo FROM tenant WHERE slug = $1`, [DEMO_PLATFORM_SLUG]))[0].is_demo).toBe(true);
  });

  it("a stray delete inside the transaction (a company that is not in the list is removed too), found after the deletes ran", async () => {
    await refusedAndUntouched(
      () => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, afterDelete: async (c) => { await c.query(`DELETE FROM tenant WHERE id = $1`, [realCompany]); } }),
      /would have removed 3 companies instead of 2/,
    );
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE id = $1`, [realCompany]))[0].n, "the real company is still there").toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE slug = ANY($1)`, [[DEMO_SLUG, DEMO_PLATFORM_SLUG]]))[0].n, "and so are both demo companies").toBe(2);
  });

  it("afterwards the locked payroll is still protected: even the owner role cannot change or delete a locked run's lines", async () => {
    const before = await fingerprint();
    await expect(q(`UPDATE payroll_line SET amount = amount + 1 WHERE run_id IN (SELECT id FROM payroll_run WHERE status = 'locked')`)).rejects.toThrow();
    await expect(q(`DELETE FROM payroll_line WHERE run_id IN (SELECT id FROM payroll_run WHERE status = 'locked')`)).rejects.toThrow();
    await expect(q(`DELETE FROM audit_log`)).rejects.toThrow();
    expect(await fingerprint()).toEqual(before);
  });

  describe("a stray statement that touches the DATA of a company that is not on the list (its company row is left alone)", () => {
    // the cleanup's own statements each name only the two demo ids; these are what a bug, or a hook, could add inside the same transaction
    const realRows = async () => ({
      audit: (await q(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1`, [realCompany]))[0].n as number,
      users: (await q(`SELECT count(*)::int AS n FROM app_user WHERE tenant_id = $1`, [realCompany]))[0].n as number,
    });
    const stray = (sql: string) => () => cleanupDemo({ adminUrl: ADMIN_URL, storage: store, afterDelete: async (c) => { await c.query(sql, [realCompany]); } });

    it("deleting its audit entries is refused, and nothing is deleted", async () => {
      const before = await realRows();
      expect(before.audit, "there is real data to damage").toBeGreaterThan(0);
      await refusedAndUntouched(stray(`DELETE FROM audit_log WHERE tenant_id = $1`), /changed rows of companies that are not on the list.*audit_log/);
      expect(await realRows()).toEqual(before);
    });

    it("changing one of its audit entries (an update, not a delete) is refused too", async () => {
      await refusedAndUntouched(stray(`UPDATE audit_log SET reason = 'tampered' WHERE tenant_id = $1`), /changed rows of companies that are not on the list.*audit_log/);
      expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND reason = 'tampered'`, [realCompany]))[0].n).toBe(0);
    });

    it("deleting its users is refused", async () => {
      const before = await realRows();
      expect(before.users).toBeGreaterThan(0);
      await refusedAndUntouched(stray(`DELETE FROM app_user WHERE tenant_id = $1`), /changed rows of companies that are not on the list.*app_user/);
      expect(await realRows()).toEqual(before);
    });

    it("and the demo's own data going, as it should, is not mistaken for damage: the real cleanup still works afterwards", async () => {
      // (this is the last test that needs the demo; the real cleanup removes it, and the other company's rows are exactly as before)
      const other = await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) AS sum FROM audit_log x WHERE tenant_id = $1`, [realCompany]);
      const r = await cleanupDemo({ adminUrl: ADMIN_URL, storage: store });
      expect(r.companies).toBe(2);
      expect((await q(`SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) AS sum FROM audit_log x WHERE tenant_id = $1`, [realCompany]))).toEqual(other);
    });
  });
});

describe("the command line can name a company, so a refusal can be tried against the live stack", () => {
  it("reads --company ids (repeatable) and nothing else; anything unknown is an error, not ignored", () => {
    expect(parseCleanupArgs([])).toEqual({ companyIds: undefined });
    expect(parseCleanupArgs(["--company", "a1"])).toEqual({ companyIds: ["a1"] });
    expect(parseCleanupArgs(["--company", "a1", "--company", "b2"])).toEqual({ companyIds: ["a1", "b2"] });
    expect(() => parseCleanupArgs(["--company"])).toThrow(/needs a company id/);
    expect(() => parseCleanupArgs(["--everything"])).toThrow(/Unknown option/);
    expect(() => parseCleanupArgs(["acme-demo"])).toThrow(/Unknown option/);
  });
});
