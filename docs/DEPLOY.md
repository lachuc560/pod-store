# Deploying POD Store to Production

This guide covers moving POD Store from local development to a fresh Ubuntu 24.04 LTS server using Docker Compose and Caddy. No cloud account, domain, or supplier account is assumed in advance.

## 1. What the Owner Must Supply

Prepare these items before starting a live deployment:

1. **Linux server**: Ubuntu 24.04 LTS VPS or dedicated host (recommended minimum: 4 vCPU, 8 GB RAM, 80 GB SSD, static IPv4/IPv6).
2. **Domain and DNS**:
   - Storefront hostname (for example `shop.example.com`) pointing `A` / `AAAA` records to the server IP.
   - Separate admin hostname (for example `admin.example.com`) pointing `A` / `AAAA` records to the server IP, and/or static operator IP addresses for `ADMIN_ALLOW_IPS`.
3. **Payment credentials and capture mode**:
   - Stripe: live secret key (`STRIPE_API_KEY`), publishable key (`STRIPE_PUBLISHABLE_KEY`) and webhook signing secret (`STRIPE_WEBHOOK_SECRET`). Create the webhook for `https://<DOMAIN>/webhooks/stripe` with the events `payment_intent.amount_capturable_updated`, `payment_intent.succeeded`, `payment_intent.canceled`, `charge.refunded`, `charge.dispute.created`, and `charge.dispute.updated`.
   - Stripe digital wallets (`STRIPE_WALLETS_ENABLED=0` by default): keeps the Stripe label as `"Credit or Debit Card"` and hides the `"Express checkout with Apple Pay / Google Pay"` button on product pages (PayPal express checkout stays visible when PayPal is configured). Set `STRIPE_WALLETS_ENABLED=1` (alongside `STRIPE_AUTOMATIC_PAYMENT_METHODS=1`) only after live Apple Pay domain verification and real iPhone/Android wallet checkout and refund verification.
   - And/or PayPal: live client ID (`PAYPAL_CLIENT_ID`), client secret (`PAYPAL_CLIENT_SECRET`), webhook ID (`PAYPAL_WEBHOOK_ID`) and `PAYPAL_SANDBOX=false`. Create the webhook for `https://<DOMAIN>/webhooks/paypal` with the events `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REFUNDED`, `PAYMENT.CAPTURE.REVERSED`, and `CUSTOMER.DISPUTE.CREATED`.
   - **When money is taken.** Suppliers only get an order once its payment is captured (`fulfilOn: "captured"` in `data/site.json`). The code does this by itself; there is no setting to change:
     - **Stripe:** the card is authorized at checkout and captured right after the order exists, so a failed order never charges anyone. The job `capture-authorized-payments` retries every 2 minutes. Anything still uncaptured shows in Admin > Problems.
     - **PayPal:** the shopper approves on PayPal and the money is captured when the order is created.
     - After adding keys to a shop that is already seeded, run `pnpm --filter backend seed:checkout` so the US region offers the new method (`scripts/deploy.sh` does this on deploy).
     - `scripts/test-payments.sh` runs both checkouts against local stand-ins. It does not replace one real test purchase and refund.
   - `manual-test` is disabled and refused in production (in development only, `manual-test` captures on authorisation so local test orders exercise the dry-run fulfilment path).
4. **Supplier credentials and verified rate cards**:
   - Real supplier CSV files under `data/suppliers/sources/` with verified supplier SKUs, costs, production times, ship-from countries, and `placeholder=false`.
   - Supplier configuration in `data/suppliers/suppliers.json` switched from `dry-run` to `live` or `manual`.
   - Supplier API credentials (for example `MERCHIZE_API_BASE_URL` and `MERCHIZE_API_KEY`) after verifying all fields listed in `apps/backend/src/modules/fulfil/adapters/merchize-map.ts`.
5. **Tax and shipping data**:
   - Verified US sales tax nexus configuration or tax provider replacing `data/tax.json` (`placeholder: false`).
   - Verified shipping rates and delivery windows replacing `data/shipping.json` (`placeholder: false`).
