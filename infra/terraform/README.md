# Terraform

- `aws/`: **the production deployment** (AWS chosen on 22 Dec 2026). Hardened per Manual v1.8 RB-14, 25, 26, 27, 29, 30, 31.
- `azure/`: an equally hardened Azure alternative, kept validated in CI in case the choice changes. Not deployed.
- `modules/`: shared modules, none yet.

Nothing here has been applied yet. Sizing follows the cost estimate (Northgate HRIS Azure Resources, section 3, AWS column).
Checked on every change: `terraform fmt -check`, `terraform validate` (CI, both folders) and `trivy config` (0 findings; reviewed
exceptions are marked `#trivy:ignore` with the reason next to them).

## What the AWS configuration does

| Area | What it sets | Runbook |
|---|---|---|
| Network | VPC with public (NAT only), app and data subnets in 2 zones; data subnets have no route out; default security group closed; each tier's security group accepts only the tier in front; S3 gateway and Secrets Manager / KMS / ECR / Logs interface endpoints; VPC flow logs | RB-25 |
| App | ECS Fargate: api, worker, scheduler from one image by digest, read-only root file system, all Linux capabilities dropped, non-root, no public IP, deployment circuit breaker with rollback; ClamAV on Cloud Map; web app; migrate task | RB-26, RB-29 |
| Load balancer | Internal ALB, TLS 1.3/1.2 policy, invalid headers dropped, strictest desync mitigation, deletion protection, access logs; unknown host names get 421 | RB-06, RB-25 |
| Edge | CloudFront with ACM certificate (TLS 1.2_2021), HTTP redirected, ALB as a VPC origin (no public origin), country restriction, standard logs; AWS WAF: country filter, sign-in rate limit, Common / Known bad inputs / SQLi / IP reputation / Bot Control managed groups (count first, then block), logs with auth headers redacted; Shield Standard | RB-06, RB-27 |
| Secrets and keys | Two customer-managed KMS keys with yearly rotation; Secrets Manager entries (values set by the operator, never by Terraform); RDS manages and rotates its own master password; Valkey token write-only | RB-01 |
| Database | PostgreSQL 16 Multi-AZ, encrypted with the data key, TLS forced (rds.force_ssl), pgaudit for DDL and role changes, connection logging, 35-day point-in-time restore, deletion protection, IAM authentication, Performance Insights, enhanced monitoring | RB-14, RB-31, RB-37 |
| Files | S3 with all public access blocked, owner-enforced, KMS, versioning, TLS-only policy, access logs, 90-day old-version expiry | RB-02 |
| Backups | S3 Object Lock in **compliance mode** for 10 years (not even root can delete); AWS Backup plan (daily + monthly long-term) into a vault with **Vault Lock** | RB-14 |
| Valkey | Multi-AZ, encrypted at rest and in transit (TLS required), AUTH token, engine logs | RB-25 |
| Account | Multi-region CloudTrail with log file validation into a locked bucket and CloudWatch; GuardDuty (S3, RDS, runtime, malware); Security Hub with AWS foundational and CIS standards; Access Analyzer; default EBS encryption; account-wide S3 public access block; CIS alarms (root use, IAM, KMS, trail, security groups, console without MFA, backup deletion) | RB-30 |
| Monitoring | Logs encrypted, 400 days; alarms for database CPU and storage and API 5xx to an encrypted SNS topic | RB-15 |

## First deployment, in order

1. `terraform init -backend-config=...` (state in a versioned, KMS-encrypted S3 bucket with a lock table).
2. `terraform apply -var-file=prod.tfvars -var redis_auth_token=$(openssl rand -hex 32)` (the token is write-only; keep it only in
   the `redis-url` secret below).
3. Add the DNS validation records from `certificate_validation_records`, and a private DNS record so `origin_host_name` resolves to
   `origin_dns`; CNAME the public host name to `cloudfront_domain`.
4. Fill the secrets (never in a file in the repo), for example
   `aws secretsmanager put-secret-value --secret-id northgate-hris-prod/database-url --secret-string "postgres://northgate_app:...@<db_endpoint>:5432/northgate?sslmode=verify-full"`
   and the same for `database-platform-url`, `database-worker-url`, `database-admin-url`, `redis-url` (`rediss://:<token>@<valkey_endpoint>:6379`),
   `jwt-signing-secret` (`openssl rand -base64 48`), `smtp-url`, `sso-microsoft-secret`, `sso-google-secret`.
   The application role passwords are set by the migrate task (`ensureLoginRoles`); the master password is in `db_master_secret_arn`.
5. Push the images to ECR and deploy them by digest (`app_image`, `web_image`, `clamav_image`).
6. Run the migrations once: `aws ecs run-task --cluster northgate-hris-prod --task-definition northgate-hris-prod-migrate --launch-type FARGATE --network-configuration ...`,
   then the first-run bootstrap as a one-off task; activate the owner at once.
7. Sign-in for people: IAM Identity Center federated to Entra ID, permission sets with MFA; no IAM users.
8. After one to two weeks of tuning, set `waf_block = true`.

Then ask for the live verification (headers, TLS, redirect, forged Host, ports, WAF, private-only data stores, restore drill).
