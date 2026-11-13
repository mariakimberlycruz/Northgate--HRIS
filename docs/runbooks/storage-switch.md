# Runbook: object storage providers (S3-compatible and Azure Blob)

DRAFT, 2026-11-14. Object storage holds the encrypted documents, payslips and report exports, and the erasure ledger (docs/runbooks/restore-and-replay.md). Everything goes through one adapter (`StorageAdapter`: ensure the bucket or container exists, put, get, delete, list); no service imports a provider's own library.

## The providers

| `STORAGE_PROVIDER` | What it is | Local stand-in |
|---|---|---|
| `s3` | Any S3-compatible service: AWS S3, SeaweedFS | SeaweedFS (in the default compose stack) |
| `azure` | Azure Blob storage | Azurite, a free Azure emulator (compose profile `mockcloud`) |

Both providers keep the same rules, because the adapter on top is the same code: a key is **never overwritten**, keys and prefixes that could escape their folder are refused, a delete **removes the object for good** (on a bucket or account that keeps versions, every version and marker too; deleting what is not there is not an error), and a delete the server accepted but that did not take effect is an error.

## Settings

| For | Setting |
|---|---|
| both | `STORAGE_PROVIDER`, `STORAGE_BUCKET` (for Azure: the **blob container** name) |
| `s3` | `STORAGE_ENDPOINT` (omit for AWS), `STORAGE_REGION`, and the secrets `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` |
| `azure` | `STORAGE_AZURE_ACCOUNT` (the account name), `STORAGE_ENDPOINT` (optional; Azurite: `http://azurite:10000/devstoreaccount1`; real Azure defaults to `https://<account>.blob.core.windows.net`), and the secret `STORAGE_AZURE_ACCOUNT_KEY` |

Secrets are read through the secrets provider (Key Vault or Secrets Manager in a real environment), never from the configuration file. The api, the worker and the restore tool all build the store from the same function, so they cannot disagree.

## Trying Azure locally (no Azure account)

```
docker compose --profile mockcloud up -d azurite
docker compose -f docker-compose.yml -f infra/mockcloud/docker-compose.azure-storage.yml up -d api worker scheduler
```

The account name and key in `infra/mockcloud/docker-compose.azure-storage.yml` are Azurite's published development ones: fake and public. Files already stored in SeaweedFS are **not** copied over (see below): start from a fresh database, or copy first.

## Switching a real environment from one provider to the other

The adapter does not copy files between providers. To move: (1) stop the services; (2) copy every object, **keeping each key exactly** (the database refers to files by key, and the erasure ledger lives under `ledger/`), with the provider's own copy tool (`azcopy`, or `rclone` between S3 and Azure); (3) check the counts and a sample of hashes; (4) change the settings and start the services; (5) keep the old store until a restore drill (docs/runbooks/restore-and-replay.md) has passed on the new one. Nothing here has been done against a real account.

## What is tested, and what is not

- The adapter's behaviour for both providers, against fakes of each client (every run).
- The Azure client against **Azurite** (create the container, store, read, never overwrite, delete for good, list, a 300 KB file) and the whole privacy path on it (a document stored, an erasure removing the stored file, the ledger written and read back): `LIVE_AZURITE_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1 vitest run platform/adapters/src/storage.azure.live.test.ts tests/integration/privacy-azure.live.test.ts`. These are skipped unless that variable is set.
- **Not tested:** real Azure Blob storage. Azurite does not offer **versioning** or **soft delete**, so the removal of every version (what a real account with versioning needs for a delete to be a real delete) is written from Azure's documentation and has not been run. **A real account needs versioning and soft delete settled** (soft delete keeps a deleted blob for its retention period: that is a copy of erased data, and it counts in docs/privacy/backups-and-erasure.md). Sign-in with a managed identity instead of an account key is not built (it needs `@azure/identity`, a further dependency).
