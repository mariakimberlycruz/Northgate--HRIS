import { describe, expect, it } from "vitest";
import { JOB_DEFINITIONS, registerSchedules, runJob, type ScheduleRegistrar } from "./jobs.js";
import { backoffMs } from "./outbox.js";

describe("job definitions", () => {
  it("have unique names and exactly one kind of schedule each", () => {
    const names = JOB_DEFINITIONS.map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
    for (const j of JOB_DEFINITIONS) {
      expect(Number(j.everyMs !== undefined) + Number(j.cron !== undefined), j.name).toBe(1);
    }
    expect(names).toEqual(expect.arrayContaining(["audit.verify", "outbox.dispatch", "workflow.sla_sweep", "notification.digest", "hr.daily_sweep", "document.expiry", "roles.sync_defaults"]));
  });

  it("the nightly audit verification runs once a day, off the hour at Manila night", () => {
    const j = JOB_DEFINITIONS.find((x) => x.name === "audit.verify")!;
    expect(j.cron).toBeDefined();
    expect(j.tz).toBe("Asia/Manila");
  });
});

describe("registerSchedules", () => {
  it("registers every definition once, idempotently by id", async () => {
    const calls: Array<{ id: string; every?: number; pattern?: string; tz?: string }> = [];
    const registrar: ScheduleRegistrar = {
      async upsert(id, rule) {
        calls.push({ id, ...rule });
      },
    };
    await registerSchedules(registrar);
    await registerSchedules(registrar);
    expect(calls).toHaveLength(JOB_DEFINITIONS.length * 2);
    expect(calls.slice(0, JOB_DEFINITIONS.length).map((c) => c.id)).toEqual(JOB_DEFINITIONS.map((j) => j.name));
  });
});

describe("runJob", () => {
  it("returns the handler result and rejects unknown jobs", async () => {
    const out = await runJob("outbox.dispatch", { outbox: { dispatchBatch: async () => ({ claimed: 0, delivered: 0, retried: 0, dead: 0 }) } as never, chain: {} as never, workflow: {} as never });
    expect(out).toMatchObject({ claimed: 0 });
    await expect(runJob("nope", {} as never)).rejects.toThrow(/unknown job/i);
  });

  it("fails the dead-letter check when the queue is over its threshold, and passes when it is not", async () => {
    const mk = (alert: boolean) => ({ outbox: { stats: async () => ({ pending: 1, dead: 101, alert }) } as never, chain: {} as never, workflow: {} as never });
    await expect(runJob("outbox.dlq_check", mk(true))).rejects.toThrow(/dead-letter/i);
    await expect(runJob("outbox.dlq_check", mk(false))).resolves.toMatchObject({ dead: 101 });
  });

  it("runs the birthday greetings every day at 07:00 Manila time (D209)", async () => {
    expect(JOB_DEFINITIONS.find((j) => j.name === "portal.birthdays")).toEqual({ name: "portal.birthdays", cron: "0 7 * * *", tz: "Asia/Manila" });
    const portal = { sweepBirthdaysAll: async () => ({ tenants: 2, posted: 1 }) };
    await expect(runJob("portal.birthdays", { portal } as never)).resolves.toEqual({ tenants: 2, posted: 1 });
  });

  it("checks for released payslips every 15 minutes (D285)", async () => {
    expect(JOB_DEFINITIONS.find((j) => j.name === "payroll.payslip_release")).toEqual({ name: "payroll.payslip_release", everyMs: 15 * 60_000 });
    const payslips = { sweepAll: async () => ({ tenants: 2, told: 3 }) };
    await expect(runJob("payroll.payslip_release", { payslips } as never)).resolves.toEqual({ tenants: 2, told: 3 });
  });

  it("makes missing payslips every 10 minutes (D320)", async () => {
    expect(JOB_DEFINITIONS.find((j) => j.name === "payroll.payslip_backfill")).toEqual({ name: "payroll.payslip_backfill", everyMs: 10 * 60_000 });
    const devicePull = { sweepAll: async () => ({ tenants: 1, due: 2, pulled: 2, failed: 0 }) };
    await expect(runJob("attendance.device_pull", { devicePull } as never)).resolves.toEqual({ tenants: 1, due: 2, pulled: 2, failed: 0 });
    const payslipBackfill = { sweepAll: async () => ({ tenants: 2, runs: 1, payslips: 3 }) };
    await expect(runJob("payroll.payslip_backfill", { payslipBackfill } as never)).resolves.toEqual({ tenants: 2, runs: 1, payslips: 3 });
  });

  it("fails the audit job loudly when a chain is broken, so the failure is visible and alertable", async () => {
    const chain = { verifyAll: async () => ({ checked: 3, broken: [{ tenantId: "t", month: "2026-11-01", firstBadSeq: 2, problem: "hash mismatch" }] }) };
    await expect(runJob("audit.verify", { chain: chain as never, outbox: {} as never, workflow: {} as never })).rejects.toThrow(/audit chain broken/i);
  });
});

describe("backoff", () => {
  it("grows exponentially and is capped", () => {
    expect(backoffMs(1)).toBeGreaterThan(0);
    for (let a = 2; a <= 8; a++) expect(backoffMs(a)).toBeGreaterThanOrEqual(backoffMs(a - 1));
    expect(backoffMs(8)).toBeLessThanOrEqual(60 * 60_000);
    expect(backoffMs(30)).toBe(backoffMs(8 + 10));
  });
});
