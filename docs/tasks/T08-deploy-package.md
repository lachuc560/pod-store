# T08: deployment package, backups, monitoring

Depends on T07. No server, domain or cloud account has been chosen. Do not create accounts, buy anything, or deploy anywhere. The output is a package that runs in production mode on this machine and can be moved to a Linux server with one documented procedure.

## Items

1. Production Dockerfiles for backend (server and worker modes) and storefront: multi-stage, non-root user, pinned base images, healthchecks.
2. `infra/docker-compose.prod.yml`: Postgres, Redis, Meilisearch, backend server, backend worker, storefront, and Caddy as reverse proxy with automatic TLS driven by a `DOMAIN` variable. Only the proxy publishes ports. All secrets from an env file; `infra/.env.prod.example` lists every variable with a comment and no real values.
3. Configuration checks at start-up: the backend refuses to boot in production with default secrets, with the `manual-test` payment provider, with the dry-run fulfilment adapter unless `ALLOW_DRY_FULFIL=1`, or with placeholder tax or template costs unless explicitly allowed. Tests cover each refusal.
4. File storage: S3-compatible provider configured from env for product images and private print files, with local disk as the development default.
5. Backups: `scripts/backup.sh` (compressed Postgres dump, uploads archive, Meilisearch is rebuildable so it is excluded, 14 daily and 8 weekly kept, optional upload to S3-compatible storage) and `scripts/restore.sh`. A test restores yesterday's style dump into a scratch database and counts rows.
6. Security headers and limits at the proxy and app: HSTS, CSP without `unsafe-inline` for scripts, frame and referrer policies, request size limits, admin path reachable only through a separate hostname or an allow-list variable.
7. Monitoring: `/health` and `/ready` on both apps, structured JSON logs, an uptime check script, and error reporting behind an interface with no vendor enabled.
8. `scripts/prod-local.sh` builds the images and brings the production stack up on this machine on ports 58080 and 58443 with a self-signed certificate, runs migrations and the catalogue import, then runs a smoke test: home 200, search returns products, a full `manual-test` order is refused in production mode, health endpoints green.
9. `docs/DEPLOY.md`: step by step for a fresh Ubuntu server (what the owner must supply: server, domain, Stripe and PayPal keys, supplier keys and real supplier data, SMTP), first deploy, update, rollback, restore from backup, and a launch checklist of everything still marked placeholder in the project.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`.
- `bash scripts/prod-local.sh` ends with `SMOKE: PASS`; then bring the production stack down.
- The launch checklist in `docs/DEPLOY.md` is generated from a script that scans for `"placeholder": true`, `DRAFT:` and unverified mappings, so it cannot go stale.

Write `docs/tasks/T08-report.md`.

## Contract checked by the gate

- Files exist: `infra/docker-compose.prod.yml`, `infra/.env.prod.example`, `scripts/prod-local.sh`, `scripts/backup.sh`, `scripts/restore.sh`, `docs/DEPLOY.md`.
- `docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.prod.example config` succeeds.
- Run `bash scripts/prod-local.sh > logs/prod-local.log 2>&1`; the log must contain `SMOKE: PASS`. Bring the production stack down afterwards and leave the development stack (`podstore`) running. The production stack uses its own compose project name and volumes; it never touches the development database.
- Meilisearch in production uses a search-only key for queries and a separate key for indexing.
