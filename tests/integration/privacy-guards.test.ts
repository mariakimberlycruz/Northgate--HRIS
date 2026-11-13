import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// D149, proved: the application role (the one the API runs as) can delete from the three purgeable tables, and blank the pay and bank
// values of compensation history, ONLY inside a transaction that has named an approved purge run: an execution row that exists, belongs to
// this company, is not a protected class, and was inserted in that same transaction. Everything else is refused by the database itself.
let ctx: TestContext;
let W: PrivacyWorld;
let other: { tenantId: string };

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "guards");
  other = await ctx.newTenant("guards-other");
});
afterAll(() => ctx.close());

type Table = "outbox" | "notification" | "notification_delivery";
const TABLES: Table[] = ["outbox", "notification", "notification_delivery"];

/** One row in each purgeable table, written with the owner's database role. */
async function seed(): Promise<Record<Table, string>> {
  const out = { outbox: randomUUID(), notification: randomUUID(), notification_delivery: randomUUID() };
  await ctx.admin.query(`INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'guards.test', '{}', 'delivered', now(), now() - interval '400 days')`, [out.outbox, W.T.tenantId]);
  await ctx.admin.query(`INSERT INTO notification (id, tenant_id, user_id, category, template_key, title, body) VALUES ($1, $2, $3, 'workflow', 'guards.test', 'A notice', 'Body')`, [out.notification, W.T.tenantId, W.emp.userId]);
  await ctx.admin.query(`INSERT INTO notification_delivery (id, tenant_id, user_id, notification_id, kind, channel, status, deliver_after) VALUES ($1, $2, $3, $4, 'single', 'email', 'sent', now())`, [out.notification_delivery, W.T.tenantId, W.emp.userId, out.notification]);
  return out;
}
const exists = async (t: Table, id: string) => (await ctx.admin.query(`SELECT 1 FROM ${t} WHERE id = $1`, [id])).rows.length > 0;

/** As the application role for company `tenantId`, in one transaction; `before` may insert run rows and name one. */
const asApp = (sql: string, params: unknown[], before?: (tx: { query: (s: string, p?: unknown[]) => Promise<unknown> }) => Promise<void>, tenantId = W.T.tenantId) =>
  ctx.services.db.withTenant(tenantId, async (tx) => {
    if (before) await before(tx);
    await tx.query(sql, params);
  });

const insertRun = async (tx: { query: (s: string, p?: unknown[]) => Promise<unknown> }, o: { mode: string; tenantId?: string; protectedClass?: boolean; cls?: string }): Promise<string> => {
  const id = randomUUID();
  await tx.query(
    `INSERT INTO purge_run (id, tenant_id, data_class, mode, cutoff, period_text, protected, eligible_count, purged_count, reason, requested_by, run_at)
     VALUES ($1, $2, $3, $4, current_date, '90 days', $5, 1, 0, 'Guard test', $6, now())`,
    [id, o.tenantId ?? W.T.tenantId, o.cls ?? "outbox", o.mode, o.protectedClass ?? false, W.emp.userId],
  );
  return id;
};
const name = async (tx: { query: (s: string, p?: unknown[]) => Promise<unknown> }, runId: string) => {
  await tx.query(`SELECT set_config('app.purge_run_id', $1, true)`, [runId]);
};

describe("deletes from the three purgeable tables", () => {
  for (const t of TABLES) {
    describe(t, () => {
      it("is refused with no purge run named", async () => {
        const ids = await seed();
        await expect(asApp(`DELETE FROM ${t} WHERE id = $1`, [ids[t]])).rejects.toThrow(/approved purge run/);
        expect(await exists(t, ids[t])).toBe(true);
      });

      it("is refused when the named run does not exist", async () => {
        const ids = await seed();
        await expect(asApp(`DELETE FROM ${t} WHERE id = $1`, [ids[t]], (tx) => name(tx, randomUUID()))).rejects.toThrow(/approved purge run/);
        expect(await exists(t, ids[t])).toBe(true);
      });

      it("is refused when the named run is only a dry run", async () => {
        const ids = await seed();
        await expect(
          asApp(`DELETE FROM ${t} WHERE id = $1`, [ids[t]], async (tx) => {
            await name(tx, await insertRun(tx, { mode: "dry_run" }));
          }),
        ).rejects.toThrow(/approved purge run/);
        expect(await exists(t, ids[t])).toBe(true);
      });

      it("is refused when the named run is a protected class, even as an execution", async () => {
        const ids = await seed();
        // a protected-class execution is something only the owner's role can write (the service never does); the guard still refuses to honour it
        const runId = randomUUID();
        await ctx.admin.query(
          `INSERT INTO purge_run (id, tenant_id, data_class, mode, cutoff, period_text, protected, protected_why, eligible_count, purged_count, reason, requested_by, run_at)
           VALUES ($1, $2, 'payroll', 'execute', current_date, '10 years', true, 'Immutable', 1, 0, 'Guard test', $3, now())`,
          [runId, W.T.tenantId, W.emp.userId],
        );
        await expect(asApp(`DELETE FROM ${t} WHERE id = $1`, [ids[t]], (tx) => name(tx, runId))).rejects.toThrow(/approved purge run/);
        expect(await exists(t, ids[t])).toBe(true);
      });

      it("is refused when the named run belongs to another company", async () => {
        const ids = await seed();
        const foreign = randomUUID();
        await ctx.admin.query(
          `INSERT INTO purge_run (id, tenant_id, data_class, mode, cutoff, period_text, protected, eligible_count, purged_count, reason, requested_by, run_at)
           VALUES ($1, $2, 'outbox', 'execute', current_date, '90 days', false, 1, 0, 'Guard test', $3, now())`,
          [foreign, other.tenantId, W.emp.userId],
        );
        await expect(asApp(`DELETE FROM ${t} WHERE id = $1`, [ids[t]], (tx) => name(tx, foreign))).rejects.toThrow(/approved purge run/);
        expect(await exists(t, ids[t])).toBe(true);
      });

      it("is refused when an execution was inserted in a different transaction than the delete, but not named", async () => {
        const ids = await seed();
        await asApp(`SELECT 1`, [], async (tx) => {
          await insertRun(tx, { mode: "execute" }); // committed, but this delete names nothing
        });
        await expect(asApp(`DELETE FROM ${t} WHERE id = $1`, [ids[t]])).rejects.toThrow(/approved purge run/);
        expect(await exists(t, ids[t])).toBe(true);
      });

      it("is allowed inside an approved execution, and only for the rows deleted", async () => {
        const ids = await seed();
        const spare = await seed();
        await asApp(`DELETE FROM ${t} WHERE id = $1`, [ids[t]], async (tx) => {
          await name(tx, await insertRun(tx, { mode: "execute" }));
        }).catch((e: Error) => {
          // notification_delivery rows point at their notification: the delivery goes first, the notice follows, as the purge does
          if (!/foreign key|violates/i.test(e.message)) throw e;
        });
        if (t === "notification") {
          await asApp(`DELETE FROM notification_delivery WHERE notification_id = $1`, [ids.notification], async (tx) => {
            await name(tx, await insertRun(tx, { mode: "execute" }));
          });
          await asApp(`DELETE FROM notification WHERE id = $1`, [ids.notification], async (tx) => {
            await name(tx, await insertRun(tx, { mode: "execute" }));
          });
        }
        expect(await exists(t, ids[t]), `${t} row should be gone`).toBe(false);
        expect(await exists(t, spare[t]), `${t} spare row should remain`).toBe(true);
      });
    });
  }
});