6. **Transactional email (SMTP)**:
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and verified sender `SMTP_FROM` (with SPF, DKIM, and DMARC configured on the domain).
7. **Object storage (S3-compatible, recommended for production)**:
   - Bucket on AWS S3, Cloudflare R2, DigitalOcean Spaces, or MinIO for product images and private print/upload files (`STORAGE_PROVIDER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_FILE_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`).
   - Separate off-site backup bucket (`BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`) if automated off-site backup uploads are enabled.
8. **Store copy and legal pages**:
   - Owner-reviewed text replacing `DRAFT:` notices in `data/pages/*.md` and `"placeholder": true` entries in `data/site.json`.

## 2. Architecture Overview

`infra/docker-compose.prod.yml` runs under its own Compose project name (`podstore-prod`) and isolated volumes:

- `caddy` (`caddy:2.9-alpine`): the **only** container publishing host ports (`80` and `443`). Handles automatic TLS via Let's Encrypt, security headers, request body limits, and admin hostname/IP restrictions.
- `storefront` (`apps/storefront/Dockerfile`): Next.js 16 production standalone server with per-request CSP nonce proxy (`src/proxy.ts`), `/health`, and `/ready`.
- `backend-server` (`apps/backend/Dockerfile`, target `server`): Medusa 2.23 HTTP server (`MEDUSA_WORKER_MODE=server`), `/health`, `/ready`, and startup safety checks.
- `backend-worker` (`apps/backend/Dockerfile`, target `worker`): Medusa 2.23 background job and subscriber worker (`MEDUSA_WORKER_MODE=worker`, admin UI disabled).
- `postgres` (`postgres:17.2-alpine`): internal network only.
- `redis` (`redis:7.4-alpine`): password-protected, AOF enabled, internal network only.
- `meilisearch` (`getmeili/meilisearch:v1.12.8`): internal network only, using a scoped search-only key (`MEILI_SEARCH_KEY`) for storefront queries and a separate indexing key (`MEILI_INDEX_KEY`) for catalog sync/reindexing.

## 3. Fresh Ubuntu 24.04 Server Preparation

Run as root or a sudo-enabled user on the server:

```bash
# 1. Update packages and install prerequisites
sudo apt-get update && sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl git ufw gnupg

# 2. Install Docker Engine and Docker Compose plugin (official Docker repo)
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# 3. Create a dedicated non-root deploy user
sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker deploy

# 4. Configure firewall (allow SSH, HTTP, HTTPS only)
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable

# 5. Create application and backup directories
sudo mkdir -p /opt/pod-store /var/backups/podstore
sudo chown -R deploy:deploy /opt/pod-store /var/backups/podstore
```

## 4. First Deployment

Switch to the `deploy` user (`sudo su - deploy`):

```bash
cd /opt/pod-store
git clone <your-repo-url> .
```

### 4.1 Create `infra/.env.prod`

```bash
cp infra/.env.prod.example infra/.env.prod
chmod 600 infra/.env.prod
```

Fill every secret in `infra/.env.prod` with unique random values of at least 32 characters (`openssl rand -hex 32`), set `DOMAIN`, `ADMIN_DOMAIN`, `ACME_EMAIL`, `ADMIN_ALLOW_IPS`, payment keys, SMTP credentials, S3 credentials, and keep all `ALLOW_*` safety overrides at `0`. Production start-up rejects any value containing `replace`, `changeme`, `example`, or `placeholder`, any secret under 32 characters, any duplicate secret across variables, and development database or Redis passwords.

If `ADMIN_ALLOW_IPS` is left empty, Caddy returns HTTP 403 on both `ADMIN_DOMAIN` and `/app`/`/admin` paths on `DOMAIN`, and backend start-up logs a warning.

### 4.2 Run `scripts/deploy.sh`

One script handles first deployment and updates from a clean checkout without requiring developer-machine files:

