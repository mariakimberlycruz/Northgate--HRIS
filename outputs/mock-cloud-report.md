# Mock cloud report (Block 15, mock-cloud edition), 2026-11-12

There is **no Azure or AWS account**. Block 15 was therefore run against mock clouds: the part of the pilot that needs a real customer, specialist or DPO was not attempted. This report says exactly what was built, what the mocks prove, and what they do not.

## What was built

| Item | State |
|---|---|
| **AWS KMS adapter** (`platform/adapters/src/kms/aws.ts`) | Wraps and unwraps tenant data keys with a KMS key (Encrypt/Decrypt, encryption context binds the blob to this application, key id passed on unwrap). Credentials come from the usual AWS chain (role), never from config; keys in config exist only for the mock |
| **Azure Key Vault adapter** (`.../kms/azure.ts`) | Wraps and unwraps through the Key Vault REST API (RSA-OAEP-256, api-version 7.4), no Azure SDK. The blob records the exact key version, so the vault key can rotate and old blobs still open. It will only ever send its token to the configured vault: an address smuggled into a stored blob is refused. https required. Token from the host's managed identity, or an injected provider |
| **Master key re-wrap** (`platform/tenant/src/rewrap.ts`, `infra/ops/rewrap-master-key.mjs`) | Moves every company's data keys from one master to another (local to cloud, cloud to cloud, rotation). The data keys do not change, so nothing encrypted is touched. Per key: open with the old master, wrap with the new, open again and compare, then replace. One company is one transaction with its audit entry (`tenant.master_key_rewrapped`, provider names only). Dry run. Resumable. A key neither master can open stops the run |
| **Configuration** | `KMS_PROVIDER=aws-kms` needs `AWS_KMS_KEY_ID`, `AWS_REGION` (optional `AWS_KMS_ENDPOINT` for a mock); `azure-key-vault` needs `AZURE_KEY_VAULT_URL`, `AZURE_KEY_NAME`. Missing settings stop the service at start-up. Same settings for the API and the worker |
| **Mock AWS** | `nsmithuk/local-kms` (real AWS KMS wire protocol), two **fake** seeded keys, compose profile `mockcloud`, port 4599, also started in CI. Override file `infra/mockcloud/docker-compose.aws-kms.yml` runs the whole stack on it |
| **Mock Azure** | A stand-in written for the tests (`tests/integration/mock-keyvault.ts`): no free Key Vault emulator exists |

## What was proven (all with fake keys)

- 13 adapter and re-wrap tests (`tests/integration/kms-cloud.test.ts`) and 1 config test pass: round trips, another key cannot open a blob, damaged blobs refused, encryption-context binding, fails fast and without leaking the key when the service is down, vault key rotation, wrong token, forged address, plain http refused, dry run changes nothing, re-wrap is repeatable, old data still reads afterwards and the old master no longer opens the keys, a failed verify leaves the row as it was, audit row has names only.
- **On the real dev database** (14 companies): dry run, re-wrap local to the AWS mock, API, worker and scheduler restarted on it, 20 seconds of the 100-user load plus MFA sign-in through it with 0 server errors and 31 decrypt calls through the mock, the restore drill passed on it (83 tables, 81,895 rows, 3 locked runs and 1,002 people recomputed and matched, 1,003 stored objects decrypted; `outputs/dr-drill-2026-11-12T15-34-46-520Z.json`), then re-wrapped back to the local key and the default stack restored (restore drill passed again).

## What the mocks do NOT prove

- Anything about the real Azure Key Vault or AWS KMS: IAM and role set-up, key policies, network access (private endpoints), throttling and quotas, latency, cost, key rotation settings, regional behaviour, error shapes not mocked. The Azure stand-in uses the documented request and response shapes **as I understood them**; a real vault may differ (for example key types and algorithm names, the token audience, the managed identity endpoint for each Azure host type: App Service, Container Apps, AKS workload identity are all untested).
- Backup and recovery of the master key itself (soft delete, purge protection, multi-region keys).
- That the managed identity or role has the least privilege needed (wrap and unwrap on one key, nothing else).

## To do on the first real account (checklist)

1. Create one key per environment; enable purge protection and soft delete (Azure) or key deletion window and multi-region replica (AWS); least-privilege role for the API and the worker (wrap/unwrap only, on that key).
2. Run `kms-cloud.test.ts`-equivalent checks against it: a round trip, then `rewrap-master-key.mjs --dry-run`, then the real run on a copy of the data first.
3. Confirm the Azure request shapes and token flow; fix the adapter where the real service differs; AWS likewise.
4. Repeat the restore drill and the point-in-time drill on the cloud database; add the key to the DR plan.
5. Set key rotation (cloud rotation of the master) and use `rewrap-master-key.mjs` to move to a new key version if the provider requires it.
6. Then close security review O2 for real.

## Still open from Block 14 (unchanged)

Third-party pen test (decided later); privacy tooling P2 to P6 (before real data); DPO; payroll specialist; rate limits at the edge; web headers; first GitHub Actions run (the pipeline now also starts the KMS mock; unproven).
