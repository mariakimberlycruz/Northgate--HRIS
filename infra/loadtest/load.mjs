// Load test for AC-33 (BRS: a 500-employee payroll computation in 10 minutes or less; 100 concurrent users with p95 API latency of 800 ms or less).
// Development stack, fake data only. Three steps, run in order from the project folder after `docker compose up -d --build`:
//
//   node infra/loadtest/load.mjs seed      # a fake company: 500 people, 100 of them with accounts, a month of punches, the Philippine pack
//   node infra/loadtest/load.mjs payroll   # computes a 500-person run through the HTTP API and times it
//   node infra/loadtest/load.mjs http      # 100 concurrent users for LOAD_SECONDS (default 90) against the API; p50, p95, p99, errors
//
// The numbers are for THIS machine and THIS Docker Desktop, with the database, API, worker and the test client all sharing it. They show
// whether the design holds up and where it bends, not what a production environment will do (see docs/runbooks/load-test.md).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dist = (p) => import(pathToFileURL(join(root, p)).href);
const API = process.env.API_URL ?? "http://localhost:3000";
const PASSWORD = "Load-Passw0rd-2026!";
const SLUG = process.env.LOAD_SLUG ?? "load500";
const PEOPLE = Number(process.env.LOAD_PEOPLE ?? 500);
const USERS = Number(process.env.LOAD_USERS ?? 100);
const STATE = join(root, "outputs", ".load-state.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function services() {
  const { buildServices } = await dist("apps/api/dist/compose.js");
  const { createStorage } = await dist("platform/adapters/dist/index.js");
  const storage = createStorage("s3", { endpoint: "http://localhost:8333", bucket: "northgate-documents", region: "us-east-1", accessKeyId: "northgate_dev", secretAccessKey: "northgate_dev_secret" });
  await storage.ensureReady();
  return buildServices({
    appUrl: "postgres://northgate_app:northgate_app_dev@localhost:5432/northgate",
    platformUrl: "postgres://northgate_platform:northgate_platform_dev@localhost:5432/northgate",
    jwtSecret: "dev-only-fake-jwt-signing-secret-do-not-use-0123456789",
    kmsMasterKey: Buffer.from("ZGV2LW9ubHktZmFrZS1rbXMtbWFzdGVyLWtleS0zMmI=", "base64"),
    storage,
  });
}

/** Runs fn over items with at most `n` at once. */
async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: n }, async () => {
    while (i < items.length) {
      const k = i++;
      await fn(items[k], k);
    }
  });
  await Promise.all(workers);
}

