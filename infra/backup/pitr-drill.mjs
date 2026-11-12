// Point-in-time recovery drill (BRS 7.3: continuous WAL, RPO <= 15 minutes). Needs the PITR override running:
//   docker compose -f docker-compose.yml -f infra/backup/docker-compose.pitr.yml up -d postgres
// It takes a base backup, writes a row, notes the time, writes another row, forces the WAL out to the archive, then rebuilds a SEPARATE
// Postgres from the base backup and the archived WAL, stopped at the noted time. It passes if the first row is there and the second is not.
// Development stack only. Writes outputs/pitr-drill-<time>.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(join(root, "platform", "db", "package.json"));
const pg = require("pg");
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, ...o }).trim();
const compose = (...a) => run("docker", ["compose", ...a]);
const pgexec = (cmd, ...a) => compose("exec", "-T", "postgres", cmd, "-U", "northgate", ...a);
const inPostgres = (...a) => compose("exec", "-T", "postgres", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const steps = [];
const t0 = Date.now();
const log = (s) => { steps.push({ at: +((Date.now() - t0) / 1000).toFixed(1), step: s }); console.log(`  ${s}`); };

const VOL = "northgate_pitr_data";
const NAME = "northgate-pitr-drill";
const PORT = 5544;
const WAL = process.env.WAL_VOLUME ?? "hris_walarchive"; // the compose project is named after the folder's short name

let passed = false;
let detail = {};
const cleanup = () => {
  for (const a of [["rm", "-f", NAME], ["volume", "rm", "-f", VOL]]) { try { run("docker", a); } catch { /* best effort */ } }
};
try {
  cleanup();
  const mode = pgexec("psql", "-d", "northgate", "-tAc", "show archive_mode");
  if (mode !== "on") throw new Error("WAL archiving is off: start Postgres with infra/backup/docker-compose.pitr.yml first");

  const admin = new pg.Client({ connectionString: "postgres://northgate:northgate_dev@localhost:5432/northgate" });
  await admin.connect();
  await admin.query(`CREATE TABLE IF NOT EXISTS pitr_marker (id serial PRIMARY KEY, note text NOT NULL, at timestamptz NOT NULL DEFAULT now())`);
  log("archiving is on; marker table ready");

  // 1. a base backup, with no WAL in it: the WAL comes from the archive
  // the base backup goes into the archive volume (under _base), so a second container can read it with no host paths
  inPostgres("sh", "-c", "rm -rf /wal/_base && pg_basebackup -U northgate -D /wal/_base -Ft -z -X none -c fast");
  log("base backup taken (pg_basebackup)");

  // 2. one row before the moment we want to return to, then the moment, then one row after
  await admin.query(`INSERT INTO pitr_marker (note) VALUES ('before the target time')`);
  await sleep(1500);
  const target = (await admin.query(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') AS t`)).rows[0].t;
  await sleep(1500);
  await admin.query(`INSERT INTO pitr_marker (note) VALUES ('after the target time')`);
  await admin.query(`SELECT pg_switch_wal()`);
  // wait for the archiver to copy the segment out (it does so within seconds of a switch)
  let archived;
  for (let i = 0; i < 30; i++) {
    archived = (await admin.query(`SELECT last_archived_wal, to_char(last_archived_time AT TIME ZONE 'UTC', 'HH24:MI:SS') AS t, failed_count FROM pg_stat_archiver`)).rows[0];
    const cur = (await admin.query(`SELECT pg_walfile_name(pg_current_wal_lsn()) AS f`)).rows[0].f;
    if (archived.last_archived_wal && archived.last_archived_wal < cur) break;
    await sleep(1000);
  }
  const lag = (await admin.query(`SELECT extract(epoch FROM now() - last_archived_time)::int AS s FROM pg_stat_archiver`)).rows[0].s;
  await admin.end();
  log(`target time ${target} UTC; WAL archived up to ${archived.last_archived_wal} (${archived.failed_count} failures)`);

  // 3. rebuild: the base backup into a new volume, recovery settings, and a second Postgres on another port
  run("docker", ["volume", "create", VOL]);
  run("docker", ["run", "--rm", "-v", `${VOL}:/data`, "-v", `${WAL}:/wal:ro`, "alpine:3.20", "sh", "-c",
    `tar xzf /wal/_base/base.tar.gz -C /data && touch /data/recovery.signal && printf "restore_command = 'cp /wal/%%f %%p'\\nrecovery_target_time = '${target} UTC'\\nrecovery_target_action = 'promote'\\nrecovery_target_inclusive = true\\n" >> /data/postgresql.auto.conf && chown -R 999:999 /data && chmod 700 /data`]);
  log("base backup unpacked and recovery settings written");
  run("docker", ["run", "-d", "--name", NAME, "-v", `${VOL}:/var/lib/postgresql/data`, "-v", `${WAL}:/wal:ro`, "-p", `${PORT}:5432`, "postgres:16"]);
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(1000);
    try {
      const c = new pg.Client({ connectionString: `postgres://northgate:northgate_dev@localhost:${PORT}/northgate` });
      await c.connect();
      const inRecovery = (await c.query(`SELECT pg_is_in_recovery() AS r`)).rows[0].r;
      if (!inRecovery) {
        const notes = (await c.query(`SELECT note FROM pitr_marker ORDER BY id`)).rows.map((r) => r.note);
        await c.end();
        detail = { notes };
        up = true;
      } else await c.end();
    } catch { /* not ready yet */ }
  }
  if (!up) throw new Error(`the rebuilt database did not come up: ${run("docker", ["logs", "--tail", "15", NAME])}`);
  log("rebuilt database is up and out of recovery");

  const ok = detail.notes.includes("before the target time") && !detail.notes.includes("after the target time");
  if (!ok) throw new Error(`wrong state after recovery: ${JSON.stringify(detail.notes)}`);
  passed = true;
  const report = { when: new Date().toISOString(), passed, targetTimeUtc: target, restoredNotes: detail.notes, archiveTimeoutSeconds: 300, secondsSinceLastArchivedSegment: lag, totalSeconds: +((Date.now() - t0) / 1000).toFixed(1), steps };
  mkdirSync(join(root, "outputs"), { recursive: true });
  const file = join(root, "outputs", `pitr-drill-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  console.log(`\nPASSED. Returned to ${target} UTC: the row before it is there, the row after it is not. Report: ${file}`);
} catch (e) {
  console.log(`\nFAILED: ${e.message.split("\n").slice(0, 4).join(" | ")}`);
  process.exitCode = 1;
} finally {
  cleanup();
  try { inPostgres("rm", "-rf", "/wal/_base"); } catch { /* best effort */ }
}
void passed;