```bash
bash scripts/deploy.sh deploy \
  --project podstore-prod \
  --compose-file infra/docker-compose.prod.yml \
  --env-file infra/.env.prod
```

`scripts/deploy.sh` executes the exact sequence in order:
1. Verifies Docker and Docker Compose v2 versions.
2. Builds `packages/tokens/dist/tokens.css` (and the storefront Dockerfile also builds tokens inside its builder stage from `packages/tokens/base-tokens.css` + `brand.css`).
3. Starts PostgreSQL, Redis, and Meilisearch and waits until all three are healthy.
4. Builds `backend-server` and `backend-worker` images tagged with the current git commit SHA, keeping the previous tag for rollback.
5. Provisions distinct scoped `MEILI_SEARCH_KEY` (search-only) and `MEILI_INDEX_KEY` (indexing) keys and writes them into `infra/.env.prod`.
6. Runs Medusa database migrations as a one-off container before any app container starts.
7. Seeds the admin user and base store (idempotent) and writes `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` into `infra/.env.prod`.
8. Imports the catalogue (`--live`, idempotent) and rebuilds the Meilisearch index with `MEILI_INDEX_KEY`.
9. Builds the `storefront` image tagged with the git commit SHA, passing all `NEXT_PUBLIC_*` values as Docker build arguments.
10. Starts `backend-server`, `backend-worker`, `storefront`, and `caddy`, then runs `scripts/uptime-check.sh`.

Verify Caddy issued valid TLS certificates and that `https://<ADMIN_DOMAIN>/app` returns HTTP 200 from an allowed IP in `ADMIN_ALLOW_IPS` and HTTP 403 from outside `ADMIN_ALLOW_IPS`.

## 5. Updating a Running Deployment

Every production image is tagged with the git commit SHA (`IMAGE_TAG`), and the previous release tag is retained in `logs/deploy-podstore-prod-prev.tag`. When updating an existing database, `scripts/deploy.sh` takes a pre-migration backup via `scripts/backup.sh` before running migrations:

```bash
cd /opt/pod-store
git fetch origin
git checkout <release-tag-or-commit>

bash scripts/deploy.sh deploy \
  --project podstore-prod \
  --compose-file infra/docker-compose.prod.yml \
  --env-file infra/.env.prod
```

## 5b. Dependency Updates

- **Every day** `.github/workflows/dependency-audit.yml` runs `pnpm audit --prod --audit-level high`. A red run means a package we ship has a known high or critical vulnerability. Fix it the same day: raise the version (or add an entry under `overrides` in `pnpm-workspace.yaml` when another package pins it), run the tests below, then deploy.
- **Every Monday** Dependabot (`.github/dependabot.yml`) opens pull requests, grouped as Medusa, Next.js with React, and everything else. Nothing merges by itself.
- **Before merging:** CI is green. For Medusa, Next.js, React, `sharp` or a payment package, also run Nightly Gate on the branch, and `bash scripts/test-payments.sh` when checkout code or a payment package changed. For Medusa, read its release notes for database migrations first; `scripts/deploy.sh` backs up before it migrates.
- Major versions are a planned task, not a routine merge.

## 6. Rollback Procedure

Be explicit about database compatibility before rolling back:

- **When all migrations in the failed release are backward compatible** (for example, adding nullable columns or new tables that the previous code ignores): restarting the previous image tag is sufficient.
- **When a migration is not backward compatible** (column drops, type changes, destructive rewrites): restarting the previous image alone is **not** enough. You MUST restart the previous image **and** restore the pre-migration backup taken automatically before migrations (see Section 7 and Disaster Recovery below).

To restart the previous image tag:

```bash
cd /opt/pod-store
bash scripts/deploy.sh rollback \
  --project podstore-prod \
  --compose-file infra/docker-compose.prod.yml \
  --env-file infra/.env.prod
```

Pass `--tag <git-sha>` to target a specific retained image tag.

## 7. Automated Backups, Restore, and Disaster Recovery

### Durable data layout