// -------------------------------------------------------------------------------------------------------------------------------
async function seed() {
  const s = await services();
  const t0 = Date.now();
  const lap = (what) => console.log(`  ${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${what}`);
  try {
    const exists = await s.db.withPlatform((tx) => tx.query(`SELECT id FROM tenant WHERE slug = $1`, [SLUG]));
    if (exists.length > 0) throw new Error(`the load company "${SLUG}" already exists: use LOAD_SLUG=another or drop it`);
    const { tenantId, inviteToken } = await s.provisioning.provisionTenant({ name: "Load Test Company (fake)", slug: SLUG, seatLimit: PEOPLE + USERS + 20, ownerEmail: `owner@${SLUG}.test`, ownerName: "Load Owner" });
    await s.auth.activate({ tenantSlug: SLUG, token: inviteToken, password: PASSWORD });
    const userId = async (email) => (await s.db.withTenant(tenantId, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [email])))[0].id;
    const principal = async (email) => s.access.loadPrincipal(tenantId, await userId(email));
    const staff = async (key, role) => {
      const email = `${key}@${SLUG}.test`;
      const inv = await s.users.inviteDirect(tenantId, { email, displayName: key, roleKeys: [role] });
      await s.auth.activate({ tenantSlug: SLUG, token: inv.inviteToken, password: PASSWORD });
      return { email, principal: await principal(email) };
    };
    const owner = await principal(`owner@${SLUG}.test`);
    const hr = await staff("hr", "hr_admin");
    const officer = await staff("payroll", "payroll_officer");
    const approver = await staff("approver", "payroll_approver");
    lap("company and staff created");

    // the Philippine pack (unverified, development only), installed and published by two platform administrators
    const platSlug = `loadplat-${Date.now().toString(36)}`;
    const plat = await s.provisioning.bootstrapPlatform({ slug: platSlug, adminEmail: `root1@${platSlug}.test`, adminName: "Root One" });
    await s.auth.activate({ tenantSlug: platSlug, token: plat.inviteToken, password: PASSWORD });
    const inv2 = await s.users.inviteDirect(plat.tenantId, { email: `root2@${platSlug}.test`, displayName: "Root Two", roleKeys: ["platform_super_admin"] });
    await s.auth.activate({ tenantSlug: platSlug, token: inv2.inviteToken, password: PASSWORD });
    const pid = async (email) => (await s.db.withTenant(plat.tenantId, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [email])))[0].id;
    const admin1 = await s.access.loadPrincipal(plat.tenantId, await pid(`root1@${platSlug}.test`));
    const admin2 = await s.access.loadPrincipal(plat.tenantId, await pid(`root2@${platSlug}.test`));
    const manifest = JSON.parse(readFileSync(join(root, "platform", "country-packs", "ph", "v1", "manifest.json"), "utf8"));
    await s.countryPacks.install(tenantId, admin1, manifest);
    await s.countryPacks.publish(tenantId, admin2, "ph", "v1");
    const comp = (o) => s.payroll.createComponent(tenantId, owner, { source: "rule", ...o });
    await comp({ code: "OT", name: "Overtime", kind: "earning", ruleKey: "ph.overtime_pay", sortOrder: 10 });
    await comp({ code: "ND", name: "Night differential", kind: "earning", ruleKey: "ph.night_differential", sortOrder: 11 });
    await comp({ code: "SSS_EE", name: "SSS employee", kind: "deduction", ruleKey: "ph.sss_employee", preTax: true, monthlyBasis: "split", sortOrder: 10 });
    await comp({ code: "SSS_ER", name: "SSS employer", kind: "employer_contribution", ruleKey: "ph.sss_employer", monthlyBasis: "split", sortOrder: 10 });
    await comp({ code: "SSS_EC", name: "SSS EC", kind: "employer_contribution", ruleKey: "ph.sss_ec", monthlyBasis: "split", sortOrder: 11 });
    await comp({ code: "PHIC_EE", name: "PhilHealth employee", kind: "deduction", ruleKey: "ph.philhealth_employee", preTax: true, monthlyBasis: "last_period", sortOrder: 11 });
    await comp({ code: "PHIC_ER", name: "PhilHealth employer", kind: "employer_contribution", ruleKey: "ph.philhealth_employer", monthlyBasis: "last_period", sortOrder: 12 });
    await comp({ code: "WHT", name: "Withholding tax", kind: "tax", ruleKey: "ph.bir_withholding_semi_monthly", applyWhen: "not_year_end", sortOrder: 10 });
    lap("pack installed and components set up");

    // attendance and leave set-up
    const shift = (await s.attendance.createShift(tenantId, hr.principal, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
    const vl = (await s.leave.createType(tenantId, hr.principal, { code: "VL", name: "Vacation leave", dayCount: "working" })).id;
    await s.leave.createPolicy(tenantId, hr.principal, { leaveTypeId: vl, name: "VL", schedule: "front_loaded", daysPerPeriod: "15", accrueFrom: "2026-01-01", carryOverMaxDays: "0" });
    await s.leave.setupWorkflow(tenantId, hr.principal);
    await s.attendance.setupWorkflows(tenantId, hr.principal);

    // 500 people: 100 with a sign-in account; 60% monthly, 30% daily, 10% hourly
    const people = Array.from({ length: PEOPLE }, (_, i) => i);
    const made = [];
    await pool(people, 8, async (i) => {
      const withUser = i < USERS ? await (async () => {
        const email = `u${i}@${SLUG}.test`;
        const inv = await s.users.inviteDirect(tenantId, { email, displayName: `User ${i}`, roleKeys: ["employee"] });
        await s.auth.activate({ tenantSlug: SLUG, token: inv.inviteToken, password: PASSWORD });
        return { email, userId: await userId(email) };
      })() : null;
      const e = await s.employees.create(tenantId, hr.principal, {
        employeeNo: `L-${String(i + 1).padStart(4, "0")}`, firstName: `Person${i}`, lastName: `Load${i}`, birthDate: "1990-06-15", sex: i % 2 ? "F" : "M", emailWork: `p${i}@${SLUG}.test`, dateHired: "2024-02-01", employmentType: "regular",
        ...(withUser ? { userId: withUser.userId } : {}),
      });
      const basis = i % 10 < 6 ? "monthly" : i % 10 < 9 ? "daily" : "hourly";
      const rate = basis === "monthly" ? String(18000 + (i * 97) % 42000) : basis === "daily" ? String(700 + (i * 13) % 800) : String(100 + (i * 7) % 200);
      await s.employees.setCompensation(tenantId, officer.principal, e.id, { effectiveFrom: "2024-02-01", payBasis: basis, basicRate: rate, dailyRateFactor: 261, isMinimumWageEarner: false, reason: "Hire (load test)" });
      await s.attendance.assignShift(tenantId, hr.principal, e.id, { shiftId: shift, effectiveFrom: "2025-01-01" });
      made.push({ i, id: e.id, no: `L-${String(i + 1).padStart(4, "0")}`, email: withUser?.email ?? null, hours: basis });
      if (made.length % 100 === 0) lap(`${made.length} people created`);
    });
    lap(`${made.length} people created, with compensation and shifts`);

    // a fortnight of punches (3 to 14 March 2025); one person in ten is late some days, one in five works an hour past the shift
    const days = ["03", "04", "05", "06", "07", "10", "11", "12", "13", "14"];
    const rows = [];
    for (const p of made) {
      for (const [k, d] of days.entries()) {
        const late = p.i % 10 === 0 && k % 3 === 0 ? "08:20" : "08:00";
        const out = p.i % 5 === 0 && k % 4 === 0 ? "18:00" : "17:00";
        rows.push({ employeeNo: p.no, punchedAt: `2025-03-${d}T${late}:00+08:00`, direction: "in" }, { employeeNo: p.no, punchedAt: `2025-03-${d}T${out}:00+08:00`, direction: "out" });
      }
    }
    for (let i = 0; i < rows.length; i += 4000) {
      const r = await s.attendance.importPunches(tenantId, hr.principal, { rows: rows.slice(i, i + 4000) });
      if (r.errors.length > 0) throw new Error(`punch import errors: ${JSON.stringify(r.errors.slice(0, 2))}`);
    }
    lap(`${rows.length} punches imported`);

    const group = (await s.payroll.createGroup(tenantId, owner, { code: "SEMI", name: "Semi-monthly", frequency: "semi_monthly", hoursPerDay: "8" })).id;
    await pool(made, 8, (p) => s.payroll.addMember(tenantId, owner, group, { employeeId: p.id, effectiveFrom: "2024-02-01" }));
    lap("pay group filled");

    mkdirSync(join(root, "outputs"), { recursive: true });
    writeFileSync(STATE, JSON.stringify({ tenantId, slug: SLUG, group, officer: officer.email, approver: approver.email, hr: hr.email, owner: `owner@${SLUG}.test`, password: PASSWORD, people: made.length, users: USERS, userEmails: made.filter((p) => p.email).map((p) => p.email) }));
    console.log(`Seeded ${made.length} people (${USERS} with accounts) in ${((Date.now() - t0) / 1000).toFixed(0)}s. State: ${STATE}`);
  } finally {
    await s.close();
  }
}

