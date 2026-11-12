// The restore drill (BRS 7.3, AC-32). Takes a backup of a database, restores it into a scratch database ("stg") on the same server,
// and passes only if:
//   1. every table has the same rows and content hash as the source (and the schema, migrations and row-level security match);
//   2. a payroll recompute of EVERY locked run in the restored copy gives the stored result, line for line;
//   3. every stored object the restored copy points at (documents, payroll outputs, report exports) still exists, decrypts and matches its hash.
// It prints a report, writes outputs/dr-drill-<time>.json, and drops the scratch database. Development stack only (docker compose).
//
//   node infra/backup/dr-drill.mjs            # source database "northgate"
//   DRILL_SOURCE_DB=northgate_test node infra/backup/dr-drill.mjs
//
// What it does NOT prove: point-in-time recovery from WAL (see docs/runbooks/backup-restore.md), restoring object storage itself
// (the object check uses the live store), or a restore in another region.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(join(root, "platform", "db", "package.json"));
const pg = require("pg");
const dist = (p) => import(pathToFileURL(join(root, p)).href);

const SOURCE = process.env.DRILL_SOURCE_DB ?? "northgate";
const TARGET = process.env.DRILL_TARGET_DB ?? "northgate_stg";
const HOST = process.env.DRILL_PG_HOST ?? "localhost:5432";
const ADMIN = (db) => `postgres://northgate:northgate_dev@${HOST}/${db}`;
const APP = (db) => `postgres://northgate_app:northgate_app_dev@${HOST}/${db}`;
const PLATFORM = (db) => `postgres://northgate_platform:northgate_platform_dev@${HOST}/${db}`;
const KMS_KEY = process.env.KMS_LOCAL_MASTER_KEY ?? "ZGV2LW9ubHktZmFrZS1rbXMtbWFzdGVyLWtleS0zMmI=";
if (!/^[a-z_][a-z0-9_]*$/.test(SOURCE) || !/^[a-z_][a-z0-9_]*$/.test(TARGET) || SOURCE === TARGET) throw new Error("bad database names");

const sh = (args, opts = {}) => execFileSync("docker", ["compose", "exec", "-T", ...args], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, ...opts }).trim();
const pgsh = (cmd, ...a) => sh(["postgres", cmd, "-U", "northgate", ...a]);
const steps = [];
const t0 = Date.now();
async function step(name, fn) {
  const s = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, seconds: +((Date.now() - s) / 1000).toFixed(2), ...(detail ? { detail } : {}) });
    console.log(`  ok   ${name} (${((Date.now() - s) / 1000).toFixed(1)}s)`);
    return detail;
  } catch (e) {
    steps.push({ name, ok: false, seconds: +((Date.now() - s) / 1000).toFixed(2), error: e.message });
    console.log(`  FAIL ${name}: ${e.message.split("\n")[0]}`);
    throw e;
  }
}

const { fingerprint, compareFingerprints } = await dist("platform/db/dist/dr.js");
const fingerprintOf = async (db) => {
  const c = new pg.Client({ connectionString: ADMIN(db) });
  await c.connect();
  try {
    return await fingerprint(c);
  } finally {
    await c.end();
  }
};