Private print files, manual supplier export bundles, and customer uploads live under one durable data root (`/app/data/private` in the container, backed by the named Docker volume `private_data`), separate from disposable `logs/`. Public uploads live in `uploads_data` (`/app/apps/backend/uploads`).

- When `STORAGE_PROVIDER=local`, `scripts/backup.sh` archives `postgres.sql.gz`, `uploads.tar.gz`, and `private-data.tar.gz` directly from the named volumes (even if backend containers are stopped), fails if any expected directory/volume is missing, and writes file counts, byte sizes, and key table row counts into `manifest.json` plus `SHA256SUMS`.
- When `STORAGE_PROVIDER=s3`, `scripts/backup.sh` records the bucket and prefix in `manifest.json` and reminds operators that **object storage bucket versioning must be enabled** (it does not copy the S3 bucket).
- Meilisearch data is intentionally excluded because it is fully rebuildable from PostgreSQL via `search:reindex`.

### Daily backup cron (14 daily, 8 weekly retained)

Add to `deploy`'s crontab (`crontab -e`):

```cron
15 3 * * * cd /opt/pod-store && bash scripts/backup.sh --project podstore-prod --compose-file infra/docker-compose.prod.yml --env-file infra/.env.prod --backup-dir /var/backups/podstore >> /var/backups/podstore/backup.log 2>&1
```

To enable off-site uploads to S3-compatible storage, install AWS CLI (or `rclone`), configure credentials, and set `BACKUP_S3_BUCKET` (and `BACKUP_S3_ENDPOINT` for R2/Spaces/MinIO) in `infra/.env.prod`.

### Testing a backup safely (without touching live data)

Without `--switch`, `scripts/restore.sh` restores into a new isolated database (`<name>_restore_<timestamp>`), verifies `SHA256SUMS`, checks that `mikro_orm_migrations` is present, compares row counts for `order`, `product`, and `fulfil_request` against `manifest.json`, sets fulfilment to `paused` in the restored DB, and leaves the live database untouched:

```bash
LATEST="$(ls -1d /var/backups/podstore/daily/* | sort | tail -1)"
bash scripts/restore.sh \
  --project podstore-prod \
  --compose-file infra/docker-compose.prod.yml \
  --env-file infra/.env.prod \
  --backup-dir "$LATEST"
```

### Disaster recovery

Restoring an older database loses local records of payments captured and supplier orders submitted after the backup timestamp. Follow every step in order before accepting traffic or un-pausing fulfilment:

1. **Stage and cut over using `--switch`**:
   `scripts/restore.sh --switch` first restores into `<name>_restore_<timestamp>` and verifies checksums, migrations, and manifest row counts. Only after all checks pass does it stop `backend-server` and `backend-worker`, rename the old live database to `<name>_before_<timestamp>` (preserving it for forensics), promote `<name>_restore_<timestamp>` to `<name>`, restore `uploads_data` and `private_data`, and start backend services again.
   ```bash
   bash scripts/restore.sh \
     --project podstore-prod \
     --compose-file infra/docker-compose.prod.yml \
     --env-file infra/.env.prod \
     --backup-dir /var/backups/podstore/daily/<timestamp> \
     --switch
   ```
2. **Confirm fulfilment is paused**:
   `scripts/restore.sh` automatically sets `fulfil_setting.submissions_paused = 'paused'` in the restored database. Confirm in Admin -> Fulfilment Settings that submissions are paused before proceeding.
3. **Reconcile payments captured or refunded after the backup timestamp**:
   Open the Stripe and PayPal dashboards and list every charge, capture, refund, and dispute occurring after `<timestamp>`. Reconcile each transaction against orders in the restored database so no paid order is lost and no refunded order is fulfilled.
4. **Reconcile supplier orders submitted after the backup timestamp**:
   Open each supplier portal (for example, Merchize) and list every order received after `<timestamp>`. For any order already accepted by a supplier whose local request is missing or reverted to `pending`/`scheduled`, record its supplier reference or cancel the stale local request so it is **never transmitted twice**.