// -------------------------------------------------------------------------------------------------------------------------------
const state = () => JSON.parse(readFileSync(STATE, "utf8"));
async function api(method, path, token, body) {
  const t = performance.now();
  const res = await fetch(API + path, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
  return { status: res.status, ms: performance.now() - t, body: json };
}
// Every account must enrol in multi-factor sign-in before it can use the system (AC-06), so the load users do exactly that: a first
// sign-in gives an enrolment-only token, enrolling and confirming a code gives the full one. The secrets of these fake accounts are kept
// in outputs/.load-secrets.json (development only) so a later run can sign in again.
const OTPAuth = createRequire(join(root, "platform", "identity", "package.json"))("otpauth");
const SECRETS = join(root, "outputs", ".load-secrets.json");
const secrets = (() => { try { return JSON.parse(readFileSync(SECRETS, "utf8")); } catch { return {}; } })();
const saveSecrets = () => { mkdirSync(join(root, "outputs"), { recursive: true }); writeFileSync(SECRETS, JSON.stringify(secrets)); };
const totpNow = (secret) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30 }).generate();
const nextStep = () => sleep(30_000 - (Date.now() % 30_000) + 500); // a code works once, so a second sign-in within a step waits for the next one
async function fullToken(first, key) {
  if (first.scope !== "mfa_enrollment") return first.accessToken;
  const enroll = await api("POST", "/v1/auth/mfa/enroll", first.accessToken);
  if (enroll.status !== 200) throw new Error(`MFA enrolment failed: ${enroll.status} ${JSON.stringify(enroll.body)}`);
  secrets[key] = enroll.body.secret;
  saveSecrets();
  const v = await api("POST", "/v1/auth/mfa/verify", first.accessToken, { code: totpNow(enroll.body.secret) });
  if (v.status !== 200) throw new Error(`MFA confirmation failed: ${v.status} ${JSON.stringify(v.body)}`);
  return v.body.accessToken;
}
// loginFn(extra) -> { status, body } for one sign-in attempt, with or without a code
async function signInWith(key, loginFn) {
  const secret = secrets[key];
  let r = await loginFn(secret ? { totpCode: totpNow(secret) } : {});
  if (r.status === 401 && secret) { await nextStep(); r = await loginFn({ totpCode: totpNow(secret) }); }
  if (r.status !== 200) throw new Error(`sign-in for ${key} failed: ${r.status} ${JSON.stringify(r.body)}`);
  return secret ? r.body.accessToken : fullToken(r.body, key);
}
async function signIn(st, email) {
  return signInWith(`${st.slug}/${email}`, (extra) => api("POST", "/v1/auth/login", null, { tenantSlug: st.slug, email, password: st.password, ...extra }));
}

