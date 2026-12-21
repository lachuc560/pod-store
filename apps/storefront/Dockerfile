# syntax=docker/dockerfile:1.7
# Production multi-stage Dockerfile for POD Store storefront (Next.js 16.4.x)

FROM node:26.13.0-bookworm-slim AS base
ENV DEBIAN_FRONTEND="noninteractive"
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV CI="1"
ENV NEXT_TELEMETRY_DISABLED="1"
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
RUN pnpm install --frozen-lockfile --filter storefront... --filter @pod-store/tokens... --filter @pod-store/personalizer...

FROM deps AS builder
WORKDIR /app
COPY packages/tokens ./packages/tokens
COPY packages/personalizer ./packages/personalizer
COPY data ./data
COPY apps/storefront ./apps/storefront

ARG NEXT_PUBLIC_MEDUSA_BACKEND_URL=""
ARG NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=""
ARG NEXT_PUBLIC_STORE_NAME="POD Store"
ARG NEXT_PUBLIC_STORE_URL=""
ARG NEXT_PUBLIC_MEDIA_BASE_URL=""

ENV NODE_ENV="production"
ENV NEXT_STANDALONE="1"
# Standalone builds bake next.config in at build time; Caddy compresses (see next.config.ts)
ENV NEXT_COMPRESS="0"
ENV NEXT_PUBLIC_MEDUSA_BACKEND_URL="$NEXT_PUBLIC_MEDUSA_BACKEND_URL"
ENV NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY="$NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY"
ENV NEXT_PUBLIC_STORE_NAME="$NEXT_PUBLIC_STORE_NAME"
ENV NEXT_PUBLIC_STORE_URL="$NEXT_PUBLIC_STORE_URL"
ENV NEXT_PUBLIC_MEDIA_BASE_URL="$NEXT_PUBLIC_MEDIA_BASE_URL"

# F19: Always build design tokens inside the builder stage (works from a clean checkout without host Node)
RUN node /app/packages/tokens/build.mjs \
  && test -s /app/packages/tokens/dist/tokens.css
RUN mkdir -p /app/apps/storefront/public
RUN pnpm --filter storefront run build

FROM node:26.13.0-bookworm-slim AS runner
WORKDIR /app
ENV DEBIAN_FRONTEND="noninteractive"
ENV NODE_ENV="production"
ENV NEXT_TELEMETRY_DISABLED="1"
ENV PORT="58000"
ENV HOSTNAME="0.0.0.0"

RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Standalone Next.js output preserves monorepo directory layout under /app/apps/storefront
COPY --from=builder --chown=node:node /app/apps/storefront/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/storefront/.next/static ./apps/storefront/.next/static
COPY --from=builder --chown=node:node /app/apps/storefront/public ./apps/storefront/public
COPY --from=builder --chown=node:node /app/data ./data

RUN mkdir -p /app/apps/storefront/.next/cache \
  && chown -R node:node /app/apps/storefront/.next/cache

WORKDIR /app/apps/storefront
USER node
EXPOSE 58000

HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=5 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-58000}/health" >/dev/null || exit 1

CMD ["node", "server.js"]
