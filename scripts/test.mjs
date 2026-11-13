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
  const isLocked = (f) => f.assertionResults.every((a) => a.status !== "failed") && /EBUSY/.test(f.message ?? "");
  return { ok: bad.length === 0, locked: bad.filter(isLocked).map(rel), other: bad.filter((f) => !isLocked(f)).map(rel) };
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

step("web end-to-end", [WEB], 2);
step("everything else", ["--exclude", "**/node_modules/**", "--exclude", "**/dist/**", "--exclude", `${WEB}/**`], 6);
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
