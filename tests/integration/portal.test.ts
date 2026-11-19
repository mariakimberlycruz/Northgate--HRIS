import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// The portal's own data: announcements (audience, schedule, expiry, who writes them) and the directory (few fields, many readers).
let ctx: TestContext;
let W: PayrollWorld;
const P = () => ctx.services.portal;
const T = () => W.T.tenantId;
const tok: Record<string, string> = {};
const api = (method: string, path: string, who: string | null, body?: unknown) => ctx.http(method, path, { ...(who ? { token: tok[who]! } : {}), ...(body !== undefined ? { body } : {}) });
const hours = (h: number) => new Date(ctx.clock.now().getTime() + h * 3_600_000).toISOString();

// the clock moves a day or more in some tests, which ends a session, so the HTTP tests sign in again when they start
const signIn = async () => {
  for (const [who, email] of [["emp", W.emp.email], ["mgr", W.mgr.email], ["hr", W.S.hr.user.email], ["auditor", W.S.auditor.user.email]] as const) tok[who] = (await ctx.signIn(W.T, { email, password: PASSWORD })).accessToken;
  tok["owner"] = (await ctx.signIn(W.T, W.T.owner)).accessToken;
};
beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "portal", { rules: false });
});
afterAll(() => ctx.close());

describe("announcements", () => {
  it("are written by those who manage them, and checked", async () => {
    await expect(P().createAnnouncement(T(), W.emp.principal, { title: "x", body: "y" })).rejects.toMatchObject({ status: 403 });
    await expect(P().createAnnouncement(T(), W.mgr.principal, { title: "x", body: "y" })).rejects.toMatchObject({ status: 403 });
    await expect(P().createAnnouncement(T(), W.hr, { title: "", body: "y" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createAnnouncement(T(), W.hr, { title: "x", body: "y", audience: "everyone" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createAnnouncement(T(), W.hr, { title: "x", body: "y", publishAt: "soon" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createAnnouncement(T(), W.hr, { title: "x", body: "y", publishAt: hours(2), expiresAt: hours(1) })).rejects.toMatchObject({ status: 400 });
    await expect(P().createAnnouncement(T(), W.hr, { title: "x", body: "y", surprise: 1 })).rejects.toMatchObject({ status: 400 });
  });

  it("say who posted them: the poster's name and position from their employee record, else their account name (D197)", async () => {
    const pos = (await ctx.services.org.create(T(), W.owner, "position", { code: "HRM", title: "HR Manager" })).id as string;
    const liza = await W.person("hr_admin", { firstName: "Liza", lastName: "Ramos (test)", positionId: pos });
    const a = await P().createAnnouncement(T(), liza.principal, { title: "Posted by HR", body: "Payroll cut-off is on the 10th (sample)." });
    const b = await P().createAnnouncement(T(), W.hr, { title: "Posted by an HR account with no employee record", body: "Sample." });
    const seen = (await P().announcements(T(), W.emp.principal)).items;
    expect(seen.find((x) => x["id"] === a.id)).toMatchObject({ postedBy: { name: "Liza Ramos (test)", position: "HR Manager" } });
    expect(seen.find((x) => x["id"] === b.id)).toMatchObject({ postedBy: { name: expect.any(String), position: null } });
    const managed = (await P().manageAnnouncements(T(), liza.principal)).items;
    expect(managed.find((x) => x["id"] === a.id)).toMatchObject({ postedBy: { name: "Liza Ramos (test)" } });
    // every HR admin may post (the right comes with the role); a payroll officer may not
    await expect(P().createAnnouncement(T(), W.officer, { title: "x", body: "y" })).rejects.toMatchObject({ status: 403 });
    await P().deleteAnnouncement(T(), W.hr, a.id);
    await P().deleteAnnouncement(T(), W.hr, b.id);
  });

  it("reach only the right people at the right time: scheduled ones wait, expired ones go, managers' notices stay with managers", async () => {
    await P().createAnnouncement(T(), W.hr, { title: "For everyone", body: "Hello." });
    await P().createAnnouncement(T(), W.hr, { title: "Managers only", body: "Review your team's leave.", audience: "managers" });
    await P().createAnnouncement(T(), W.hr, { title: "Next week", body: "Soon.", publishAt: hours(24) });
    await P().createAnnouncement(T(), W.hr, { title: "Brief", body: "Short.", expiresAt: hours(1) });
    const titles = async (p: PayrollWorld["hr"]) => (await P().announcements(T(), p)).items.map((x) => x["title"]);
    expect(await titles(W.emp.principal)).toEqual(expect.arrayContaining(["For everyone", "Brief"]));
    expect(await titles(W.emp.principal)).not.toContain("Managers only");
    expect(await titles(W.emp.principal)).not.toContain("Next week");
    expect(await titles(W.mgr.principal)).toContain("Managers only");
    expect(await titles(W.hr)).toContain("Managers only");
    ctx.clock.advance(2 * 3_600_000);
    expect(await titles(W.emp.principal)).not.toContain("Brief");
    ctx.clock.advance(24 * 3_600_000);
    expect(await titles(W.emp.principal)).toContain("Next week");
    // the people who write them see everything, including what is not live
    expect((await P().manageAnnouncements(T(), W.hr)).items.map((x) => x["title"])).toEqual(expect.arrayContaining(["Brief", "Next week"]));
    await expect(P().manageAnnouncements(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
  });

  it("can be edited and removed by their managers only, and an unknown id is a 404 before the body is judged", async () => {
    const { id } = await P().createAnnouncement(T(), W.hr, { title: "Draft", body: "Typo." });
    await expect(P().updateAnnouncement(T(), W.emp.principal, id, { title: "Hacked" })).rejects.toMatchObject({ status: 403 });
    await expect(P().updateAnnouncement(T(), W.hr, "00000000-0000-4000-8000-000000000000", { nonsense: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(P().updateAnnouncement(T(), W.hr, id, { nonsense: 1 })).rejects.toMatchObject({ status: 400 });
    expect(await P().updateAnnouncement(T(), W.hr, id, { body: "Fixed." })).toMatchObject({ title: "Draft", body: "Fixed." });
    await expect(P().deleteAnnouncement(T(), W.emp.principal, id)).rejects.toMatchObject({ status: 403 });
    await P().deleteAnnouncement(T(), W.hr, id);
    expect((await P().announcements(T(), W.emp.principal)).items.map((x) => x["id"])).not.toContain(id);
    await expect(P().deleteAnnouncement(T(), W.hr, id)).rejects.toMatchObject({ status: 404 });
  });

  it("over HTTP: everyone reads, managers write, and the actions are audited", async () => {
    await signIn();
    expect((await api("GET", "/v1/announcements", null)).status).toBe(401);
    expect((await api("GET", "/v1/announcements", "emp")).status).toBe(200);
    expect((await api("POST", "/v1/announcements", "emp", { title: "x", body: "y" })).status).toBe(403);
    const made = await api("POST", "/v1/announcements", "owner", { title: "From the owner", body: "Welcome." });
    expect(made.status).toBe(201);
    expect((await api("PATCH", `/v1/announcements/${made.body.id}`, "owner", { title: "Edited" })).body.title).toBe("Edited");
    expect((await api("DELETE", `/v1/announcements/${made.body.id}`, "owner")).status).toBe(200);
    const n = (await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action LIKE 'announcement.%'`, [T()])).rows[0].n;
    expect(n).toBeGreaterThanOrEqual(3);
  });
});

describe("the directory", () => {
  it("shows name, position, department, work email and manager, and nothing else", async () => {
    const r = await P().directory(T(), W.emp.principal, {});
    expect(r.total).toBeGreaterThanOrEqual(4);
    for (const item of r.items) expect(Object.keys(item).sort()).toEqual(["department", "email", "id", "manager", "name", "position"]);
    const withManager = r.items.find((x) => x["manager"] !== null);
    expect(withManager).toBeDefined();
    expect(JSON.stringify(r)).not.toMatch(/birth|mobile|sss|tin|salary|1992/i);
  });

  it("is open to every signed-in person, searched by name or email, and paged", async () => {
    for (const p of [W.emp.principal, W.mgr.principal, W.hr, W.officer, W.S.auditor.principal]) expect((await P().directory(T(), p, {})).total).toBeGreaterThan(0);
    const one = (await P().directory(T(), W.hr, { limit: 1 })).items[0]!;
    const found = await P().directory(T(), W.emp.principal, { q: String(one["name"]).split(" ")[0]!.toLowerCase() });
    expect(found.items.map((x) => x["id"])).toContain(one["id"]);
    expect((await P().directory(T(), W.emp.principal, { q: "zzzz-nobody" })).total).toBe(0);
    expect((await P().directory(T(), W.emp.principal, { limit: 2, offset: 0 })).items).toHaveLength(2);
    const p1 = (await P().directory(T(), W.emp.principal, { limit: 2, offset: 0 })).items.map((x) => x["id"]);
    const p2 = (await P().directory(T(), W.emp.principal, { limit: 2, offset: 2 })).items.map((x) => x["id"]);
    expect(p1.filter((x) => p2.includes(x))).toEqual([]);
    await expect(P().directory(T(), W.emp.principal, { limit: 0 })).rejects.toMatchObject({ status: 400 });
    await expect(P().directory(T(), W.emp.principal, { limit: 500 })).rejects.toMatchObject({ status: 400 });
    await expect(P().directory(T(), W.emp.principal, { offset: -1 })).rejects.toMatchObject({ status: 400 });
    // a wildcard in the search is text, not a pattern
    expect((await P().directory(T(), W.emp.principal, { q: "%" })).total).toBe(0);
  });

  it("leaves out people who have left or not yet started, and works over HTTP", async () => {
    await signIn();
    const leaver = await W.person("employee");
    await ctx.admin.query(`UPDATE employee SET separated_on = '2020-01-01', status = 'separated' WHERE id = $1`, [leaver.empId]);
    const before = (await api("GET", "/v1/directory?limit=200", "emp")).body;
    expect(before.items.map((x: any) => x.id)).not.toContain(leaver.empId);
    expect((await api("GET", "/v1/directory?limit=0", "emp")).status).toBe(400);
    expect((await api("GET", "/v1/directory", null)).status).toBe(401);
  });
});

describe("who am I", () => {
  it("answers for the signed-in person only, with their permissions", async () => {
    const me = await P().me(T(), W.hr);
    expect(me).toMatchObject({ employee: null, isManager: false });
    expect((me["permissions"] as string[]).length).toBeGreaterThan(5);
    expect(await P().me(T(), W.mgr.principal)).toMatchObject({ isManager: true });
  });
});