async function payroll() {
  const st = state();
  const results = { people: st.people };
  const officer = await signIn(st, st.officer);
  const approver = await signIn(st, st.approver);
  const t0 = performance.now();
  const run = await api("POST", "/v1/payroll/runs", officer, { payGroupId: st.group, periodStart: "2025-03-01", periodEnd: "2025-03-15", payDate: "2025-03-20" });
  if (run.status !== 201) throw new Error(`could not create the run: ${run.status} ${JSON.stringify(run.body)}`);
  const id = run.body.id;
  // the whole computation as ONE api call, the way the screen does it; the client waits as long as it takes
  const c0 = performance.now();
  const comp = await api("POST", `/v1/payroll/runs/${id}/compute`, officer, {});
  results.computeSeconds = +((performance.now() - c0) / 1000).toFixed(1);
  results.computeResult = comp.body;
  results.computeStatus = comp.status;
  console.log(`  compute: ${results.computeSeconds}s, status ${comp.status}, ${JSON.stringify(comp.body)}`);
  // run it again: nothing changed, so everyone is skipped and it should be quick (idempotent)
  const r0 = performance.now();
  const again = await api("POST", `/v1/payroll/runs/${id}/compute`, officer, {});
  results.recomputeSeconds = +((performance.now() - r0) / 1000).toFixed(1);
  results.recomputeResult = again.body;
  console.log(`  compute again (nothing changed): ${results.recomputeSeconds}s, ${JSON.stringify(again.body)}`);
  const errs = await api("GET", `/v1/payroll/runs/${id}/employees`, officer);
  const items = errs.body.items ?? [];
  results.byStatus = items.reduce((m, x) => ({ ...m, [x.status]: (m[x.status] ?? 0) + 1 }), {});
  const bad = items.filter((x) => x.status === "error");
  results.sampleErrors = [...new Set(bad.map((x) => x.error))].slice(0, 3);
  await api("POST", `/v1/payroll/runs/${id}/review`, officer, {});
  const ap = await api("POST", `/v1/payroll/runs/${id}/approve`, approver);
  const lk = await api("POST", `/v1/payroll/runs/${id}/lock`, approver);
  results.lockStatus = lk.status;
  results.approveStatus = ap.status;
  // the things that follow a lock, timed: payslips for everyone, the register, and the recompute check of the whole run
  const g0 = performance.now();
  const slips = await api("POST", `/v1/payroll/runs/${id}/payslips`, officer);
  results.payslips = { seconds: +((performance.now() - g0) / 1000).toFixed(1), result: slips.body };
  const v0 = performance.now();
  const ver = await api("POST", `/v1/payroll/runs/${id}/verify`, officer);
  results.verify = { seconds: +((performance.now() - v0) / 1000).toFixed(1), employees: ver.body?.employees, matched: ver.body?.matched, mismatches: ver.body?.mismatches?.length };
  results.totalSeconds = +((performance.now() - t0) / 1000).toFixed(1);
  results.budgetSeconds = 600;
  results.passed = results.computeStatus === 200 && results.computeSeconds <= 600 && (results.byStatus.computed ?? 0) === st.people;
  console.log(JSON.stringify(results, null, 2));
  writeFileSync(join(root, "outputs", `load-payroll-${Date.now()}.json`), JSON.stringify({ when: new Date().toISOString(), ...results }, null, 2) + "\n");
  console.log(results.passed ? "\nPASSED: 500-person payroll within the 10-minute budget." : "\nNOT PASSED, see above.");
}

