import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";

// Biometric devices that push punches over the ZKTeco "ADMS" protocol (D317). HR registers each device by its serial number; the device
// says hello, uploads its attendance log, and polls for commands (it is never sent any). All data, serial numbers and IDs are made up.
let ctx: TestContext;
let W: AttWorld;
let other: AttWorld;
const B = () => ctx.services.biometric;
const T = () => W.T.tenantId;
const SN = `TST${Date.now().toString(36).toUpperCase()}`;
const IP = "203.0.113.7";
const punches = async (empId: string) =>
  (await ctx.admin.query(`SELECT direction, source, device_id, punched_at FROM time_log WHERE tenant_id = $1 AND employee_id = $2 ORDER BY punched_at`, [T(), empId])).rows;
const held = async () => (await ctx.admin.query(`SELECT pin, resolved_at FROM biometric_held_punch WHERE tenant_id = $1 ORDER BY punched_at`, [T()])).rows;
let deviceId = "";

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "bio");
  other = await attWorld(ctx, "bio2");
});
afterAll(() => ctx.close());

describe("registering a device", () => {
  it("HR adds a device by serial number; a serial is registered to one company only", async () => {
    const d = await B().create(T(), W.hr, { serialNo: SN, name: "Main gate", location: "Head office" });
    deviceId = d.id;
    expect(d).toMatchObject({ serialNo: SN, name: "Main gate", utcOffsetMinutes: 480, directionMode: "status", active: true, lastSeenAt: null });
    await expect(B().create(T(), W.hr, { serialNo: SN.toLowerCase(), name: "Again" })).rejects.toMatchObject({ status: 409 });
    await expect(B().create(other.T.tenantId, other.hr, { serialNo: SN, name: "Theirs" })).rejects.toMatchObject({ status: 409 });
    await expect(B().create(T(), W.hr, { serialNo: "a b", name: "Bad" })).rejects.toMatchObject({ status: 400 });
  });

  it("only someone who manages attendance may see or change devices", async () => {
    await expect(B().list(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
    await expect(B().create(T(), W.emp.principal, { serialNo: "TSTNOPE1", name: "No" })).rejects.toMatchObject({ status: 403 });
    const mine = await B().list(T(), W.hr);
    expect(mine.items.map((d) => d.serialNo)).toContain(SN);
    expect((await B().list(other.T.tenantId, other.hr)).items.map((d) => d.serialNo)).not.toContain(SN);
  });
});

describe("a device talking to Northgate", () => {
  it("an unknown serial is refused; a registered one gets its options and is marked as seen", async () => {
    expect(await B().handshake("TSTUNKNOWN9", IP)).toBeNull();
    const text = await B().handshake(SN, IP);
    expect(text).toMatch(new RegExp(`^GET OPTION FROM: ${SN}\n`));
    expect(text).toContain("TransFlag=TransData AttLog");
    const [d] = (await B().list(T(), W.hr)).items.filter((x) => x.serialNo === SN);
    expect(d!.lastSeenAt).not.toBeNull();
    expect(d!.lastIp).toBe(IP);
    expect(await B().poll(SN, IP)).toBe("OK");
  });

  it("stores punches by biometric ID, holds unknown IDs, skips people who do not clock, and never doubles a punch", async () => {
    await B().assignPin(T(), W.hr, { pin: "101", employeeId: W.emp.empId });
    const exempt = await W.person("employee");
    await B().assignPin(T(), W.hr, { pin: "303", employeeId: exempt.empId });
    await ctx.admin.query(`UPDATE employee SET clocks_in_out = false WHERE id = $1`, [exempt.empId]);
    const body = ["101\t2025-03-03 08:02:00\t0\t1", "101\t2025-03-03 17:05:00\t1\t1", "999\t2025-03-03 08:10:00\t0\t1", "303\t2025-03-03 08:00:00\t0\t1", "junk"].join("\n");

    const reply = await B().upload(SN, IP, { table: "ATTLOG", stamp: "120" }, body);
    expect(reply).toBe("OK: 5");
    const rows = await punches(W.emp.empId);
    expect(rows.map((r) => [r.direction, r.source, r.device_id, (r.punched_at as Date).toISOString()])).toEqual([
      ["in", "device", SN, "2025-03-03T00:02:00.000Z"],
      ["out", "device", SN, "2025-03-03T09:05:00.000Z"],
    ]);
    expect(await punches(exempt.empId)).toHaveLength(0);
    expect((await held()).map((h) => h.pin)).toEqual(["999"]);

    // the device sends the same log again (after a restart, for example): nothing new is stored
    expect(await B().upload(SN, IP, { table: "ATTLOG", stamp: "120" }, body)).toBe("OK: 5");
    expect(await punches(W.emp.empId)).toHaveLength(2);
    expect(await held()).toHaveLength(1);

    // the next hello resumes from the stamp the device last sent, and the list shows what came in
    expect(await B().handshake(SN, IP)).toContain("ATTLOGStamp=120");
    const [d] = (await B().list(T(), W.hr)).items.filter((x) => x.serialNo === SN);
    expect(d).toMatchObject({ punchesReceived: 2 });
    expect(d!.unmatched).toEqual([expect.objectContaining({ pin: "999", count: 1 })]);

    // the day is recomputed from the new punches
    const queued = await ctx.admin.query(`SELECT 1 FROM attendance_recompute_request WHERE tenant_id = $1 AND employee_id = $2 AND status = 'pending'`, [T(), W.emp.empId]);
    expect(queued.rows.length).toBeGreaterThan(0);
  });

  it("when HR gives an unknown ID to a person, the held punches become theirs", async () => {
    const r = await B().assignPin(T(), W.hr, { pin: "999", employeeId: W.emp2.empId });
    expect(r).toMatchObject({ pin: "999", employeeId: W.emp2.empId, moved: 1 });
    expect((await punches(W.emp2.empId)).map((p) => [p.direction, p.source])).toEqual([["in", "device"]]);
    expect((await held()).every((h) => h.resolved_at !== null)).toBe(true);
    // one ID belongs to one person in the company
    await expect(B().assignPin(T(), W.hr, { pin: "999", employeeId: W.emp.empId })).rejects.toMatchObject({ status: 409 });
    expect((await B().pins(T(), W.hr)).items.map((p) => p.pin)).toEqual(expect.arrayContaining(["101", "303", "999"]));
  });

  it("a device without in/out keys: each scan of the day alternates in, out, in, out", async () => {
    await B().update(T(), W.hr, deviceId, { directionMode: "alternate" });
    const body = ["101\t2025-03-04 08:00:00\t0", "101\t2025-03-04 12:00:00\t0", "101\t2025-03-04 13:00:00\t0", "101\t2025-03-04 17:00:00\t0"].join("\n");
    await B().upload(SN, IP, { table: "ATTLOG", stamp: "130" }, body);
    const day = (await punches(W.emp.empId)).filter((p) => (p.punched_at as Date).toISOString().startsWith("2025-03-04"));
    expect(day.map((p) => p.direction)).toEqual(["in", "out", "in", "out"]);
  });

  it("other uploads (operation logs, users, fingerprints) are accepted and thrown away", async () => {
    const before = (await ctx.admin.query(`SELECT count(*)::int AS n FROM time_log WHERE tenant_id = $1`, [T()])).rows[0].n;
    expect(await B().upload(SN, IP, { table: "OPERLOG", stamp: "1" }, "FP PIN=101\tFID=6\tTMP=SGVsbG8=\n")).toBe("OK");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM time_log WHERE tenant_id = $1`, [T()])).rows[0].n).toBe(before);
  });

  it("a switched-off device is refused until HR turns it back on", async () => {
    await B().update(T(), W.hr, deviceId, { active: false });
    expect(await B().handshake(SN, IP)).toBeNull();
    expect(await B().upload(SN, IP, { table: "ATTLOG", stamp: "140" }, "101\t2025-03-05 08:00:00\t0")).toBeNull();
    await B().update(T(), W.hr, deviceId, { active: true });
    expect(await B().handshake(SN, IP)).not.toBeNull();
  });
});

describe("over HTTP, as a real device calls it", () => {
  it("answers in plain text at /iclock, with no sign-in, and refuses an unknown serial", async () => {
    const hello = await fetch(`${ctx.baseUrl}/iclock/cdata?SN=${SN}&options=all&pushver=2.4.1`);
    expect(hello.status).toBe(200);
    expect(hello.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await hello.text()).toMatch(/^GET OPTION FROM: /);

    const up = await fetch(`${ctx.baseUrl}/iclock/cdata?SN=${SN}&table=ATTLOG&Stamp=150`, { method: "POST", headers: { "content-type": "text/plain" }, body: "101\t2025-03-06 08:00:00\t0\t1\n" });
    expect(up.status).toBe(200);
    expect(await up.text()).toBe("OK: 1");
    expect((await punches(W.emp.empId)).some((p) => (p.punched_at as Date).toISOString() === "2025-03-06T00:00:00.000Z")).toBe(true);

    const poll = await fetch(`${ctx.baseUrl}/iclock/getrequest?SN=${SN}`);
    expect(await poll.text()).toBe("OK");

    const stranger = await fetch(`${ctx.baseUrl}/iclock/cdata?SN=TSTUNKNOWN9&options=all`);
    expect(stranger.status).toBe(403);
  });
});

describe("any other device or bridge: the generic protocol (D319)", () => {
  let gid = "";
  let token = "";
  const post = (body: unknown, auth: string | null = `Bearer ${token}`) =>
    fetch(`${ctx.baseUrl}/v1/devices/ingest`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });

  it("HR adds a generic device and is shown its secret token once; only a hash is kept", async () => {
    const d = await B().create(T(), W.hr, { serialNo: `${SN}G`, name: "Warehouse (any brand)", protocol: "generic" });
    gid = d.id;
    token = d.ingestToken!;
    expect(token).toMatch(/^ngd_/);
    expect(d.protocol).toBe("generic");
    expect((await B().list(T(), W.hr)).items.find((x) => x.id === gid)).not.toHaveProperty("ingestToken");
    const [row] = (await ctx.admin.query(`SELECT ingest_token_hash FROM biometric_device WHERE id = $1`, [gid])).rows;
    expect(row.ingest_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.ingest_token_hash).not.toContain(token);
    // an ADMS device has no token, and cannot be given one
    await expect(B().rotateToken(T(), W.hr, deviceId)).rejects.toMatchObject({ status: 409 });
  });

  it("stores punches from normalized JSON, with offsets or device local time, and never doubles them", async () => {
    const res = await post({ punches: [
      { pin: "101", time: "2025-04-07T08:00:00+08:00", direction: "in" },
      { pin: "101", time: "2025-04-07 17:00:00", direction: "out" },
      { pin: "777", time: "2025-04-07T08:05:00Z" },
    ] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: 3, stored: 2, held: 1, duplicates: 0, bad: 0 });
    const mine = (await punches(W.emp.empId)).filter((p) => (p.punched_at as Date).toISOString().startsWith("2025-04-07"));
    expect(mine.map((p) => [p.direction, (p.punched_at as Date).toISOString(), p.source])).toEqual([
      ["in", "2025-04-07T00:00:00.000Z", "device"],
      ["out", "2025-04-07T09:00:00.000Z", "device"],
    ]);
    const again = await post({ punches: [{ pin: "101", time: "2025-04-07T08:00:00+08:00", direction: "in" }] });
    expect(await again.json()).toMatchObject({ stored: 0, duplicates: 1 });
  });

  it("refuses a missing, wrong, replaced or switched-off token, and a malformed body", async () => {
    expect((await post({ punches: [] }, null)).status).toBe(401);
    expect((await post({ punches: [] }, "Bearer ngd_nottherealone")).status).toBe(401);
    expect((await post({ punches: [{ pin: "bad pin", time: "2025-04-07T08:00:00Z" }] })).status).toBe(400);
    expect((await post({ punches: [{ pin: "101", time: "tomorrow" }] })).status).toBe(400);
    await B().update(T(), W.hr, gid, { active: false });
    expect((await post({ punches: [] })).status).toBe(401);
    await B().update(T(), W.hr, gid, { active: true });
    const old = token;
    token = (await B().rotateToken(T(), W.hr, gid)).ingestToken;
    expect((await post({ punches: [] }, `Bearer ${old}`)).status).toBe(401);
    expect((await post({ punches: [] })).status).toBe(200);
  });

  it("another company's HR cannot rotate this device's token", async () => {
    await expect(B().rotateToken(other.T.tenantId, other.hr, gid)).rejects.toMatchObject({ status: 404 });
  });
});
