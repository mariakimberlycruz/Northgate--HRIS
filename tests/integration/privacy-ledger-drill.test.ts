import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureLoginRoles, runMigrations } from "@northgate/platform-db";
import { buildServices, type Services } from "../../apps/api/src/compose";
import { replayLedger } from "../../apps/api/src/ledger-replay";
import { FakeScanner, FakeStorage } from "./fakes";
import { APP_PW, FakeClock, PASSWORD, PLATFORM_PW, WORKER_PW, testUrls, urlFor } from "./harness";
import { compensationInput, employeeInput, SSS } from "./hr-helpers";

// THE RESTORE DRILL. Erase a fake person, restore the database from an EARLIER copy, replay the ledger, and confirm the person is erased
// again. The database really is replaced by an earlier copy of itself (CREATE DATABASE ... TEMPLATE takes a point-in-time copy of a whole
// database and the restore swaps it back in); the ledger is in object storage, which a database restore does not touch, so it is the one
// thing that remembers the erasure. A throwaway database pair is used, never the shared test database. Fake data only.
const adminUrl = new URL(testUrls.adminMaintenance);
const ADMIN_USER = decodeURIComponent(adminUrl.username);
const ADMIN_PW = decodeURIComponent(adminUrl.password);
const suffix = randomBytes(4).toString("hex");
const LIVE = `northgate_drill_${suffix}`;
const COPY = `northgate_drill_${suffix}_copy`;

const store = new FakeStorage();
const scanner = new FakeScanner();
const clock = new FakeClock();
const jwtSecret = randomBytes(48).toString("base64url");
const kmsMasterKey = randomBytes(32); // the same key before and after the restore, as a real key service would be
const open: Services[] = [];
const build = (db: string): Services => {
  const s = buildServices({
    appUrl: urlFor("northgate_app", APP_PW, db), platformUrl: urlFor("northgate_platform", PLATFORM_PW, db), workerUrl: urlFor("northgate_worker", WORKER_PW, db),
    storage: store, scanner, jwtSecret, kmsMasterKey, clock,
  });
  open.push(s);
  return s;
};
const closeAll = async () => {
  while (open.length) await open.pop()!.close();
};

let maint: pg.Client;
let admin: pg.Pool;
let tenantId: string;
let slug: string;
const people: { erased: string; kept: string; erasedNo: string; erasedLast: string; erasedUserId: string } = { erased: "", kept: "", erasedNo: "", erasedLast: "", erasedUserId: "" };

const adminPool = (db: string) => new pg.Pool({ connectionString: urlFor(ADMIN_USER, ADMIN_PW, db), max: 2 });
const row = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows[0];

beforeAll(async () => {
  maint = new pg.Client({ connectionString: testUrls.adminMaintenance });
  await maint.connect();
  await maint.query(`CREATE DATABASE ${LIVE}`);
  await runMigrations(urlFor(ADMIN_USER, ADMIN_PW, LIVE));
  await ensureLoginRoles(urlFor(ADMIN_USER, ADMIN_PW, LIVE), { appPassword: APP_PW, platformPassword: PLATFORM_PW, workerPassword: WORKER_PW });
  admin = adminPool(LIVE);
}, 120_000);

afterAll(async () => {
  await closeAll();
  await admin?.end().catch(() => undefined);
  for (const db of [LIVE, COPY]) await maint?.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => undefined);
  await maint?.end().catch(() => undefined);
}, 60_000);