// -------------------------------------------------------------------------------------------------------------------------------
const pct = (xs, p) => (xs.length === 0 ? 0 : xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]);
async function http() {
  const st = state();
  const seconds = Number(process.env.LOAD_SECONDS ?? 90);
  const think = Number(process.env.LOAD_THINK_MS ?? 500); // a person pauses between clicks
  // sign in 10 at a time (a real morning, spread over addresses by a proxy; one address here, so below the per-address limit's burst) and time it
  const s = await services();
  const tokens = [];
  const loginTimes = [];
  try {
    await pool(st.userEmails.slice(0, st.users), 4, async (email) => {
      const t = performance.now();
      const token = await signInWith(`${st.slug}/${email}`, async (extra) => {
        try { return { status: 200, body: await s.auth.login({ tenantSlug: st.slug, email, password: st.password, ...extra }) }; }
        catch (e) { return { status: e.status ?? 500, body: { code: e.code, message: e.message } }; }
      });
      loginTimes.push(performance.now() - t);
      tokens.push({ email, token });
    });
    // the daily leave job (run by the scheduler in real life) grants the opening balance, so a leave request can be made
    await s.leave.runDaily(st.tenantId);
  } finally {
    await s.close();
  }
  loginTimes.sort((a, b) => a - b);
  // look up each user's employee id once
  const mine = new Map();
  for (const u of tokens) mine.set(u.email, (await api("GET", "/v1/me", u.token)).body?.employee?.id);
  const hrToken = await signIn(st, st.hr);
  console.log(`  ${tokens.length} users ready; sign-in p50 ${pct(loginTimes, 50).toFixed(0)} ms, p95 ${pct(loginTimes, 95).toFixed(0)} ms (Argon2id, 4 at a time)`);

  const samples = [];
  const errors = [];
  const started = performance.now();
  const deadline = started + seconds * 1000;
  const mix = [
    ["GET /v1/me", (u) => api("GET", "/v1/me", u.token), 3],
    ["GET leave balance", (u) => api("GET", `/v1/leave/employees/${mine.get(u.email)}/balance`, u.token), 3],
    ["GET my leave requests", (u) => api("GET", `/v1/leave/requests?employeeId=${mine.get(u.email)}`, u.token), 2],
    ["GET payslips", (u) => api("GET", "/v1/me/payslips", u.token), 2],
    ["GET directory (search)", (u) => api("GET", `/v1/directory?limit=20&q=person${Math.floor(Math.random() * 90)}`, u.token), 3],
    ["GET announcements", (u) => api("GET", "/v1/announcements", u.token), 1],
    ["GET notifications", (u) => api("GET", "/v1/notifications?limit=20", u.token), 2],
    ["GET leave calendar", (u) => api("GET", "/v1/leave/calendar?from=2026-11-01&to=2026-11-30", u.token), 1],
    ["POST leave request", (u) => {
      const d = new Date(Date.UTC(2027, 0, 4 + Math.floor(Math.random() * 300)));
      while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
      const day = d.toISOString().slice(0, 10);
      return api("POST", "/v1/leave/requests", u.token, { leaveTypeId: u.leaveTypeId, startDate: day, endDate: day, reason: "load test" });
    }, 1],
  ];
  const weighted = mix.flatMap((m) => Array(m[2]).fill(m));
  // the one leave type, for the write
  const types = await api("GET", "/v1/leave/types", hrToken);
  const typeId = (Array.isArray(types.body) ? types.body : types.body?.items ?? [])[0]?.id;
  if (!typeId) throw new Error(`no leave type found: ${types.status} ${JSON.stringify(types.body).slice(0, 200)}`);
  for (const u of tokens) u.leaveTypeId = typeId;
  // HR's heavier calls, a few at a time, like a month-end morning
  const hrCalls = [
    ["HR: roster report", () => api("POST", "/v1/reports/employee_roster/run", hrToken, {})],
    ["HR: headcount report", () => api("POST", "/v1/reports/headcount/run", hrToken, {})],
    ["HR: dashboard", () => api("GET", "/v1/dashboard", hrToken)],
    ["HR: employee list", () => api("GET", "/v1/employees?limit=50", hrToken)],
  ];
  await Promise.all([
    ...tokens.map(async (u) => {
      while (performance.now() < deadline) {
        const [name, fn] = weighted[Math.floor(Math.random() * weighted.length)];
        const r = await fn(u);
        samples.push({ name, ms: r.ms, status: r.status });
        if (r.status >= 500 || r.status === 0) errors.push({ name, status: r.status, body: JSON.stringify(r.body).slice(0, 120) });
        await sleep(think * (0.5 + Math.random()));
      }
    }),
    ...Array.from({ length: 3 }, async () => {
      while (performance.now() < deadline) {
        const [name, fn] = hrCalls[Math.floor(Math.random() * hrCalls.length)];
        const r = await fn();
        samples.push({ name, ms: r.ms, status: r.status, hr: true });
        if (r.status >= 500) errors.push({ name, status: r.status, body: JSON.stringify(r.body).slice(0, 120) });
        await sleep(2000);
      }
    }),
  ]);
  const elapsed = (performance.now() - started) / 1000;
  const table = (list) => {
    const ms = list.map((x) => x.ms).sort((a, b) => a - b);
    return { requests: list.length, p50: +pct(ms, 50).toFixed(0), p95: +pct(ms, 95).toFixed(0), p99: +pct(ms, 99).toFixed(0), max: +ms[ms.length - 1].toFixed(0) };
  };
  const names = [...new Set(samples.map((x) => x.name))].sort();
  const byEndpoint = Object.fromEntries(names.map((n) => [n, table(samples.filter((x) => x.name === n))]));
  const user = samples.filter((x) => !x.hr);
  const result = {
    users: tokens.length, hrUsers: 3, seconds: +elapsed.toFixed(0), thinkTimeMs: think, requests: samples.length, requestsPerSecond: +(samples.length / elapsed).toFixed(1),
    all: table(samples), users_only: table(user), byEndpoint,
    statusCounts: samples.reduce((m, x) => ({ ...m, [x.status]: (m[x.status] ?? 0) + 1 }), {}), serverErrors: errors.length, sampleErrors: errors.slice(0, 3),
    signIn: { n: loginTimes.length, p50: +pct(loginTimes, 50).toFixed(0), p95: +pct(loginTimes, 95).toFixed(0) },
    budgetP95Ms: 800,
  };
  result.passed = result.all.p95 <= 800 && errors.length === 0;
  console.log(JSON.stringify(result, null, 2));
  writeFileSync(join(root, "outputs", `load-http-${Date.now()}.json`), JSON.stringify({ when: new Date().toISOString(), ...result }, null, 2) + "\n");
  console.log(result.passed ? "\nPASSED: p95 within 800 ms with no server errors." : "\nNOT PASSED, see above.");
}

const cmd = process.argv[2];
if (cmd === "seed") await seed();
else if (cmd === "payroll") await payroll();
else if (cmd === "http") await http();
else console.log("usage: node infra/loadtest/load.mjs seed | payroll | http");
void createRequire;