let source, restored, comparison, recompute, objects, dumpInfo, passed = false;
console.log(`Restore drill: ${SOURCE} -> ${TARGET}`);
try {
  source = await step("fingerprint the source", async () => {
    const f = await fingerprintOf(SOURCE);
    return { tables: Object.keys(f.tables).length, rows: Object.values(f.tables).reduce((n, t) => n + t.rows, 0), _fp: f };
  });
  const sourceFp = source._fp;
  delete source._fp;

  const backupStart = Date.now();
  dumpInfo = await step("back up (pg_dump, custom format)", () => {
    pgsh("pg_dump", "-Fc", "-f", "/tmp/drill.dump", SOURCE);
    const size = Number(sh(["postgres", "stat", "-c", "%s", "/tmp/drill.dump"]));
    const sha = sh(["postgres", "sha256sum", "/tmp/drill.dump"]).split(" ")[0];
    return { bytes: size, sha256: sha };
  });
  const backupSeconds = (Date.now() - backupStart) / 1000;

  const restoreStart = Date.now();
  await step("restore into the scratch database", () => {
    pgsh("dropdb", "--if-exists", TARGET);
    pgsh("createdb", TARGET);
    // the dump and its checksum are checked before anything is trusted
    if (sh(["postgres", "sha256sum", "/tmp/drill.dump"]).split(" ")[0] !== dumpInfo.sha256) throw new Error("the dump changed after it was taken");
    pgsh("pg_restore", "--exit-on-error", "-d", TARGET, "/tmp/drill.dump");
    return { database: TARGET };
  });
  const restoreSeconds = (Date.now() - restoreStart) / 1000;
  // proof that the drill can fail: DRILL_SIMULATE_DAMAGE=1 changes one stored value in the restored copy, and the drill must refuse it
  if (process.env.DRILL_SIMULATE_DAMAGE) pgsh("psql", "-d", TARGET, "-c", "UPDATE employee SET first_name = first_name || 'x' WHERE id = (SELECT id FROM employee LIMIT 1)");

  comparison = await step("compare the restored copy with the source (rows, content hashes, schema, migrations, row-level security)", async () => {
    restored = await fingerprintOf(TARGET);
    const c = compareFingerprints(sourceFp, restored);
    if (!c.ok) throw new Error(`${c.differences.length} difference(s): ${c.differences.slice(0, 5).map((d) => d.what).join("; ")}`);
    return { tables: c.tables, rows: c.rows, differences: 0 };
  });

  // services pointed at the RESTORED copy, with the same key material as production would hold
  const { buildServices } = await dist("apps/api/dist/compose.js");
  const { createStorage } = await dist("platform/adapters/dist/index.js");
  const { DEFAULT_ROLE_DEFINITIONS } = await dist("platform/identity/dist/index.js");
  const storage = createStorage("s3", { endpoint: process.env.STORAGE_ENDPOINT ?? "http://localhost:8333", bucket: "northgate-documents", region: "us-east-1", accessKeyId: "northgate_dev", secretAccessKey: "northgate_dev_secret" });
  const { kmsOptionsFromEnv } = await dist("platform/adapters/dist/index.js");
  const kmsProvider = process.env.KMS_PROVIDER ?? "local"; // the restored copy is read with whatever master key holds its data keys
  const s = buildServices({ appUrl: APP(TARGET), platformUrl: PLATFORM(TARGET), jwtSecret: "drill-signing-secret-not-used-0123456789abcdef", kmsMasterKey: Buffer.from(KMS_KEY, "base64"), kmsProvider, kmsOptions: kmsOptionsFromEnv(kmsProvider, process.env), storage });
  try {
    recompute = await step("recompute every locked payroll run in the restored copy and compare with the stored result", async () => {
      const tenants = await s.db.withPlatform((tx) => tx.query(`SELECT id FROM tenant WHERE kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
      const def = DEFAULT_ROLE_DEFINITIONS.payroll_officer;
      let runs = 0, employees = 0, matched = 0;
      const bad = [];
      for (const t of tenants) {
        const principal = { userId: randomUUID(), tenantId: t.id, tenantKind: "customer", roles: ["payroll_officer"], grants: def.grants, fieldRules: (def.fieldRules ?? []).map((f) => ({ fieldKey: f, effect: "allow" })) };
        const rows = await s.db.withTenant(t.id, (tx) => tx.query(`SELECT id FROM payroll_run WHERE status IN ('locked', 'paid', 'posted') AND deleted_at IS NULL ORDER BY period_end, id`));
        for (const r of rows) {
          const v = await s.payroll.verifyLocked(t.id, principal, r.id);
          runs++; employees += v.employees; matched += v.matched;
          for (const m of v.mismatches) bad.push({ tenant: t.id, run: v.runId, ...m });
        }
      }
      if (bad.length > 0) throw new Error(`${bad.length} mismatch(es), first: ${JSON.stringify(bad[0])}`);
      if (runs === 0) throw new Error("there is no locked run in this database, so the recompute check proved nothing: use a database that has one");
      return { runs, employees, matched };
    });

    objects = await step("check every stored object the restored copy points at: present, decrypts, hash matches", async () => {
      const sha = (b) => createHash("sha256").update(b).digest("hex");
      // the list of objects is read as the database owner: it spans every tenant, which no application role may do
      const admin = new pg.Client({ connectionString: ADMIN(TARGET) });
      await admin.connect();
      const q = async (sql) => (await admin.query(sql)).rows;
      let checked = 0;
      const missing = [];
      const check = async (kind, tenantId, key, aad, expectSha, id) => {
        try {
          const sealed = await storage.get(key);
          const plain = Buffer.from(await s.db.withTenant(tenantId, (tx) => s.cipher.decrypt(tenantId, sealed, aad, tx)));
          if (sha(plain) !== expectSha) missing.push(`${kind} ${id}: hash differs`);
        } catch (e) {
          missing.push(`${kind} ${id}: ${e.message}`);
        }
        checked++;
      };
      for (const r of await q(`SELECT v.id, v.tenant_id, v.storage_key, v.sha256, v.document_id, v.version FROM document_version v`)) await check("document", r.tenant_id, r.storage_key, `document.${r.document_id}.v${r.version}`, r.sha256, r.id);
      for (const r of await q(`SELECT id, tenant_id, storage_key, sha256 FROM payroll_output`)) await check("payroll output", r.tenant_id, r.storage_key, `payroll_output.${r.id}`, r.sha256, r.id);
      for (const r of await q(`SELECT id, tenant_id, storage_key, sha256 FROM report_export`)) await check("report export", r.tenant_id, r.storage_key, `report_export.${r.id}`, r.sha256, r.id);
      await admin.end();
      if (missing.length > 0) throw new Error(`${missing.length} of ${checked} objects failed, first: ${missing[0]}`);
      return { objects: checked };
    });
  } finally {
    await s.close();
  }
  const total = (Date.now() - t0) / 1000;
  passed = true;
  const report = { when: new Date().toISOString(), source: SOURCE, target: TARGET, passed, backupSeconds, restoreSeconds, totalSeconds: total, dump: dumpInfo, compared: comparison, recompute, objects, steps };
  mkdirSync(join(root, "outputs"), { recursive: true });
  const file = join(root, "outputs", `dr-drill-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  console.log(`\nPASSED. Backup ${backupSeconds.toFixed(1)}s, restore ${restoreSeconds.toFixed(1)}s, whole drill ${total.toFixed(1)}s (RTO budget: 4 hours).`);
  console.log(`Compared ${comparison.tables} tables, ${comparison.rows} rows. Recomputed ${recompute.runs} locked run(s), ${recompute.employees} people, all matched. Checked ${objects.objects} stored objects.`);
  console.log(`Report: ${file}`);
} catch (e) {
  console.log(`\nFAILED: ${e.message.split("\n")[0]}`);
  mkdirSync(join(root, "outputs"), { recursive: true });
  writeFileSync(join(root, "outputs", `dr-drill-FAILED-${Date.now()}.json`), JSON.stringify({ when: new Date().toISOString(), source: SOURCE, target: TARGET, passed: false, steps }, null, 2) + "\n");
  process.exitCode = 1;
} finally {
  try {
    if (!process.env.DRILL_KEEP) pgsh("dropdb", "--if-exists", TARGET);
    sh(["postgres", "rm", "-f", "/tmp/drill.dump"]);
  } catch {
    /* cleanup is best effort */
  }
}
