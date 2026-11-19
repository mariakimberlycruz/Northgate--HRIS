import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Birthday greetings (D209): opt-in by the person, posted once a day by the job, the day only, e-mailed to everyone, gone at midnight,
// taken down when the person switches it off, and blanked by an erasure. Fake people and dates only.
let ctx: TestContext;
let W: PayrollWorld;
const P = () => ctx.services.portal;
const T = () => W.T.tenantId;
const tok: Record<string, string> = {};
const api = (method: string, path: string, who: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });
const manila = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const greetings = async () => (await P().announcements(T(), W.emp2.principal)).items.filter((a) => a["kind"] === "birthday");

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "bday", { rules: false });
  // emp and emp2 share today's birthday (a leap year, so 29 February also works); only emp opts in below
  const born = `1992-${manila(ctx.clock.now()).slice(5)}`;
  await ctx.admin.query(`UPDATE employee SET birth_date = $2::date WHERE id = ANY($1::uuid[])`, [[W.emp.empId, W.emp2.empId], born]);
  for (const [who, email] of [["emp", W.emp.email], ["emp2", W.emp2.email]] as const) tok[who] = (await ctx.signIn(W.T, { email, password: PASSWORD })).accessToken;
});
afterAll(() => ctx.close());

describe("birthday greetings (D209)", () => {
  it("are off until the person switches them on themselves, and the switch is checked and audited", async () => {
    expect((await api("GET", "/v1/me", "emp")).body.employee).toMatchObject({ celebrateBirthday: false });
    expect(await P().sweepBirthdays(T())).toBe(0);
    expect((await api("PUT", "/v1/me/birthday-celebration", "emp", { on: "yes" })).status).toBe(400);
    expect((await api("PUT", "/v1/me/birthday-celebration", "emp", { on: true, extra: 1 })).status).toBe(400);
    const r = await api("PUT", "/v1/me/birthday-celebration", "emp", { on: true });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ celebrateBirthday: true });
    expect((await api("GET", "/v1/me", "emp")).body.employee).toMatchObject({ celebrateBirthday: true });
    const [row] = (await ctx.admin.query(`SELECT celebrate_birthday_at FROM employee WHERE id = $1`, [W.emp.empId])).rows;
    expect(row.celebrate_birthday_at).toBeTruthy();
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'employee.birthday_celebration' AND entity_id = $2`, [T(), W.emp.empId])).rows;
    expect(audit.map((a) => a.after)).toEqual([{ on: true }]);
  });

  it("post one greeting per person who opted in, the day only, live until midnight Manila, and e-mailed to everyone", async () => {
    expect(await P().sweepBirthdays(T())).toBe(1);
    expect(await P().sweepBirthdays(T())).toBe(0); // running again posts nothing more
    const [g, ...rest] = await greetings();
    expect(rest).toHaveLength(0);
    const first = (await ctx.admin.query(`SELECT first_name FROM employee WHERE id = $1`, [W.emp.empId])).rows[0].first_name as string;
    expect(g).toMatchObject({ title: `Happy birthday, ${first}!`, kind: "birthday", postedBy: null });
    expect(String(g!["body"])).not.toMatch(/1992|\bage\b|years old/);
    // ends at the next midnight in Manila
    const ends = new Date(String(g!["expiresAt"]));
    expect(manila(new Date(ends.getTime() - 1000))).toBe(manila(ctx.clock.now()));
    expect(manila(ends)).not.toBe(manila(ctx.clock.now()));
    const sent = (await ctx.admin.query(`SELECT 1 FROM outbox WHERE topic = 'announcement.published' AND payload->>'announcementId' = $1`, [g!["id"]])).rows;
    expect(sent).toHaveLength(1);
    // gone the next day
    ctx.clock.advance(24 * 3_600_000);
    expect(await greetings()).toHaveLength(0);
    ctx.clock.advance(-24 * 3_600_000);
  });

  it("are taken down at once when the person switches them off, and not posted again", async () => {
    expect(await greetings()).toHaveLength(1);
    expect((await api("PUT", "/v1/me/birthday-celebration", "emp", { on: false })).body).toEqual({ celebrateBirthday: false });
    expect(await greetings()).toHaveLength(0);
    expect(await P().sweepBirthdays(T())).toBe(0);
  });

  it("are blanked and removed, with their notices, when the person is erased", async () => {
    // a fresh person with no time or pay records, so nothing holds the erasure back once they have left long ago
    const p = await W.person("employee", { firstName: "Bea", lastName: "Leaver (test)" });
    await ctx.admin.query(`UPDATE employee SET birth_date = $2::date WHERE id = $1`, [p.empId, `1992-${manila(ctx.clock.now()).slice(5)}`]);
    await P().setBirthdayCelebration(T(), p.principal, { on: true });
    expect(await P().sweepBirthdays(T())).toBe(1);
    const g = (await greetings()).find((x) => x["title"] === "Happy birthday, Bea!");
    expect(g).toBeTruthy();
    await ctx.admin.query(
      `INSERT INTO notification (id, tenant_id, user_id, template_key, category, title, body, data) VALUES (gen_random_uuid(), $1, $2, 'announcement.published', 'hr', 'x', 'x', jsonb_build_object('announcementId', $3::text))`,
      [T(), W.emp.principal.userId, g!["id"]],
    );
    const no = (await ctx.admin.query(`SELECT employee_no FROM employee WHERE id = $1`, [p.empId])).rows[0].employee_no as string;
    await ctx.admin.query(`UPDATE employee SET status = 'separated', separated_on = DATE '2010-06-30' WHERE id = $1`, [p.empId]);
    const req = await ctx.services.privacy.requests.create(T(), W.S.owner.principal, { employeeId: p.empId, requestType: "erasure", channel: "email", details: "Please erase my data (test)" });
    await ctx.services.privacy.requests.verifyIdentity(T(), W.S.owner.principal, req.id, { note: "Verified in person (test)" });
    await ctx.services.privacy.requests.erase(T(), W.S.owner.principal, req.id, { confirmEmployeeNo: no });
    const [a] = (await ctx.admin.query(`SELECT title, body, deleted_at FROM announcement WHERE id = $1`, [g!["id"]])).rows;
    expect(a).toMatchObject({ title: "[erased]", body: "[erased]" });
    expect(a.deleted_at).toBeTruthy();
    expect((await ctx.admin.query(`SELECT 1 FROM notification WHERE data->>'announcementId' = $1`, [g!["id"]])).rows).toHaveLength(0);
    expect((await ctx.admin.query(`SELECT celebrate_birthday FROM employee WHERE id = $1`, [p.empId])).rows[0].celebrate_birthday).toBe(false);
  });
});

describe("birthdays in the calendar (D228)", () => {
  const today = () => manila(ctx.clock.now());
  const span = (who: string, from: string, to: string) => api("GET", `/v1/birthdays?from=${from}&to=${to}`, who);

  it("show only people who switched greetings on, and the person's own, with the day and never the year", async () => {
    // here emp has switched greetings off again and emp2 never switched them on; both were born today
    let r = await span("emp2", today(), today());
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([expect.objectContaining({ employeeId: W.emp2.empId, date: today(), mine: true })]);
    await api("PUT", "/v1/me/birthday-celebration", "emp", { on: true });
    r = await span("emp2", today(), today());
    const theirs = r.body.items.find((b: { employeeId: string }) => b.employeeId === W.emp.empId);
    expect(theirs).toMatchObject({ date: today(), mine: false });
    expect(Object.keys(theirs).sort()).toEqual(["date", "employeeId", "mine", "name"]);
    expect(JSON.stringify(r.body)).not.toContain("1992");
  });

  it("put a 29 February birthday on 28 February in other years, and check the dates asked for", async () => {
    await ctx.admin.query(`UPDATE employee SET birth_date = DATE '1992-02-29' WHERE id = $1`, [W.emp.empId]);
    const r = await span("emp2", "2027-02-01", "2027-03-31");
    expect(r.body.items.filter((b: { employeeId: string }) => b.employeeId === W.emp.empId).map((b: { date: string }) => b.date)).toEqual(["2027-02-28"]);
    const leap = await span("emp2", "2028-02-01", "2028-03-31");
    expect(leap.body.items.filter((b: { employeeId: string }) => b.employeeId === W.emp.empId).map((b: { date: string }) => b.date)).toEqual(["2028-02-29"]);
    expect((await span("emp2", "2027-02-30", "2027-03-01")).status).toBe(400);
    expect((await span("emp2", "2027-03-01", "2027-02-01")).status).toBe(400);
    expect((await span("emp2", "2027-01-01", "2027-06-30")).status).toBe(400); // more than 92 days
  });
});
