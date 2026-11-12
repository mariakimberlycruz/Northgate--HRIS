// Moves every company's wrapped data keys from one master key to another: local -> AWS KMS or Azure Key Vault, one cloud key -> another,
// or a rotation to a new key in the same service. The data keys do not change, so nothing encrypted is touched and nothing stops.
// Resumable: a key already under the new master is left alone. A key that neither master can open stops the run.
//
//   FROM_KMS_PROVIDER=local FROM_KMS_LOCAL_MASTER_KEY=<base64> \
//   TO_KMS_PROVIDER=aws-kms TO_AWS_KMS_KEY_ID=alias/northgate TO_AWS_REGION=ap-southeast-1 \
//   node infra/ops/rewrap-master-key.mjs --dry-run        # check everything, change nothing
//   ... same variables ... node infra/ops/rewrap-master-key.mjs
//
// FROM_ and TO_ prefix the same variable names the API uses (AWS_KMS_KEY_ID, AWS_REGION, AWS_KMS_ENDPOINT, AZURE_KEY_VAULT_URL,
// AZURE_KEY_NAME). For Azure from a workstation, put a vault token in FROM_/TO_AZURE_ACCESS_TOKEN (`az account get-access-token`); on an
// Azure host the managed identity is used. AWS credentials come from the usual AWS environment or role. Database: DATABASE_URL and
// DATABASE_PLATFORM_URL as for the API. Stop the API, worker and scheduler's key use is NOT required, but switch their KMS settings to the
// new provider straight after the run (docs/runbooks/key-rotation.md).
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dist = (p) => import(pathToFileURL(join(root, p)).href);
const dryRun = process.argv.includes("--dry-run");

const { Db } = await dist("platform/db/dist/index.js");
const { createKms, kmsOptionsFromEnv } = await dist("platform/adapters/dist/index.js");
const { rewrapDataKeys } = await dist("platform/tenant/dist/index.js");

function side(prefix) {
  const provider = process.env[`${prefix}KMS_PROVIDER`];
  if (!["local", "aws-kms", "azure-key-vault"].includes(provider ?? "")) throw new Error(`${prefix}KMS_PROVIDER must be local, aws-kms or azure-key-vault`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
  const opts = kmsOptionsFromEnv(provider, env, env["KMS_LOCAL_MASTER_KEY"]);
  if (provider === "azure-key-vault" && env["AZURE_ACCESS_TOKEN"]) opts.azure.tokenProvider = async () => env["AZURE_ACCESS_TOKEN"];
  return { provider, kms: createKms(provider, opts) };
}

const from = side("FROM_");
const to = side("TO_");
const db = new Db({ appUrl: process.env.DATABASE_URL, platformUrl: process.env.DATABASE_PLATFORM_URL });
try {
  const r = await rewrapDataKeys(db, from.kms, to.kms, { dryRun, now: new Date(), fromName: from.provider, toName: to.provider });
  console.log(JSON.stringify({ ...r, from: from.provider, to: to.provider }));
  if (dryRun) console.log("Dry run: every key was opened with the old master, wrapped with the new one and opened again. Nothing was changed.");
  else console.log("Done. Switch the API, worker and scheduler to the new KMS settings now.");
} catch (e) {
  console.error(`FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  await db.close?.();
}