describe("the restore drill", () => {
  let s: Services;
  let owner: Awaited<ReturnType<Services["access"]["loadPrincipal"]>>;

  it("sets up a fake company with two people, one of whom left long ago and has a stored document", async () => {
    s = build(LIVE);
    slug = `drill-${suffix}`;
    const { tenantId: t, inviteToken } = await s.provisioning.provisionTenant({ name: "Drill Company (fake)", slug, seatLimit: 20, ownerEmail: `owner@${slug}.test`, ownerName: "Drill Owner" });
    tenantId = t;
    await s.auth.activate({ tenantSlug: slug, token: inviteToken, password: PASSWORD });
    const ownerId = (await admin.query(`SELECT id FROM app_user WHERE tenant_id = $1`, [tenantId])).rows[0].id as string;
    owner = await s.access.loadPrincipal(tenantId, ownerId);

    const inv = await s.users.inviteDirect(tenantId, { email: `leaver@${slug}.test`, displayName: "Leaver Person", roleKeys: ["employee"] });
    await s.auth.activate({ tenantSlug: slug, token: inv.inviteToken, password: PASSWORD });
    const leaverUser = (await admin.query(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [tenantId, `leaver@${slug}.test`])).rows[0].id as string;
    const lv = await s.employees.create(tenantId, owner, employeeInput({ userId: leaverUser, lastName: "Drill-Leaver", sssNo: SSS, mobile: "09179998888" }));
    const kp = await s.employees.create(tenantId, owner, employeeInput({ lastName: "Drill-Stays" }));
    for (const id of [lv["id"], kp["id"]]) await s.employees.setCompensation(tenantId, owner, id as string, compensationInput());
    await s.documents.upload(tenantId, owner, lv["id"] as string, { docType: "contract", title: "Leaver contract", contentType: "application/pdf", filename: "c.pdf", content: Buffer.from("%PDF-1.4\n% DRILL-FAKE\n%%EOF\n") });
    await admin.query(`UPDATE employee SET status = 'separated', separated_on = DATE '2010-06-30' WHERE id = $1`, [lv["id"]]);
    people.erased = lv["id"] as string;
    people.kept = kp["id"] as string;
    people.erasedNo = lv["employeeNo"] as string;
    people.erasedLast = "Drill-Leaver";
    people.erasedUserId = leaverUser;
    expect(store.objects.size).toBeGreaterThan(0);
  }, 60_000);

  it("takes a backup (an earlier copy of the whole database)", async () => {
    await closeAll();
    await admin.end();
    await maint.query(`CREATE DATABASE ${COPY} TEMPLATE ${LIVE}`);
    admin = adminPool(LIVE);
    expect((await maint.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [COPY])).rows).toHaveLength(1);
  }, 60_000);

  it("erases the person afterwards: the database says so, the stored file is gone, and the ledger has an entry", async () => {
    s = build(LIVE);
    clock.advance(3600_000);
    const req = await s.privacy.requests.create(tenantId, owner, { employeeId: people.erased, requestType: "erasure", channel: "email", details: "Please erase my data" });
    await s.privacy.requests.verifyIdentity(tenantId, owner, req.id, { note: "Verified in person" });
    const done = await s.privacy.requests.erase(tenantId, owner, req.id, { confirmEmployeeNo: people.erasedNo });
    expect(done.status).toBe("completed");
    expect((await row(`SELECT erased_at, first_name FROM employee WHERE id = $1`, [people.erased])).erased_at).toBeTruthy();
    expect([...store.objects.keys()].filter((k) => !k.startsWith("ledger/"))).toEqual([]); // only the ledger is left in storage
    const keys = await store.list(`ledger/${tenantId}/`);
    expect(keys).toHaveLength(1);
    const entry = JSON.parse(Buffer.from(await store.get(keys[0]!)).toString());
    expect(entry).toMatchObject({ kind: "anonymise", ids: [people.erased] });
    // nothing personal in the ledger
    const text = JSON.stringify(entry);
    for (const secret of [people.erasedNo, "Drill-Leaver", "Leaver Person", `leaver@${slug}.test`, "09179998888", SSS.replace(/-/g, "")]) expect(text, secret).not.toContain(secret);
  }, 60_000);

  it("restores the earlier copy: the person is back, because the copy knows nothing of the erasure", async () => {
    await closeAll();
    await admin.end();
    await maint.query(`DROP DATABASE ${LIVE} WITH (FORCE)`);
    await maint.query(`CREATE DATABASE ${LIVE} TEMPLATE ${COPY}`);
    admin = adminPool(LIVE);
    const back = await row(`SELECT first_name, last_name, erased_at, mobile, email_work FROM employee WHERE id = $1`, [people.erased]);
    expect(back).toMatchObject({ last_name: "Drill-Leaver", erased_at: null, mobile: "09179998888" });
    expect((await row(`SELECT status FROM app_user WHERE id = $1`, [people.erasedUserId])).status).toBe("active");
    expect((await row(`SELECT count(*)::int AS n FROM privacy_request WHERE tenant_id = $1`, [tenantId])).n).toBe(0); // the request is gone too: the database cannot remember
    expect((await row(`SELECT count(*)::int AS n FROM document WHERE employee_id = $1 AND deleted_at IS NULL`, [people.erased])).n).toBe(1);
    expect((await store.list(`ledger/${tenantId}/`)).length).toBe(1); // the ledger, outside the database, is still there
  }, 60_000);

  it("replays the ledger: the person is erased again, the other person is untouched, and a second replay does nothing", async () => {
    s = build(LIVE);
    const dry = await replayLedger(s, { tenantId, dryRun: true });
    expect(dry).toMatchObject({ applied: 1, invalid: 0, chainBreaks: 0 });
    expect((await row(`SELECT erased_at FROM employee WHERE id = $1`, [people.erased])).erased_at).toBeNull(); // a dry replay changes nothing

    const r = await replayLedger(s, { tenantId });
    expect(r).toMatchObject({ applied: 1, alreadyApplied: 0, invalid: 0, chainBreaks: 0 });

    const e = await row(`SELECT * FROM employee WHERE id = $1`, [people.erased]);
    expect(e.erased_at).toBeTruthy();
    expect(JSON.stringify([e.first_name, e.last_name, e.email_work, e.mobile, e.employee_no])).not.toContain("Drill-Leaver");
    expect(e.email_work).toMatch(/^erased-.*@erased\.invalid$/);
    for (const col of ["sss_no_enc", "tin_enc", "sss_fp", "tin_fp"]) expect(e[col], col).toBeNull();
    const comp = (await admin.query(`SELECT basic_rate_enc, bank_account_enc FROM employee_compensation WHERE employee_id = $1`, [people.erased])).rows;
    for (const c of comp) expect(c).toEqual({ basic_rate_enc: null, bank_account_enc: null });
    const u = await row(`SELECT status, email FROM app_user WHERE id = $1`, [people.erasedUserId]);
    expect(u.status).toBe("disabled");
    expect(u.email).toMatch(/^erased-/);
    expect((await row(`SELECT deleted_at IS NOT NULL AS gone FROM document WHERE employee_id = $1`, [people.erased])).gone).toBe(true);
    expect((await row(`SELECT first_name, erased_at FROM employee WHERE id = $1`, [people.kept])).erased_at).toBeNull();
    expect((await row(`SELECT last_name FROM employee WHERE id = $1`, [people.kept])).last_name).toBe("Drill-Stays");

    // the replay is itself on record: a purge run naming the ledger entry, and an audit entry; the stored file removal finished
    const run = await row(`SELECT mode, data_class, ledger_entry_id, requested_by FROM purge_run WHERE tenant_id = $1 AND ledger_entry_id IS NOT NULL`, [tenantId]);
    expect(run).toMatchObject({ mode: "execute", data_class: "employee_anonymisation", requested_by: null });
    expect((await row(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.ledger_replay'`, [tenantId])).n).toBe(1);
    expect((await row(`SELECT count(*)::int AS n FROM document_file_removal WHERE employee_id = $1 AND status = 'removed'`, [people.erased])).n).toBe(1);

    expect(await replayLedger(s, { tenantId })).toMatchObject({ applied: 0, alreadyApplied: 1 });
    expect((await store.list(`ledger/${tenantId}/`)).length).toBe(1); // the replay wrote nothing to the ledger
  }, 60_000);

  it("the same replay run for every company at once (the operator's --all) finds the company and has nothing more to do", async () => {
    const all = await replayLedger(s, { all: true, tenantIds: [tenantId] });
    expect(all).toMatchObject({ tenants: 1, applied: 0 });
  }, 60_000);
});
