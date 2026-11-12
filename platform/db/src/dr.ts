// Checks a restored database against its source (BRS 7.3, AC-32): every table has the same number of rows and the same content hash, the
// shape of the schema is the same, and row-level security is still switched on and forced where it was. Pure over a query function, so
// the restore drill and the tests use the same code.

export interface Queryable {
  query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, any>> }>;
}

export interface TableFingerprint {
  rows: number;
  /** MD5 of every row's text, in a fixed order: equal when and only when the contents are equal. */
  hash: string;
}
export interface DbFingerprint {
  tables: Record<string, TableFingerprint>;
  /** MD5 of the list of tables, columns, types and nullability. */
  schemaHash: string;
  /** Tables that have row-level security on, and the ones that force it. */
  rls: { enabled: string[]; forced: string[] };
  policies: number;
  migrations: string[];
}

const NAME = /^[a-z_][a-z0-9_]*$/;

export async function fingerprint(db: Queryable): Promise<DbFingerprint> {
  const tableRows = (await db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).rows;
  const tables: Record<string, TableFingerprint> = {};
  for (const { tablename } of tableRows) {
    const t = String(tablename);
    if (!NAME.test(t)) throw new Error(`unexpected table name ${t}`);
    const r = (await db.query(`SELECT count(*)::int AS n, COALESCE(md5(string_agg(x::text, E'\\n' ORDER BY x::text)), '') AS h FROM "${t}" x`)).rows[0]!;
    tables[t] = { rows: Number(r["n"]), hash: String(r["h"]) };
  }
  const schemaHash = String(
    (await db.query(`SELECT md5(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable, ',' ORDER BY table_name, column_name)) AS h FROM information_schema.columns WHERE table_schema = 'public'`)).rows[0]!["h"],
  );
  const rls = (await db.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`)).rows;
  const policies = Number((await db.query(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public'`)).rows[0]!["n"]);
  const migrations = (await db.query(`SELECT name FROM schema_migrations ORDER BY name`).catch(() => ({ rows: [] }))).rows.map((r) => String(r["name"]));
  return {
    tables,
    schemaHash,
    rls: { enabled: rls.filter((r) => r["relrowsecurity"]).map((r) => String(r["relname"])), forced: rls.filter((r) => r["relforcerowsecurity"]).map((r) => String(r["relname"])) },
    policies,
    migrations,
  };
}

export interface Difference {
  what: string;
  source: string;
  restored: string;
}
export interface Comparison {
  ok: boolean;
  tables: number;
  rows: number;
  differences: Difference[];
}

export function compareFingerprints(source: DbFingerprint, restored: DbFingerprint): Comparison {
  const differences: Difference[] = [];
  const names = new Set([...Object.keys(source.tables), ...Object.keys(restored.tables)]);
  let rows = 0;
  for (const name of [...names].sort()) {
    const a = source.tables[name];
    const b = restored.tables[name];
    if (!a || !b) {
      differences.push({ what: `table ${name}`, source: a ? "present" : "missing", restored: b ? "present" : "missing" });
      continue;
    }
    rows += a.rows;
    if (a.rows !== b.rows) differences.push({ what: `rows in ${name}`, source: String(a.rows), restored: String(b.rows) });
    else if (a.hash !== b.hash) differences.push({ what: `content of ${name}`, source: a.hash, restored: b.hash });
  }
  if (source.schemaHash !== restored.schemaHash) differences.push({ what: "schema (tables, columns, types)", source: source.schemaHash, restored: restored.schemaHash });
  for (const key of ["enabled", "forced"] as const) {
    const lost = source.rls[key].filter((t) => !restored.rls[key].includes(t));
    if (lost.length > 0) differences.push({ what: `row-level security ${key}`, source: source.rls[key].length + " tables", restored: `lost on ${lost.join(", ")}` });
  }
  if (source.policies !== restored.policies) differences.push({ what: "row-level security policies", source: String(source.policies), restored: String(restored.policies) });
  if (source.migrations.join() !== restored.migrations.join()) differences.push({ what: "applied migrations", source: source.migrations.join(","), restored: restored.migrations.join(",") });
  return { ok: differences.length === 0, tables: names.size, rows, differences };
}