5. **Rebuild Meilisearch from the restored database**:
   ```bash
   docker compose -p podstore-prod -f infra/docker-compose.prod.yml --env-file infra/.env.prod \
     run --rm --no-deps backend-server ./node_modules/.bin/medusa exec ./src/scripts/search-reindex.js
   ```
6. **Un-pause fulfilment only after reconciliation is complete**:
   Send `POST /admin/fulfil/settings/pause` with `{"paused": false, "reason": "Post-restore payment and supplier reconciliation complete"}` and verify `scripts/uptime-check.sh` passes.

## 8. Monitoring, Logs, and Local Verification

- **Health and readiness endpoints**:
  - Storefront: `/health` (liveness) and `/ready` (backend + catalog readability).
  - Backend: `/backend/health` (liveness) and `/backend/ready` (Postgres, Redis, Meilisearch checks).
- **Container hardening**: containers run with `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `read_only: true` with `tmpfs` for `/tmp` (and Next.js cache), memory limits, and Docker JSON log rotation (`max-size: 10m`, `max-file: 5`).
- **Uptime monitor**: schedule `scripts/uptime-check.sh --base-url https://<DOMAIN> --json` from cron or an external runner; set `UPTIME_WEBHOOK_URL` to receive failure alerts.
- **Problem alerts**: set `ALERT_WEBHOOK_URL` in `infra/.env.prod`, then add this to `deploy`'s crontab. It must run in the worker container, because Postgres is not published on the host:
  ```cron
  */5 * * * * cd /opt/pod-store && docker compose -p podstore-prod -f infra/docker-compose.prod.yml --env-file infra/.env.prod exec -T backend-worker node /app/scripts/check-problems-alert.mjs >> /var/backups/podstore/problems.log 2>&1
  ```
  When the check itself fails it says so on the same webhook. If the worker is down there is no alert, so keep the uptime monitor as well.
- **Admin roles**: the first admin account is the owner. Anyone invited later has no access until the owner gives them a role (`owner`, `ops`, `support`, `catalog`): `docker compose -p podstore-prod -f infra/docker-compose.prod.yml --env-file infra/.env.prod exec -e ADMIN_EMAIL=person@example.com -e ADMIN_ROLE=support backend-server ./node_modules/.bin/medusa exec ./src/scripts/set-admin-role.js`. The rules are in `apps/backend/src/lib/admin-rbac.ts`.
- **Customer data deletion requests**: this shows what would be deleted and changes nothing. Add `-e ERASE_CONFIRM=person@example.com` to delete for good. It refuses while an order is unfinished or inside the 30-day reprint window, and keeps the order record (email and address) for tax and disputes. If it ends by naming print files still in storage, delete those by hand. Review photos can stay in browser and CDN caches for up to an hour:
  ```bash
  docker compose -p podstore-prod -f infra/docker-compose.prod.yml --env-file infra/.env.prod exec -e CUSTOMER_EMAIL=person@example.com backend-server ./node_modules/.bin/medusa exec ./src/scripts/erase-customer.js
  ```
- **Structured logs**: both apps emit JSON logs with sensitive keys redacted. On production boot, backend logs print one `[startup-switch]` line per safety switch showing its effective value. Inspect logs with `docker compose -p podstore-prod -f infra/docker-compose.prod.yml logs -f --tail=200`.
- **Error reporting**: behind the `ErrorReporter` interface (`apps/backend/src/lib/error-reporter.ts`, `apps/storefront/src/lib/error-reporter.ts`), with no third-party vendor enabled. Production compose defaults to `ERROR_REPORTER=log`, which writes captured exceptions to the structured JSON logs.
- **Fraud prevention (high-value review and Stripe Radar)**: orders whose total meets or exceeds `HIGH_VALUE_ORDER_REVIEW_USD` (default `250`, set `0` to disable) are automatically held in `held_for_review` until an admin approves them in Admin -> Fulfillment. When switching to live Stripe, also enable Stripe Radar rules in the Stripe Dashboard: block payments with risk score `>= 75`, require 3DS when risk score `>= 65` or CVC/ZIP check fails, and flag/review payments `>= $250`.
- **Local production rehearsal**: run `bash scripts/prod-local.sh` on a developer machine to exercise `scripts/deploy.sh` in the isolated `podstore-prodlocal` project on ports `58080` and `58443` with a self-signed certificate; run `bash scripts/prod-local.sh down` to tear down `podstore-prodlocal` cleanly. `prod-local.sh` refuses to run if `podstore-prod` exists or `DOMAIN` is not `localhost`.

