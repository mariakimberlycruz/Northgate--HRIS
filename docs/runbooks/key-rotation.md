# Runbook: rotating keys and secrets

| What | Can it be rotated today? | How |
|---|---|---|
| Per-company **data keys** (encrypt salary, bank, government numbers, documents, secrets) | **Yes** | Section 1 |
| The JWT **signing secret** | Yes, but it signs everyone out | Section 2 |
| The **master key** (wraps every data key; the KMS) | **Yes, tested against mocks only** | Section 3 |
| **API keys** and **OAuth clients** (integrations) | Yes | Section 4 |
| A person's **password / MFA** | Yes | Section 5 |
| **Webhook signing secrets** | Yes | Section 4 |
| Database role passwords, storage keys | Yes, by the environment | Section 6 |

## 1. Data keys (per company)

Each company has versioned data keys. The version is written into every encrypted value, so after rotation **new writes use the new key and everything already stored still decrypts**. Nothing is re-encrypted and nothing stops.

```bash
node infra/ops/rotate-data-key.mjs <company-slug>     # one company
node infra/ops/rotate-data-key.mjs --all              # every active company
```
Needs the same database and key settings as the API. It prints `slug: data key version N -> N+1` and writes `tenant.data_key_rotated` to that company's audit log. Tested by `tests/integration/key-rotation.test.ts`.

Limits: a company can have 255 versions. **Old keys stay**: they are needed to read old data. Retiring an old key requires re-encrypting everything it protects, which is **not built**. Rotation therefore limits how much new data one key protects; it does not remove an old compromised key. If a data key is believed compromised, treat it as a breach (incident-and-breach.md) and plan re-encryption as a project.

When: yearly, when staff with key access leave, after an incident. Rotate in a quiet period and check one payslip and one employee record read afterwards.

## 2. JWT signing secret

There is one signing secret and no key id, so changing it makes **every** access and refresh token invalid: all users must sign in again. 1) Generate a new random value of at least 32 characters in the secret store. 2) Deploy it to `api` (the worker and scheduler do not sign tokens). 3) Warn users first, do it outside working hours. Overlapping keys (no forced sign-out) is a possible later improvement (security review S13).

## 3. Master key (KMS)

The master key wraps every company's data keys. Providers: `local` (a 32-byte key from `KMS_LOCAL_MASTER_KEY`, **development only**), `aws-kms` (`AWS_KMS_KEY_ID`, `AWS_REGION`) and `azure-key-vault` (`AZURE_KEY_VAULT_URL`, `AZURE_KEY_NAME`). **The two cloud adapters have been tested only against mocks** (`outputs/mock-cloud-report.md`); do the checklist there on the first real account before relying on them.

To move to another master key (local to cloud, one cloud key to another, or a new key because of rotation or suspected exposure):

1. Take a backup (backup-restore.md, section 2).
2. Dry run. It opens every key with the old master, wraps with the new, opens again and compares, and changes nothing:
```bash
FROM_KMS_PROVIDER=local FROM_KMS_LOCAL_MASTER_KEY=<base64> \
TO_KMS_PROVIDER=aws-kms TO_AWS_KMS_KEY_ID=<key id or alias> TO_AWS_REGION=<region> \
DATABASE_URL=<app url> DATABASE_PLATFORM_URL=<platform url> \
node infra/ops/rewrap-master-key.mjs --dry-run
```
3. Run it again without `--dry-run`. One company is one transaction with an audit entry (`tenant.master_key_rewrapped`). It can be repeated safely: a key already under the new master is skipped. A key that neither master can open stops the run (investigate; never skip).
4. **Straight after**, switch the API, worker and scheduler to the new KMS settings and restart them. Until then they still hold the old settings and cannot read the keys.
5. Check: a sign-in, one employee record read, one payslip download, then the restore drill (`KMS_PROVIDER` and the provider settings in the environment).
6. Keep the old master key available until the restore drill has passed and every backup taken before the move has aged out, because those backups hold keys wrapped under the old master.

The data keys themselves do not change, so nothing encrypted is re-encrypted and nothing stops. If a **data key** is the thing that was exposed, rotate data keys (section 1) and plan re-encryption, because moving the master does not change what the data key protects.

Never change `KMS_LOCAL_MASTER_KEY` in place on a database that has data: every encrypted value becomes unreadable. Use the move above.

Local mock of AWS (fake keys only): `docker compose --profile mockcloud up -d local-kms`, and `docker compose --profile mockcloud -f docker-compose.yml -f infra/mockcloud/docker-compose.aws-kms.yml up -d api worker scheduler` to run the stack on it.

## 4. Integration credentials

Companies manage their own: revoke an API key or OAuth client (`POST /v1/integration/clients/:id/revoke`) and create a new one (the secret is shown once); there is no "rotate" call for a webhook's signing secret: create a new webhook (`POST /v1/integration/webhooks`, new secret shown once), switch the receiver, then delete the old one (`DELETE /v1/integration/webhooks/:id`). Deliveries are signed with HMAC and retried at 1 min, 5 min, 30 min, 2 h and 6 h. If a key leaks: revoke first, then check the audit log for what it did (`integration.*`, and every action carries the key's id as the actor).

## 5. People

A person can end their own sessions (`POST /v1/auth/revoke-all`, `DELETE /v1/sessions/:id`) and use recovery codes if the device is lost. An administrator with `user.manage` (an owner for anyone holding a privileged role) can, for another person: `POST /v1/users/:id/disable` (ends every session, refuses sign-in), `/revoke-sessions` (ends sessions only), `/reset-mfa` (removes the authenticator and recovery codes, ends sessions; the person enrols again at next sign-in), `/reset-password` (removes the password, ends sessions, returns a one-time link to choose a new one; until e-mail is wired in (D41) pass it on by a safe channel, never in chat). Each is audited (`user.disabled`, `user.sessions_revoked`, `user.mfa_reset`, `user.password_reset`) and none can be used on your own account. **Not built:** re-enabling a disabled account.

## 6. Infrastructure secrets

Database role passwords, storage keys, SMTP credentials: change them in the secret store and redeploy; the services read them from the environment at start. In the repo and `docker-compose.yml` there are only fake development values.
