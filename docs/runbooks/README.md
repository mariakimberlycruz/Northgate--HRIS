# Runbooks

Written 2026-11-12 (Block 14). **Status: drafts for the owner's review.** What can be run today is run on the local Docker Compose stack; steps for Azure or AWS are marked **[not exercised]** because no cloud account is connected and the Terraform is a skeleton that has never been applied.

| Runbook | Use it when |
|---|---|
| [deploy.md](deploy.md) | Bringing up or updating an environment |
| [rollback.md](rollback.md) | A release is bad |
| [backup-restore.md](backup-restore.md) | Backups, a restore drill, point-in-time recovery, a real restore |
| [key-rotation.md](key-rotation.md) | Rotating data keys, the signing secret, the master key, API keys and passwords |
| [tenant-onboarding.md](tenant-onboarding.md) | Setting up a new customer company |
| [publish-country-pack.md](publish-country-pack.md) | Loading or changing a country's statutory rules |
| [incident-and-breach.md](incident-and-breach.md) | Something went wrong, especially a possible personal data breach |
| [load-test.md](load-test.md) | Repeating the AC-33 load test |

Block 14b added administrator controls for a compromised user (see key-rotation.md section 5).

Conventions: commands are run from the project folder. `docker compose` here means the local stack in `docker-compose.yml`. Fake credentials in that file are for development only; **nothing in these runbooks contains a real secret**, and real ones are never put in the repo, chat, tickets or logs.