## 8b. Session Cookies, Token Lifetimes, and Proxy Trust

- **Backend customer JWT lifetime:** `http.jwtExpiresIn` in `apps/backend/medusa-config.ts` defaults to `1d` (86,400 seconds / 24 hours; override with `JWT_EXPIRES_IN`).
- **Storefront session cookie (`pod_customer_token`):** `HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`, `Max-Age=86400` (`SESSION_COOKIE_MAX_AGE_SECONDS` in `apps/storefront/src/lib/cookie-options.ts`). The cookie lifetime never exceeds the backend JWT lifetime.
- **Password reset token lifetime:** 15 minutes (900 seconds), single-use (`jti` consumed atomically on update), bound to `entity_id` and `actor_type`. The reset email wording derives its expiry phrase directly from the token's `exp - iat` claim.
- **Single proxy trust chain (`Caddy -> Storefront -> Backend`):**
  1. **Ingress (`infra/Caddyfile`):** Every `reverse_proxy` block imports `(proxy_headers)`, which overwrites `X-Forwarded-For` and `X-Real-IP` with `{remote_host}` (never appending any client-supplied value) and strips any external `X-BFF-Auth` header (`header_up -X-BFF-Auth`). Neither `storefront` nor `backend-server` exposes host ports; all external traffic enters through Caddy.
  2. **Storefront BFF (`apps/storefront/src/lib/api-guard.ts`):** Reads the shopper IP from `X-Forwarded-For` only when the direct peer is inside `TRUSTED_PROXY_CIDRS` (matching the backend CIDR rule), and otherwise uses the socket peer address. When forwarding requests to the backend, `forwardShopperIpHeaders()` signs the resolved shopper IP with `X-BFF-Auth: v1.<unixSeconds>.<hmacSha256Hex>` using the shared `BFF_AUTH_SECRET` (60-second validity window).
  3. **Backend (`apps/backend/src/lib/client-ip.ts`):** `clientIp(req)` accepts a forwarded shopper address only when the direct socket peer is inside `TRUSTED_PROXY_CIDRS` **and** `X-BFF-Auth` carries a valid HMAC-SHA256 signature over `v1:<ip>:<timestamp>` within 60 seconds. Unsigned, tampered, or expired forwarded headers are ignored and the request is attributed to the direct socket peer.
  4. **Explicit production origins (`STORE_URL`, `ADMIN_URL`):** In production the storefront CSRF guard allows only the configured `STORE_URL` (and `ADMIN_URL` for admin where applicable); nothing is derived from `Host` or `X-Forwarded-Host`. Startup refuses a missing or non-`https://` `STORE_URL` unless the hostname is `localhost`.
  5. **Rate limiting (`apps/backend/src/lib/redis-store.ts`):** Backed by a single shared `ioredis` connection (`enableOfflineQueue: false`, short command timeout, `enableReadyCheck: true`) and fails closed (HTTP 503) in production if Redis is unavailable.

## 8c. Scheduled Background Jobs (`backend-worker`)

All scheduled jobs live in `apps/backend/src/jobs/` and are executed by the `backend-worker` container (`MEDUSA_WORKER_MODE=worker`) via Medusa's `JobLoader` and workflow scheduler:

