// The full test run, in two steps (decision D140):
//   1. the web end-to-end tests (a jsdom browser against a real API and Postgres), with few workers, because they are the heaviest on the machine;
//   2. everything else, at the usual worker count.
// A test FILE that fails to load only because the operating system said "EBUSY: resource busy or locked" while reading a dependency
// (a file-sync client such as OneDrive holding a node_modules file for a moment) is run again, at most twice, and the run says so.
// Any other failure, including any failed test, is never retried: it fails the run.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const bin = join("node_modules", ".bin", process.platform === "win32" ? "vitest.cmd" : "vitest");
const dir = mkdtempSync(join(tmpdir(), "northgate-test-"));
const WEB = "apps/web/e2e";
let failed = false;

// a path relative to the repository with forward slashes: an absolute path holds spaces, which the shell would split into several filters (and so run far more than the one file)
const rel = (f) => relative(process.cwd(), f.name).replaceAll("\\", "/");

function run(label, args, workers) {
  const out = join(dir, `${label.replace(/\W+/g, "-")}-${Date.now()}.json`);
  const r = spawnSync(bin, ["run", ...args, `--maxWorkers=${workers}`, "--reporter=default", "--reporter=json", `--outputFile.json=${out}`], { stdio: "inherit", shell: process.platform === "win32" });
  let report;
  try {
    report = JSON.parse(readFileSync(out, "utf8"));
  } catch {
    return { ok: r.status === 0, locked: [], other: r.status === 0 ? [] : ["(no report)"] };
  }
  const bad = report.testResults.filter((f) => f.status === "failed");
  // vitest can exit non-zero with no failed test file (a global setup that threw, an unhandled error), and can run nothing at all.
  // Neither may ever read as "passed" (it once did: Postgres refused the login, no test ran, the run said passed).
  const extra = [];
  if (bad.length === 0 && r.status !== 0) extra.push(`(vitest exited with code ${r.status} but reported no failed test file: setup or unhandled error, see the output above)`);
  if (!(report.numTotalTests > 0)) extra.push("(no tests ran)");
  const isLocked = (f) => f.assertionResults.every((a) => a.status !== "failed") && /EBUSY/.test(f.message ?? "");
  return { ok: bad.length === 0 && extra.length === 0, locked: bad.filter(isLocked).map(rel), other: [...bad.filter((f) => !isLocked(f)).map(rel), ...extra] };
}

function step(label, args, workers) {
  let res = run(label, args, workers);
  const otherFailures = new Set(res.other);
  for (let attempt = 1; res.locked.length > 0 && attempt <= 2; attempt++) {
    console.log(`
[test] ${label}: ${res.locked.length} file(s) could not be read (EBUSY, resource locked by the operating system). Running only those again (attempt ${attempt} of 2).`);
    res = run(label, res.locked, 1);
    res.other.forEach((f) => otherFailures.add(f));
  }
  const ok = otherFailures.size === 0 && res.locked.length === 0 && res.ok !== undefined && res.other.length === 0;
  if (!ok) failed = true;
  console.log(`
[test] ${label}: ${ok ? "passed" : "FAILED"}${otherFailures.size ? ` (${[...otherFailures].join(", ")})` : ""}`);
}

// TEST_WORKERS lowers the worker count for the main step: on a machine where the database sits behind Docker Desktop, 6 workers opening connection pools at
// once can make it drop connections (ECONNRESET) and time tests out, in a different set of files each run. Fewer workers is slower but steady.
const WORKERS = Number(process.env.TEST_WORKERS) > 0 ? Number(process.env.TEST_WORKERS) : 6;
step("web end-to-end", [WEB], 2);
step("everything else", ["--exclude", "**/node_modules/**", "--exclude", "**/dist/**", "--exclude", `${WEB}/**`], WORKERS);
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
