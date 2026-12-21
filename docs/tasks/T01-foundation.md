# T01: foundation

Goal: an empty but running stack. No product data, no real UI beyond a placeholder home page.

## Items

1. Root workspace: `package.json` (private, scripts `dev`, `build`, `typecheck`, `test`, `lint` that run across workspaces), `pnpm-workspace.yaml` covering `apps/*`, `packages/*`, `tools/*`, a root `.gitignore` (node_modules, .env, .next, .medusa, dist, logs/*.log, uploads), `.nvmrc`, and a short `README.md` with the exact commands to start everything.
2. `infra/docker-compose.yml` with Postgres 17 on host port 55433, Redis 7 on 56379 and Meilisearch on 57700. Service names are exactly `postgres`, `redis`, `meilisearch`. Named volumes, healthchecks on all three, compose project name `podstore`. Development credentials come from `infra/.env.example` (copy it to `infra/.env`).
3. `apps/backend`: a Medusa 2.23.x application in TypeScript, configured from `apps/backend/.env` (commit `.env.example`): database on 55433, Redis on 56379, HTTP port 59000, CORS for `http://localhost:58000`. Create it without interactive prompts; if `create-medusa-app` cannot run unattended, set the project up by hand from the installed packages. Run the database migrations. Create one admin user from values in `.env` through a script `pnpm --filter backend run seed:admin` that is safe to run twice.
4. One US region (USD) and one sales channel created by an idempotent seed script `pnpm --filter backend run seed:base`, plus a publishable API key written to `apps/storefront/.env.local` (git-ignored) by that script.
5. `packages/tokens`: `build.mjs` runs the kit's `scripts/build_tokens.mjs` (kit path from argument or `~/Documents/DeepSeek-Skills/ux-ui-kit`), keeps the light theme, appends `brand.css`, and writes `dist/tokens.css` under `:root`. Port the approach from `~/Documents/13_Dev-Projects/keepsake-pod-theme/dev/build-tokens.mjs` and copy that project's `dev/brand.css` as the starting brand layer. Add a contrast check script that measures the text and button pairs in the output and exits non-zero under 4.5:1.
6. `apps/storefront`: Next.js 16.4.x, App Router, TypeScript strict, port 58000. It imports `packages/tokens/dist/tokens.css` once in the root layout. The home page is a server component that calls the backend store API for the region list and shows the store name and the region currency, with a visible error state when the backend is down. No CSS framework; plain CSS modules reading tokens.
7. `apps/backend` exposes `GET /store/pod/health` returning `{ ok: true, version }` from a route file, and one unit test for it. The storefront has one test for the home page error state.
8. `scripts/dev-up.sh` starts Docker services, waits for health, starts backend and storefront in the background with logs in `logs/`, and writes their pids to `logs/*.pid`. `scripts/dev-down.sh` stops backend and storefront (Docker stays up).

## Acceptance

`bash scripts/gate.sh` prints `GATE: PASS`. Then stop the two app servers with `scripts/dev-down.sh`.

Write `docs/tasks/T01-report.md` as described in `AGENTS.md`.
