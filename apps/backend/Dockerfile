# syntax=docker/dockerfile:1.7
# Production multi-stage Dockerfile for POD Store backend (Medusa 2.23.x)
# Targets:
#   - server: serves storefront/admin HTTP API and Medusa Admin UI
#   - worker: processes background jobs and workflow subscribers (admin UI disabled)

FROM node:26.13.0-bookworm-slim AS base
ENV DEBIAN_FRONTEND="noninteractive"
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV CI="1"
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@11.25.0

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/backend/package.json ./apps/backend/package.json
COPY apps/storefront/package.json ./apps/storefront/package.json
COPY packages/personalizer/package.json ./packages/personalizer/package.json
COPY packages/tokens/package.json ./packages/tokens/package.json
RUN pnpm install --frozen-lockfile --filter backend... --filter @pod-store/personalizer...

FROM deps AS builder
WORKDIR /app
COPY packages/personalizer ./packages/personalizer
COPY apps/backend ./apps/backend
COPY data ./data
COPY tools/catalog ./tools/catalog
ENV NODE_ENV="production"
ENV MEDUSA_BUILD="1"
RUN pnpm --filter backend run build

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV="production"
ENV PORT="59000"
ENV HOST="0.0.0.0"
ENV CATALOG_DATA_DIR="/app/data"
ENV PRIVATE_DATA_ROOT="/app/data/private"
ENV LOCAL_PRIVATE_UPLOAD_DIR="/app/data/private/uploads"
ENV FULFIL_LOG_DIR="/app/logs/fulfil"

# Copy installed workspace dependencies and compiled Medusa server bundle directly
# into /app/apps/backend so process.cwd() stays /app/apps/backend and ../../data resolves to /app/data.
COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=builder --chown=node:node /app/packages/personalizer ./packages/personalizer
COPY --from=builder --chown=node:node /app/data ./data
COPY --from=builder --chown=node:node /app/tools/catalog ./tools/catalog
COPY --from=builder --chown=node:node /app/apps/backend/.medusa/server ./apps/backend
# Problem alerts run inside this image: Postgres is not reachable from the host.
COPY --chown=node:node scripts/check-problems-alert.mjs ./scripts/check-problems-alert.mjs
COPY --chown=node:node tools/demo/lib.mjs ./tools/demo/lib.mjs

RUN mkdir -p /app/apps/backend/uploads /app/data/private/print /app/data/private/private /app/data/private/manual /app/data/private/uploads /app/logs/fulfil /app/logs/mail \
  && chown -R node:node /app/apps/backend/uploads /app/data/private /app/logs

WORKDIR /app/apps/backend
EXPOSE 59000

FROM runtime AS server
ENV MEDUSA_WORKER_MODE="server"
ENV MEDUSA_DISABLE_ADMIN="false"
USER node
HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=5 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-59000}/health" >/dev/null || exit 1
CMD ["./node_modules/.bin/medusa", "start", "-H", "0.0.0.0", "-p", "59000", "--json"]

FROM runtime AS worker
ENV MEDUSA_WORKER_MODE="worker"
ENV MEDUSA_DISABLE_ADMIN="true"
USER node
HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=5 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-59000}/health" >/dev/null || exit 1
CMD ["./node_modules/.bin/medusa", "start", "-H", "0.0.0.0", "-p", "59000", "--json"]