| Job name | Schedule (cron) | Purpose |
| --- | --- | --- |
| `retry-post-order-tasks` | `*/1 * * * *` | Retries pending or lease-expired `post_order_task` rows (upload binding, order confirmation email, confirmation load) with atomic claims, 60-second lease heartbeats, 4-minute execution abort, and a 10-attempt limit. |
| `process-email-outbox` | `*/1 * * * *` | Dispatches queued transactional emails (including post-delivery review invitations) from the email outbox with retry backoff. |
| `reconcile-post-order-tasks` | `*/5 * * * *` | Finds non-draft orders created in the last 48 hours missing any expected `post_order_task` rows, creates the missing rows idempotently, and runs them to completion. |
| `capture-authorized-payments` | `*/2 * * * *` | Captures card payments that were authorized but not yet captured. |
| `recover-fulfilment` | `*/5 * * * *` | Recovers captured orders lacking supplier fulfilment requests or stuck in unknown submission states without duplicating supplier transmissions. |
| `send-cart-reminders` | `*/5 * * * *` | Emails one reminder for an idle cart, only to shoppers who agreed to marketing email. |
| `send-newsletter-welcome` | `*/1 * * * *` | Sends confirmation and welcome emails to new newsletter sign-ups. |
| `sync-fulfilment-status` | `*/5 * * * *` | Polls active supplier fulfilment requests for production/shipping updates and sends tracking emails once shipped. |
| `reconcile-search-index` | `*/15 * * * *` | Reconciles the Meilisearch product index against PostgreSQL to repair missing, stale, or orphaned entries. |
| `cleanup-abandoned-uploads` | `0 * * * *` | Claims and removes abandoned unattached customer photo uploads past their retention window, with stale-claim recovery and attachment protection. |
| `refresh-product-badges` | `0 * * * *` | Recomputes product badges and refreshes the search index hourly. |
| `cleanup-delivered-order-uploads` | `30 3 * * *` | Deletes customer photos and the print files made from them (storage, private disk, manual bundles) 90 days after the order was delivered or canceled. Skips orders with a dispute or an open problem. `data/pages/privacy.md` states the same period. |
| `reconcile-orphan-uploads` | `0 3 * * 0` | Weekly sweep reconciling orphaned upload files in object/local storage against database records. |

## 9. Launch Checklist (Auto-Generated)

Run `node scripts/generate-launch-checklist.mjs --write` whenever placeholder data, draft pages, or supplier mappings change, and `node scripts/generate-launch-checklist.mjs --check` in CI to ensure this list stays current.

<!-- LAUNCH_CHECKLIST:START -->
<!-- Generated by scripts/generate-launch-checklist.mjs. Run `node scripts/generate-launch-checklist.mjs --write` to refresh. -->

### 0. Needs the owner (waiting for owner inputs)

- [ ] **Brand name and identity (needs the owner):** Replace the working "POD Store" name, domain, typography/visual polish, and draft store pages with the real gift brand identity.
- [ ] **Real customer photos (needs the owner):** Collect genuine buyer photos and product-specific reviews once real orders ship (do not fabricate or substitute stock photos).
- [ ] **Real payment provider transaction with webhook replay and refund (needs the owner):** Execute one real Stripe and/or PayPal transaction covering authorization/capture, order creation, duplicate completion, webhook replay, and refund.
- [ ] **Real supplier order (needs the owner):** Place and verify one live or manual supplier order (with verified SKU rate cards and print asset delivery) before opening to public traffic.

Summary of open launch blockers detected automatically: **10 JSON placeholder item(s)**, **132 placeholder supplier cost row(s)**, **3 DRAFT page(s)**, **2 dry-run supplier(s)**, and **0 unverified supplier API mapping(s)**.

### 1. Placeholder JSON data (`"placeholder": true`)

