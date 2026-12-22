# Terraform

- `azure/`: the production reference deployment (chosen 22 Dec 2026). Hardened per Manual v1.8 RB-13, 14, 25, 26, 27, 30, 31.
- `aws/`: not used (Azure was chosen). Kept empty.
- `modules/`: shared modules, none yet.

Nothing here has been applied yet. Sizing follows the cost estimate (Northgate HRIS Azure Resources, 21 Dec 2026) and BRS 7.2.
Checked on every change: `terraform fmt -check`, `terraform validate` (CI) and `trivy config` (0 findings; three reviewed
exceptions are marked `#trivy:ignore` with the reason next to them).

## What the Azure configuration does

| Area | What it sets | Runbook |
|---|---|---|
| Network | One VNet; apps, database and private-endpoint subnets with NSGs; nothing has a public address except the NAT gateway's fixed outbound IP | RB-25 |
| App | Container Apps environment with **no public ingress** (internal load balancer, public network access off); api, worker, scheduler from one image by digest; ClamAV on internal TCP; web app | RB-13, RB-26 |
| Edge | Front Door Premium: managed TLS certificate, HTTP to HTTPS redirect, Private Link to the environment, WAF with Microsoft DRS 2.1 + Bot Manager 1.1, country filter, sign-in rate limit | RB-06, RB-27 |
| Secrets | Key Vault Premium, RBAC only, purge protection, private endpoint; RSA-HSM master key with a rotation policy; apps read secrets as Key Vault references with a managed identity. **Terraform never writes a secret value.** | RB-01 |
| Database | PostgreSQL 16, zone-redundant HA, 35-day point-in-time restore, geo-redundant backup, VNet only, TLS 1.2 required, pgaudit for DDL and role changes, connection logging, Entra admin group | RB-14, RB-31, RB-37 |
| Files | Storage with shared keys off, no public access, TLS 1.2, versioning, 90-day soft delete, GRS, private endpoint | RB-02 |
| Backups | Separate resource group and storage account with version-level WORM (10 years), delete lock; writer identity can add, never remove once locked | RB-14 |
| Redis | Azure Managed Redis, TLS only, private endpoint, no eviction | RB-25 |
| Accounts | Defender plans; admins PIM-eligible (not permanent) Contributor; delete locks on every data store; activity log to the workspace; alerts on lock removal and role assignment | RB-30 |
| Monitoring | Log Analytics (90 days); diagnostic logs from vault, database, storage and Front Door; CPU and storage alerts | RB-15 |

## First deployment, in order

1. `terraform init -backend-config=...` (state in a separate, versioned storage account).
2. Apply only the vault first, from a runner inside the VNet or with your address in `operator_ip_ranges`:
   `terraform apply -target=azurerm_key_vault.main -target=azurerm_key_vault_key.master -var-file=prod.tfvars`
   (pass `pg_admin_password` with `-var` or `TF_VAR_pg_admin_password`; it is write-only and never stored in state).
3. Put the secret values in the vault (never in a file in the repo):
   `az keyvault secret set --vault-name <kv> --name database-url --value "postgres://northgate_app:...@<pg-host>:5432/northgate?sslmode=verify-full"`
   and the same for `database-platform-url`, `database-worker-url`, `database-admin-url`, `redis-url` (`rediss://:<key>@<host>:10000`),
   `jwt-signing-secret` (`openssl rand -base64 48`), `smtp-url`, `sso-microsoft-secret`, `sso-google-secret`.
4. Push the images to the registry and set `app_image`, `web_image`, `clamav_image` **by digest**.
5. `terraform apply -var-file=prod.tfvars` for the rest.
6. Approve Front Door's two private endpoint connections: Container Apps environment > Networking > Private endpoint connections > Approve.
7. DNS: CNAME the public host name to the `front_door_endpoint` output and add the TXT validation record from the portal.
8. Run the migrations once: `az containerapp job start -n caj-<env>-migrate -g rg-northgate-hris-<env>`, then the first-run bootstrap as an interactive one-off job; activate the owner at once.
9. After one to two weeks of tuning, set `waf_mode = "Prevention"`. For production data, set `backup_immutability_state = "Locked"` (irreversible).
10. Remove your address from `operator_ip_ranges` again.

Then ask for the live verification (headers, TLS, redirect, forged Host, ports, WAF, private-only data stores, restore drill).