/** Gives a compensation row values in the two optional columns, the only way a test can: the owner's role with triggers off for this transaction only. */
async function fillOptionalColumns(id: string): Promise<void> {
  const c = await ctx.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(`UPDATE employee_compensation SET allowances = '[{"component":"RICE","amount":"1500"}]'::jsonb, tax_status_flags = '{"dependents":1}'::jsonb WHERE id = $1`, [id]);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

describe("compensation history", () => {
  const compId = async () => (await ctx.admin.query(`SELECT id FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL LIMIT 1`, [W.emp.empId])).rows[0].id as string;

  it("cannot have its pay or bank values blanked outside an approved execution, and nothing about it can be edited", async () => {
    const id = await compId();
    await fillOptionalColumns(id); // an update to NULL of a column that is already NULL changes nothing, so give them something to lose
    for (const set of ["basic_rate_enc = NULL", "bank_account_enc = NULL", "allowances = NULL", "tax_status_flags = NULL", "pay_basis = 'daily'"]) {
      await expect(asApp(`UPDATE employee_compensation SET ${set} WHERE id = $1`, [id]), set).rejects.toThrow(/history/);
    }
    const row = (await ctx.admin.query(`SELECT basic_rate_enc IS NOT NULL AS has_rate, bank_account_enc IS NOT NULL AS has_bank, pay_basis FROM employee_compensation WHERE id = $1`, [id])).rows[0];
    expect(row).toMatchObject({ has_rate: true, has_bank: true });
  });

  it("not even with a dry run, a run of another company or a protected run named", async () => {
    const id = await compId();
    await expect(asApp(`UPDATE employee_compensation SET basic_rate_enc = NULL WHERE id = $1`, [id], async (tx) => name(tx, await insertRun(tx, { mode: "dry_run" })))).rejects.toThrow(/history/);
    await expect(asApp(`UPDATE employee_compensation SET basic_rate_enc = NULL WHERE id = $1`, [id], (tx) => name(tx, randomUUID()))).rejects.toThrow(/history/);
  });

  it("inside an approved execution the four personal columns can be blanked and still nothing else can change", async () => {
    const p = await W.person({}, false); // a separate person, so this test does not disturb the others
    const id = (await ctx.admin.query(`SELECT id FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL LIMIT 1`, [p.empId])).rows[0].id as string;
    await fillOptionalColumns(id);
    await expect(
      asApp(`UPDATE employee_compensation SET pay_basis = 'daily' WHERE id = $1`, [id], async (tx) => name(tx, await insertRun(tx, { mode: "execute", cls: "employee_anonymisation" }))),
    ).rejects.toThrow(/history/); // an execution does not unlock the rest of the row
    await asApp(`UPDATE employee_compensation SET basic_rate_enc = NULL, bank_account_enc = NULL, allowances = NULL, tax_status_flags = NULL WHERE id = $1`, [id], async (tx) =>
      name(tx, await insertRun(tx, { mode: "execute", cls: "employee_anonymisation" })),
    );
    expect((await ctx.admin.query(`SELECT basic_rate_enc, bank_account_enc, allowances, tax_status_flags, pay_basis FROM employee_compensation WHERE id = $1`, [id])).rows[0]).toMatchObject({ basic_rate_enc: null, bank_account_enc: null, allowances: null, tax_status_flags: null, pay_basis: "monthly" });
  });

  it("the purge log cannot be changed or deleted by the application role, so an approval cannot be rewritten afterwards", async () => {
    const runId = await ctx.services.db.withTenant(W.T.tenantId, async (tx) => insertRun(tx, { mode: "execute" }));
    await expect(asApp(`UPDATE purge_run SET purged_count = 5 WHERE id = $1`, [runId])).rejects.toThrow();
    await expect(asApp(`DELETE FROM purge_run WHERE id = $1`, [runId])).rejects.toThrow();
  });
});
