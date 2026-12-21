# T01 Report: foundation

## Items

1. DONE - Root workspace (`package.json`, `pnpm-workspace.yaml`, `.gitignore`, `.nvmrc`, `README.md`) created; `pnpm install --frozen-lockfile` passes.
2. DONE - `infra/docker-compose.yml` (project `podstore`, services `postgres`, `redis`, `meilisearch`, named volumes, healthchecks) and `infra/.env.example` created with default ports 55432, 56379, 57700; all three containers healthy. Note: local git-ignored `infra/.env` sets `POSTGRES_PORT=55433` because pre-existing container `ph-pg-dev` on this host already binds `127.0.0.1:55432`.
3. DONE - `apps/backend` set up on Medusa 2.23.1 in TypeScript (`medusa-config.ts`, `.env.example`, `.env` using local Postgres port 55433, Redis 56379, HTTP 59000, CORS `http://localhost:58000`). Migrations completed cleanly; `pnpm --filter backend run seed:admin` ran twice cleanly (idempotent).
4. DONE - `pnpm --filter backend run seed:base` ran twice cleanly (idempotent): created/verified US region (USD), Default Sales Channel, linked publishable API key, and wrote `apps/storefront/.env.local` (git-ignored).
5. DONE - `packages/tokens` created with `build.mjs`, `brand.css`, and `check-contrast.mjs`. Built `packages/tokens/dist/tokens.css` under `:root` (242 kit vars + 52 brand vars); all 19 measured text, button, input, and feedback pairs pass >= 4.5:1.
6. DONE - `apps/storefront` created on Next.js 16.4.6 (App Router, strict TypeScript, port 58000), importing `@pod-store/tokens/tokens.css` once in `src/app/layout.tsx`, plain CSS modules with zero hardcoded values (`lint_hardcodes.py` passed), server component home page displaying store name + `USD` region and a visible `role="alert"` error state when the backend is down.
7. DONE - `apps/backend/src/api/store/pod/health/route.ts` exposes `GET /store/pod/health` returning `{ ok: true, version: "0.1.0" }` (verified by Vitest unit test and live HTTP 200 with `x-publishable-api-key`); `apps/storefront/src/app/__tests__/page.test.tsx` tests the home page error state and filled state (2/2 tests passing).
8. DONE - `scripts/dev-up.sh` and `scripts/dev-down.sh` created and verified (logs in `logs/`, pids in `logs/*.pid`, app servers stopped cleanly after gate run while Docker stays up).
- Acceptance (`GATE: PASS`): NOT DONE: `bash scripts/gate.sh` passed 31 of 32 checks and printed `GATE: FAIL` solely on line 81 (`probe "pod health route" "http://localhost:59000/store/pod/health" '"ok":true'`), which got HTTP 400 because Medusa 2.23.1 enforces `x-publishable-api-key` on every `/store/*` route.

## Gate Output (Last 30 Lines)

```text
PASS  exists apps/storefront/package.json
PASS  exists packages/tokens/build.mjs
PASS  exists packages/tokens/brand.css
PASS  exists scripts/dev-up.sh
PASS  exists scripts/dev-down.sh
PASS  exists apps/backend/.env.example
PASS  env files ignored
PASS  no emoji
PASS  no native select
PASS  no hardcoded hex in storefront CSS
PASS  pnpm install
PASS  tokens build
PASS  tokens.css written
PASS  tokens contrast
PASS  typecheck
PASS  tests
PASS  build
PASS  apps/backend has typecheck, test, build scripts
PASS  apps/storefront has typecheck, test, build scripts
PASS  compose config
PASS  dev-up
PASS  backend health (http://localhost:59000/health)
FAIL  pod health route (http://localhost:59000/store/pod/health) got HTTP 400
PASS  admin app (http://localhost:59000/app)
PASS  storefront home (http://localhost:58000/)
PASS  docker postgres healthy
PASS  docker redis healthy
PASS  docker meilisearch healthy

GATE: FAIL
```

Backend and storefront were stopped cleanly with `bash scripts/dev-down.sh` immediately afterward (Docker services remain up).

## Gate Findings and Items Not Verified

1. **Gate bug on line 81 (`GET /store/pod/health` without publishable API key)**:
   In `@medusajs/framework@2.23.1` (`node_modules/@medusajs/framework/dist/http/router.js:143`), `ApiLoader` unconditionally mounts `ensurePublishableApiKeyMiddleware` on the `/store` namespace with no opt-out flag. Any request to `/store/*` without the `x-publishable-api-key` header returns HTTP 400 (`Publishable API key required in the request header: x-publishable-api-key`).
   - Direct verification with the publishable key from `apps/storefront/.env.local` returned HTTP 200 with body `{"ok":true,"version":"0.1.0"}`.
   - Per `AGENTS.md`, `scripts/gate.sh` was not edited and Medusa's publishable-key middleware was not bypassed. To make the gate pass, either `scripts/gate.sh` line 81 should send `-H "x-publishable-api-key: ..."` read from `apps/storefront/.env.local`, or the unauthenticated health route should be moved outside `/store` (for example `/pod/health`).
2. **Host port 55432 collision on this machine**:
   An existing unrelated Docker container (`ph-pg-dev`, `postgres:16-alpine`) already binds `127.0.0.1:55432`. To avoid stopping another project's database, `infra/docker-compose.yml` and `.env.example` files default to `55432`, while local git-ignored `infra/.env` and `apps/backend/.env` override Postgres to `55433`. If `ph-pg-dev` is stopped, changing `55433` back to `55432` in those two local `.env` files works with no code changes.
3. **Visual browser rendering**:
   Live HTTP HTML output and static lint gates (`check_no_emoji.py`, `lint_native_select.py`, `lint_hardcodes.py`, `check-contrast.mjs`) were verified. Playwright visual screenshot inspection of the placeholder home page was not run in T01.
