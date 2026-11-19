#!/usr/bin/env node
// Interim, development-only: copy ONE demo company's data from the local PostgreSQL into a local
// Microsoft SQL Server database so it can be browsed in SSMS / Power BI. PostgreSQL stays the system
// of record (BRS D5); this is a one-way, throwaway snapshot. Refuses any tenant not marked is_demo.
//
//   node scripts/export-demo-to-mssql.mjs [tenant-slug]          (default: acme-demo)
//
// Env (all optional):
//   PG_URL        default postgres://northgate:northgate_dev@localhost:55433/northgate  (desktop stack, fake dev creds)
//   MSSQL_SERVER  default localhost   (Windows authentication via sqlcmd -E)
//   MSSQL_DB      default NorthgateHRIS_Demo  (dropped tables are recreated on every run)
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

const slug = process.argv[2] ?? "acme-demo";
const PG_URL = process.env.PG_URL ?? "postgres://northgate:northgate_dev@localhost:55433/northgate";
const SERVER = process.env.MSSQL_SERVER ?? "localhost";
const DB = process.env.MSSQL_DB ?? "NorthgateHRIS_Demo";
if (!/^[A-Za-z0-9_]+$/.test(DB)) throw new Error("MSSQL_DB may only contain letters, digits and _");

// Keep dates, timestamps, json and big numbers as the exact text PostgreSQL sends.
for (const oid of [1082, 1114, 1184, 3802, 114, 20, 1700]) pg.types.setTypeParser(oid, (v) => v);

const BATCH = 500; // rows per INSERT (SQL Server allows at most 1000)
const q = (id) => `[${id.replace(/]/g, "]]")}]`;
const str = (s) => `N'${String(s).replace(/'/g, "''")}'`;

function sqlType(c) {
  switch (c.udt_name) {
    case "uuid": return "UNIQUEIDENTIFIER";
    case "text": case "varchar": case "jsonb": case "json": return "NVARCHAR(MAX)";
    case "int4": return "INT";
    case "int2": return "SMALLINT";
    case "int8": return "BIGINT";
    case "bool": return "BIT";
    case "numeric": return c.numeric_precision ? `DECIMAL(${c.numeric_precision},${c.numeric_scale ?? 0})` : "DECIMAL(38,10)";
    case "date": return "DATE";
    case "timestamptz": return "DATETIMEOFFSET(6)";
    case "timestamp": return "DATETIME2(6)";
    case "bytea": return "VARBINARY(MAX)";
    default: return c.data_type === "ARRAY" ? "NVARCHAR(MAX)" : "NVARCHAR(MAX)";
  }
}

function literal(v, c) {
  if (v === null || v === undefined) return "NULL";
  switch (c.udt_name) {
    case "bool": return v ? "1" : "0";
    case "int2": case "int4": case "int8": case "numeric": return String(v);
    case "bytea": return v.length ? `0x${v.toString("hex")}` : "0x";
    case "timestamptz": return `'${String(v).replace(/([+-]\d\d)$/, "$1:00")}'`;
    case "uuid": case "date": case "timestamp": return `'${v}'`;
    default: return str(Array.isArray(v) || typeof v === "object" ? JSON.stringify(v) : v);
  }
}

const client = new pg.Client({ connectionString: PG_URL });
await client.connect();
try {
  const t = await client.query("select id, name, is_demo from tenant where slug = $1", [slug]);
  if (!t.rowCount) throw new Error(`No tenant with slug ${slug}`);
  if (!t.rows[0].is_demo) throw new Error(`Tenant ${slug} is not a demo tenant; refusing to copy it`);
  const tenantId = t.rows[0].id;

  const cols = (await client.query(
    `select c.table_name, c.column_name, c.data_type, c.udt_name, c.numeric_precision, c.numeric_scale, c.is_nullable
       from information_schema.columns c join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
      where c.table_schema = 'public'
        and c.table_name in (select table_name from information_schema.columns where table_schema = 'public' and column_name = 'tenant_id')
      order by c.table_name, c.ordinal_position`)).rows;
  const pks = (await client.query(
    `select tc.table_name, kcu.column_name from information_schema.table_constraints tc
       join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
      where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY' order by kcu.ordinal_position`)).rows;

  // Credentials and key material stay in PostgreSQL only: a browsing copy has no use for them.
  const SKIP = new Set(["auth_session", "refresh_token", "recovery_code", "api_client_token", "tenant_data_key"]);
  const tables = new Map();
  for (const c of cols.filter((c) => !SKIP.has(c.table_name))) (tables.get(c.table_name) ?? tables.set(c.table_name, []).get(c.table_name)).push(c);

  const out = [
    "SET NOCOUNT ON;",
    `IF DB_ID(N'${DB}') IS NULL CREATE DATABASE ${q(DB)};`,
    "GO",
    `USE ${q(DB)};`,
    "GO",
    ...[...SKIP].map((s) => `DROP TABLE IF EXISTS dbo.${q(s)};`),
  ];
  const counts = [];
  for (const [table, tcols] of tables) {
    const pk = pks.filter((p) => p.table_name === table).map((p) => p.column_name);
    const defs = tcols.map((c) => `${q(c.column_name)} ${sqlType(c)}${c.is_nullable === "NO" ? " NOT NULL" : " NULL"}`);
    if (pk.length) defs.push(`CONSTRAINT ${q(`PK_${table}`)} PRIMARY KEY (${pk.map(q).join(", ")})`);
    out.push(`IF OBJECT_ID(N'dbo.${table}', N'U') IS NOT NULL DROP TABLE dbo.${q(table)};`);
    out.push(`CREATE TABLE dbo.${q(table)} (\n  ${defs.join(",\n  ")}\n);`);

    const rows = (await client.query(`select * from ${client.escapeIdentifier(table)} where tenant_id = $1`, [tenantId])).rows;
    counts.push([table, rows.length]);
    const colList = tcols.map((c) => q(c.column_name)).join(", ");
    for (let i = 0; i < rows.length; i += BATCH) {
      const values = rows.slice(i, i + BATCH).map((r) => `(${tcols.map((c) => literal(r[c.column_name], c)).join(", ")})`);
      out.push(`INSERT INTO dbo.${q(table)} (${colList}) VALUES\n${values.join(",\n")};`);
    }
    out.push("GO");
  }

  const dir = mkdtempSync(join(tmpdir(), "hris-mssql-"));
  const file = join(dir, "load.sql");
  writeFileSync(file, out.join("\n"), "utf8");
  try {
    execFileSync("sqlcmd", ["-S", SERVER, "-E", "-C", "-b", "-f", "65001", "-i", file], { stdio: "inherit" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const total = counts.reduce((s, [, n]) => s + n, 0);
  console.log(`Copied tenant ${slug} (${t.rows[0].name}) into ${SERVER} / ${DB}: ${tables.size} tables, ${total} rows.`);
  for (const [name, n] of counts.filter(([, n]) => n > 0)) console.log(`  ${name.padEnd(32)} ${n}`);
} finally {
  await client.end();
}
