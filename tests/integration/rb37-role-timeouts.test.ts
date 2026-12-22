// RB-37 step 6: the application roles carry a statement timeout, so one runaway query cannot hold the database.
import pg from "pg";
import { describe, expect, it } from "vitest";
import { testUrls } from "./harness";

describe("database role limits (RB-37)", () => {
  it("app, platform and worker roles have statement and idle-in-transaction timeouts", async () => {
    const c = new pg.Client({ connectionString: testUrls.admin });
    await c.connect();
    try {
      const { rows } = await c.query(`SELECT rolname, rolconfig FROM pg_roles WHERE rolname IN ('northgate_app','northgate_platform','northgate_worker') ORDER BY rolname`);
      const cfg = Object.fromEntries(rows.map((r: { rolname: string; rolconfig: string[] | null }) => [r.rolname, r.rolconfig ?? []]));
      expect(cfg["northgate_app"]).toEqual(expect.arrayContaining(["statement_timeout=60s", "idle_in_transaction_session_timeout=5min"]));
      expect(cfg["northgate_platform"]).toEqual(expect.arrayContaining(["statement_timeout=60s", "idle_in_transaction_session_timeout=5min"]));
      expect(cfg["northgate_worker"]).toEqual(expect.arrayContaining(["statement_timeout=10min", "idle_in_transaction_session_timeout=5min"]));
    } finally {
      await c.end();
    }
  });
  it("a query past the limit is cancelled for the app role", async () => {
    const c = new pg.Client({ connectionString: testUrls.app });
    await c.connect();
    try {
      await c.query("SET statement_timeout = '200ms'"); // same mechanism, shorter, so the test is quick
      await expect(c.query("SELECT pg_sleep(1)")).rejects.toThrow(/statement timeout/);
    } finally {
      await c.end();
    }
  });
});
