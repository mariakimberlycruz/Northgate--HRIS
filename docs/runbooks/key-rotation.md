# Runbook: rotating keys and secrets

| What | Can it be rotated today? | How |
|---|---|---|
| Per-company **data keys** (encrypt salary, bank, government numbers, documents, secrets) | **Yes** | Section 1 |
| The JWT **signing secret** | Yes, but it signs everyone out | Section 2 |
| The **master key** (wraps every data key; the KMS) | **No: not built** | Section 3 |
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

Not rotatable today. Only the `local` KMS adapter exists (a 32-byte key from `KMS_LOCAL_MASTER_KEY`, **development only**); Azure Key Vault and AWS KMS adapters are not implemented, and there is no tool to re-wrap the data keys under a new master key. **This blocks production** (security review O2). The plan when it is built: the cloud KMS holds the master key and rotates it on a schedule; a re-wrap job re-wraps each company's data keys; wrapped keys carry the master key version.

Never change `KMS_LOCAL_MASTER_KEY` on a database that has data: every encrypted value becomes unreadable.

## 4. Integration credentials

Companies manage their own: revoke an API key or OAuth client (`POST /v1/integration/clients/:id/revoke`) and create a new one (the secret is shown once); there is no "rotate" call for a webhook's signing secret: create a new webhook (`POST /v1/integration/webhooks`, new secret shown once), switch the receiver, then delete the old one (`DELETE /v1/integration/webhooks/:id`). Deliveries are signed with HMAC and retried at 1 min, 5 min, 30 min, 2 h and 6 h. If a key leaks: revoke first, then check the audit log for what it did (`integration.*`, and every action carries the key's id as the actor).

## 5. People

A person can end their own sessions (`POST /v1/auth/revoke-all`, `DELETE /v1/sessions/:id`) and use recovery codes if the device is lost. An administrator with `user.manage` (an owner for anyone holding a privileged role) can, for another person: `POST /v1/users/:id/disable` (ends every session, refuses sign-in), `/revoke-sessions` (ends sessions only), `/reset-mfa` (removes the authenticator and recovery codes, ends sessions; the person enrols again at next sign-in), `/reset-password` (removes the password, ends sessions, returns a one-time link to choose a new one; until e-mail is wired in (D41) pass it on by a safe channel, never in chat). Each is audited (`user.disabled`, `user.sessions_revoked`, `user.mfa_reset`, `user.password_reset`) and none can be used on your own account. **Not built:** re-enabling a disabled account.

## 6. Infrastructure secrets

Database role passwords, storage keys, SMTP credentials: change them in the secret store and redeploy; the services read them from the environment at start. In the repo and `docker-compose.yml` there are only fake development values.
