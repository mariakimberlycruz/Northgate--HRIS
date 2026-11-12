import { describe, expect, it } from "vitest";
import { compareFingerprints, fingerprint, type DbFingerprint, type Queryable } from "./dr.js";

const fp = (over: Partial<DbFingerprint> = {}): DbFingerprint => ({
  tables: { employee: { rows: 3, hash: "aaa" }, payroll_line: { rows: 10, hash: "bbb" } },
  schemaHash: "s1", rls: { enabled: ["employee", "payroll_line"], forced: ["employee", "payroll_line"] }, policies: 2, migrations: ["0001", "0002"], ...over,
});

describe("comparing a restored database with its source", () => {
  it("equal fingerprints pass, and report how much was checked", () => {
    expect(compareFingerprints(fp(), fp())).toEqual({ ok: true, tables: 2, rows: 13, differences: [] });
  });

  it("names every kind of damage: a missing table, a lost row, changed content, a changed schema, lost row-level security, a missing migration", () => {
    const bad = fp({
      tables: { employee: { rows: 2, hash: "aaa" }, payroll_line: { rows: 10, hash: "ccc" }, extra: { rows: 0, hash: "" } },
      schemaHash: "s2", rls: { enabled: ["employee"], forced: [] }, policies: 1, migrations: ["0001"],
    });
    const c = compareFingerprints(fp(), bad);
    expect(c.ok).toBe(false);
    const what = c.differences.map((d) => d.what);
    expect(what).toEqual(expect.arrayContaining(["rows in employee", "content of payroll_line", "table extra", "schema (tables, columns, types)", "row-level security enabled", "row-level security forced", "row-level security policies", "applied migrations"]));
    const gone = compareFingerprints(fp(), fp({ tables: { employee: { rows: 3, hash: "aaa" } } }));
    expect(gone.differences).toEqual([{ what: "table payroll_line", source: "present", restored: "missing" }]);
  });

  it("a changed byte shows up even when the row count is the same", () => {
    const c = compareFingerprints(fp(), fp({ tables: { employee: { rows: 3, hash: "aab" }, payroll_line: { rows: 10, hash: "bbb" } } }));
    expect(c.differences).toEqual([{ what: "content of employee", source: "aaa", restored: "aab" }]);
  });
});

describe("taking a fingerprint", () => {
  it("asks for every table in a fixed order, and refuses a table name it does not trust", async () => {
    const seen: string[] = [];
    const db: Queryable = {
      async query(sql) {
        seen.push(sql);
        if (sql.includes("FROM pg_tables")) return { rows: [{ tablename: "employee" }, { tablename: "tenant" }] };
        if (sql.includes("count(*)::int AS n, COALESCE")) return { rows: [{ n: 2, h: "h" }] };
        if (sql.includes("information_schema.columns")) return { rows: [{ h: "schema" }] };
        if (sql.includes("FROM pg_class")) return { rows: [{ relname: "employee", relrowsecurity: true, relforcerowsecurity: true }, { relname: "tenant", relrowsecurity: false, relforcerowsecurity: false }] };
        if (sql.includes("pg_policies")) return { rows: [{ n: 1 }] };
        return { rows: [{ name: "0001" }] };
      },
    };
    const f = await fingerprint(db);
    expect(f.tables).toEqual({ employee: { rows: 2, hash: "h" }, tenant: { rows: 2, hash: "h" } });
    expect(f.rls).toEqual({ enabled: ["employee"], forced: ["employee"] });
    expect(f.policies).toBe(1);
    expect(f.migrations).toEqual(["0001"]);
    expect(seen.filter((s) => s.includes("ORDER BY x::text")).length).toBe(2); // rows are hashed in a fixed order
    const evil: Queryable = { query: async (sql) => (sql.includes("FROM pg_tables") ? { rows: [{ tablename: 'x"; DROP TABLE y; --' }] } : { rows: [] }) };
    await expect(fingerprint(evil)).rejects.toThrowError(/unexpected table name/);
  });
});
