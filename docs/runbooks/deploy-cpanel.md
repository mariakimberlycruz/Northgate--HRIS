# Runbook: deploy to a cPanel subdomain (test in production)

**Read first.** cPanel shared hosting serves files, PHP and (sometimes) one Node.js app. Northgate also needs PostgreSQL 16 with three login roles, Redis, S3-compatible storage, ClamAV, and three long-running processes (api, worker, scheduler). So the split is:

| Piece | Where |
|---|---|
| Website (`apps/web/dist`) | the cPanel subdomain document root |
| API, worker, scheduler, Postgres, Redis, storage, ClamAV | a container host (a VPS with Docker Compose, or Azure/AWS), reachable over HTTPS, for example `api-hris.your-domain.example` |

The website calls its own origin at `/v1/`. On cPanel that means the subdomain's `.htaccess` must proxy `/v1/` to the API (uncomment the two `RewriteRule ... [P,L]` lines in `.htaccess` and set the API address). **Proxying needs `mod_proxy`, which many shared hosts disable**; ask the host. If it is off, put the web files on the same VPS behind nginx (docs/web-hosting.md has the block) and use cPanel only for DNS.

The BRS go-live criteria (security review closed, DR drill, DPO sign-off, payroll specialist verification) are **not met**. Treat this as a test deployment: no real employee data, Country Pack rules stay "unverified".

## 1. Build (on your machine)

```
pnpm install --frozen-lockfile
pnpm check                                  # lint, typecheck, tests (needs Docker for the test database)
pnpm --filter @northgate/web build          # -> apps/web/dist (includes .htaccess and download.html)
```

## 2. API host

1. Copy `.env.production.example` to `.env.production` on the host and replace every CHANGE_ME with new random values.
2. `docker compose --env-file .env.production up -d --build postgres redis migrate api worker scheduler`. The shipped `docker-compose.yml` uses fake dev passwords and the dev KMS key: before real use, override them with your `.env.production` values and do not publish the Postgres/Redis ports.
3. Put HTTPS in front (nginx or Caddy) and set `TRUST_PROXY_HOPS=1`.
4. Check `curl -i https://api-hris.your-domain.example/health`.

## 3. Clean first start (owner = kimcruz019@gmail.com)

Run once, on the empty database:

```
docker compose --env-file .env.production run --rm -e ROLE=bootstrap-company api
```

It creates the platform company (first Super Admin) and one customer company with the owner from `OWNER_EMAIL`, and prints two one-time activation tokens (JSON lines with `activationToken`). Treat them as secrets and do not paste them in chat. Activate each at once (`/v1/auth/activate`: company ID, token, new password), then enrol the two-step code at first sign-in. Running it again leaves existing companies alone. No demo data is created; never run `ROLE=demo` here.

## 4. Website on cPanel

1. cPanel > Domains: create the subdomain (for example `hris.your-domain.example`) and turn on AutoSSL.
2. File Manager or FTP: upload the **contents** of `apps/web/dist`, including the hidden `.htaccess`, into the subdomain's document root.
3. Edit `.htaccess`: uncomment and fix the `/v1/` and `/iclock/` proxy lines.
4. Open `https://hris.your-domain.example` and sign in with Company ID = `COMPANY_SLUG`, the owner e-mail and password.

## 5. Download page and apps

The sign-in page links to `/download.html`.

- **Android:** `cd apps/mobile && eas build -p android --profile preview` (needs an Expo account and `eas login`), download the `.apk`, upload it to the document root as `downloads/northgate-hris.apk`. Until it is there, the page says so.
- **iPhone/iPad:** Apple does not allow installing an app from a website link. The page tells people to use Safari > Share > Add to Home Screen. A real iOS app needs a paid Apple Developer account and TestFlight or the App Store; once you have a TestFlight link, put `{"testflightUrl": "https://testflight.apple.com/join/XXXX"}` in `downloads/config.json` and the button appears.
- **Computers and Android browsers:** the "Install the app" button on the page installs the website as an app.

## Do not

- Commit `.env.production`, the `.apk`, or any token printed by bootstrap.
- Load real employee or payroll data before the BRS go-live criteria are met.