- [ ] `data/site.json` (1 item(s)):
  - `marketingEmail.postalAddress` -- Store legal name and postal address (required by law in marketing email; none is sent in p
- [ ] `data/tax.json` (9 item(s)):
  - `$` -- Placeholder US sales tax rate table for development and test checkout. Replace with verifi
  - `regions[0].default_rate` -- Estimated US Sales Tax (Placeholder)
  - `regions[0].provinces[0]` -- California Sales Tax (Placeholder)
  - `regions[0].provinces[1]` -- New York Sales Tax (Placeholder)
  - `regions[0].provinces[2]` -- Texas Sales Tax (Placeholder)
  - `regions[0].provinces[3]` -- Florida Sales Tax (Placeholder)
  - `regions[0].provinces[4]` -- Washington Sales Tax (Placeholder)
  - `regions[0].provinces[5]` -- Oregon Sales Tax (Placeholder)
  - `regions[0].provinces[6]` -- Delaware Sales Tax (Placeholder)

### 2. Placeholder supplier rate cards (`placeholder=true` CSV rows)

- [ ] `data/suppliers/sources/sample-us.csv`: 132 of 132 active rows still marked `placeholder=true`. Replace with verified supplier SKUs, costs, production days, and ship-from countries.

### 3. Draft store pages (`DRAFT:`)

- [ ] `data/pages/contact.md` (line 1): `DRAFT: needs owner legal entity, brand name, and postal address (E, F)`
- [ ] `data/pages/privacy.md` (line 1): `DRAFT: needs owner legal entity, brand name, and postal address (E, F)`
- [ ] `data/pages/terms.md` (line 1): `DRAFT: needs owner legal entity, brand name, and postal address (E, F)`

### 4. Active dry-run suppliers (`data/suppliers/suppliers.json`)

- [ ] Supplier `sample-us` (Sample US Print Partner): currently `adapter_key=dry-run`, `mode=dry-run`. Switch to `live` or `manual`, or deactivate before disabling `ALLOW_DRY_FULFIL`.
- [ ] Supplier `merchize` (Merchize): currently `adapter_key=merchize`, `mode=dry-run`. Switch to `live` or `manual`, or deactivate before disabling `ALLOW_DRY_FULFIL`.

### 5. Unverified supplier API mappings (`UNVERIFIED`)

- None remaining.

### 6. Owner infrastructure and security items required before the first paid order

- [ ] **Money is captured only after the order exists (Stripe & PayPal):** Keep `capture: false` for Stripe in `apps/backend/src/lib/payment-config.ts`. The card is authorized at checkout and `lib/capture-payments.ts` captures it once the order is created; PayPal captures when the order is created. Do not switch Stripe to automatic capture: a failed order would then charge the shopper. Confirm in the Stripe and PayPal dashboards that one test order reaches `captured`.
- [ ] **Demo data disabled and cleared (`DEMO_DATA=0` & zero `is_demo` rows):** Verify `DEMO_DATA=0` in `infra/.env.prod` and run `pnpm demo:status` to confirm `0` demo rows across `pod_review`, `pod_review_photo`, `pod_review_helpful_vote`, `pod_storefront_event`, and `pod_product_order_counter` (run `pnpm demo:clear` if any exist). Production start-up refuses to boot with `DEMO_DATA=1` or any remaining `is_demo` row.
- [ ] **F25 (Secret manager and per-service credentials):** Revisit when a production host is chosen; currently `infra/.env.prod` is mode `600` on disk and shared across services.
- [ ] **F27 (Signed asset link lifetime and rotation policy):** Finalize link lifetime, rotation cadence, and revocation procedures beyond the T06 fix round before live supplier fulfilment.
- [ ] **Medusa Admin MFA and login throttling:** Enable MFA and login rate limiting on the chosen Medusa admin auth plugin before exposing `ADMIN_DOMAIN` beyond a VPN or narrow IP allow-list.
- [ ] **Off-site encrypted backups, alerting destinations, and real Ubuntu VM rehearsal:** Configure encrypted off-site backup storage (`BACKUP_S3_BUCKET` with server-side or client-side encryption), wire monitoring alerts (`scripts/uptime-check.sh`), and rehearse a full clean deploy + restore on a disposable Ubuntu VM before accepting the first paid order.

<!-- LAUNCH_CHECKLIST:END -->
