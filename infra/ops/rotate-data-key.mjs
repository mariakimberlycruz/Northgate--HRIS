// Adds the next data key version for one company (or every company) and records it in that company's audit log.
// Old data is not re-encrypted: it keeps its key version and still reads. New writes use the new key.
//   node infra/ops/rotate-data-key.mjs <tenant-slug>        # one company
//   node infra/ops/rotate-data-key.mjs --all                # every active customer company
// Needs the same environment as the API (database owner-level URLs and the KMS settings); see docs/runbooks/key-rotation.md.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dist = (p) => import(pathToFileURL(join(root, p)).href);
const arg = process.argv[2];
if (!arg) { console.error("usage: rotate-data-key.mjs <tenant-slug> | --all"); process.exit(2); }

const { buildServices } = await dist("apps/api/dist/compose.js");
const { rotateTenantDataKey } = await dist("platform/tenant/dist/index.js");
const { createStorage } = await dist("platform/adapters/dist/index.js");
void createRequire;
const key = process.env.KMS_LOCAL_MASTER_KEY;
if (!key) { console.error("KMS_LOCAL_MASTER_KEY is not set (local KMS). With a cloud KMS, set the provider variables instead."); process.exit(2); }
const s = buildServices({
  appUrl: process.env.DATABASE_URL_APP ?? "postgres://northgate_app:northgate_app_dev@localhost:5432/northgate",
  platformUrl: process.env.DATABASE_URL_PLATFORM ?? "postgres://northgate_platform:northgate_platform_dev@localhost:5432/northgate",
  jwtSecret: "not-used-by-this-script-0123456789abcdef0123",
  kmsMasterKey: Buffer.from(key, "base64"),
  storage: createStorage("s3", { endpoint: "http://localhost:8333", bucket: "northgate-documents", region: "us-east-1", accessKeyId: "x", secretAccessKey: "x" }),
});
try {
  const tenants = await s.db.withPlatform((tx) => tx.query(
    arg === "--all" ? `SELECT id, slug FROM tenant WHERE kind = 'customer' AND status = 'active' AND deleted_at IS NULL ORDER BY slug` : `SELECT id, slug FROM tenant WHERE slug = $1 AND kind = 'customer' AND deleted_at IS NULL`,
    arg === "--all" ? [] : [arg],
  ));
  if (tenants.length === 0) { console.error("no matching company"); process.exitCode = 1; }
  for (const t of tenants) {
    const r = await s.db.withTenant(t.id, (tx) => rotateTenantDataKey(tx, s.kms, t.id, null, new Date()));
    console.log(`${t.slug}: data key version ${r.from} -> ${r.to}`);
  }
} finally {
  await s.close();
}
