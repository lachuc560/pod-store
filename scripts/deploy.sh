#!/usr/bin/env bash
# Single clean-checkout deployment, update, and rollback script for POD Store (F19, F20, F24).
#
# Usage:
#   bash scripts/deploy.sh deploy   [--project <name>] [--env-file <path>] [--compose-file <path>] [--skip-backup] [--skip-smoke] [--insecure]
#   bash scripts/deploy.sh rollback [--project <name>] [--env-file <path>] [--compose-file <path>] [--tag <image-tag>]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/parse-env.sh
. "$ROOT/scripts/lib/parse-env.sh"

ACTION="deploy"
if [ $# -gt 0 ] && [[ "$1" != --* ]] && [[ "$1" != -* ]]; then
  ACTION="$1"
  shift
fi

PROJECT_NAME="podstore-prod"
COMPOSE_FILE="$ROOT/infra/docker-compose.prod.yml"
ENV_FILE="$ROOT/infra/.env.prod"
SKIP_BACKUP=0
SKIP_SMOKE=0
INSECURE_TLS=0
ROLLBACK_TAG=""

usage() {
  cat <<'EOF'
Usage: scripts/deploy.sh <deploy|rollback> [options]
  --project <name>        Compose project name (default: podstore-prod)
  --compose-file <path>   Compose file (default: infra/docker-compose.prod.yml)
  --env-file <path>       Production env file (default: infra/.env.prod)
  --skip-backup           Skip automatic pre-migration backup on update
  --skip-smoke            Skip built-in post-deploy smoke checks (used when caller runs extended smoke suite)
  --insecure              Pass --insecure / -k to TLS smoke probes (for localhost internal cert)
  --tag <commit-tag>      For rollback: explicit image tag to restart (defaults to previous deployed tag)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT_NAME="$2"; shift 2 ;;
    --compose-file) COMPOSE_FILE="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --skip-backup) SKIP_BACKUP=1; shift ;;
    --skip-smoke) SKIP_SMOKE=1; shift ;;
    --insecure) INSECURE_TLS=1; shift ;;
    --tag) ROLLBACK_TAG="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

# 1. Check Docker and Compose versions
if ! command -v docker >/dev/null 2>&1; then
  echo "FAIL  docker CLI is required" >&2
  exit 1
fi
DOCKER_VER="$(docker --version)"
COMPOSE_VER="$(docker compose version)"
echo "INFO  $DOCKER_VER | $COMPOSE_VER"

if [ ! -f "$ENV_FILE" ]; then
  echo "FAIL  env file not found: $ENV_FILE" >&2
  exit 1
fi
load_env_file_strict "$ENV_FILE"

mkdir -p "$ROOT/logs"
CURRENT_TAG_FILE="$ROOT/logs/deploy-${PROJECT_NAME}-current.tag"
PREV_TAG_FILE="$ROOT/logs/deploy-${PROJECT_NAME}-prev.tag"

dc() {
  IMAGE_TAG="${IMAGE_TAG:-latest}" docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

update_env_var() {
  local key="$1"
  local val="$2"
  node -e '
    const fs = require("fs");
    const [file, key, val] = process.argv.slice(1);
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    let replaced = false;
    const out = lines.map((line) => {
      if (line.startsWith(key + "=")) {
        replaced = true;
        return key + "=" + val;
      }
      return line;
    });
    if (!replaced) out.push(key + "=" + val);
    fs.writeFileSync(file, out.join("\n"));
  ' "$ENV_FILE" "$key" "$val"
  chmod 600 "$ENV_FILE" 2>/dev/null || true
}

if [ "$ACTION" = "rollback" ]; then
  if [ -z "$ROLLBACK_TAG" ]; then
    if [ ! -s "$PREV_TAG_FILE" ]; then
      echo "FAIL  no previous image tag recorded at $PREV_TAG_FILE; pass --tag <git-sha>" >&2
      exit 1
    fi
    ROLLBACK_TAG="$(tr -d '[:space:]' < "$PREV_TAG_FILE")"
  fi
  for img in "podstore-backend-server:${ROLLBACK_TAG}" "podstore-backend-worker:${ROLLBACK_TAG}" "podstore-storefront:${ROLLBACK_TAG}"; do
    if ! docker image inspect "$img" >/dev/null 2>&1; then
      echo "FAIL  rollback image not found locally: $img" >&2
      exit 1
    fi
  done
  echo "INFO  rolling back project '$PROJECT_NAME' to previous image tag '$ROLLBACK_TAG'..."
  echo "WARN  if the failed release included a non-backward-compatible DB migration, ALSO restore the pre-migration backup with scripts/restore.sh --switch"
  IMAGE_TAG="$ROLLBACK_TAG" dc up -d --no-build --wait backend-server backend-worker storefront
  echo "$ROLLBACK_TAG" > "$CURRENT_TAG_FILE"
  echo "ROLLBACK: OK project=$PROJECT_NAME tag=$ROLLBACK_TAG"
  exit 0
fi

if [ "$ACTION" != "deploy" ]; then
  echo "FAIL  unknown action '$ACTION' (expected deploy or rollback)" >&2
  exit 1
fi

# Determine immutable commit tag and preserve previous tag for rollback (F24)
GIT_SHA="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || date -u +%Y%m%d%H%M%S)"
IMAGE_TAG="${IMAGE_TAG:-$GIT_SHA}"
export IMAGE_TAG
if [ -s "$CURRENT_TAG_FILE" ]; then
  PREV_TAG="$(tr -d '[:space:]' < "$CURRENT_TAG_FILE")"
  if [ -n "$PREV_TAG" ] && [ "$PREV_TAG" != "$IMAGE_TAG" ]; then
    echo "$PREV_TAG" > "$PREV_TAG_FILE"
    echo "INFO  recorded previous image tag '$PREV_TAG' for rollback"
  fi
fi

# 2. Build design tokens BEFORE building storefront image (F19)
echo "INFO  building design tokens (packages/tokens/dist/tokens.css)..."
if command -v node >/dev/null 2>&1; then
  node "$ROOT/packages/tokens/build.mjs"
fi

# 3. Start data services first
echo "INFO  starting data services (postgres, redis, meilisearch) for project '$PROJECT_NAME'..."
dc up -d --wait postgres redis meilisearch

# 4. Pre-migration backup on updates when an existing database already has migrations (F24)
if [ "$SKIP_BACKUP" != "1" ]; then
  HAS_MIGRATIONS="$(dc exec -T postgres psql -U "${POSTGRES_USER:-podstore}" -d "${POSTGRES_DB:-podstore}" -At -c \
    "SELECT CASE WHEN to_regclass('public.\"mikro_orm_migrations\"') IS NULL THEN 0 ELSE 1 END;" 2>/dev/null | tr -d '[:space:]' || echo 0)"
  if [ "$HAS_MIGRATIONS" = "1" ]; then
    echo "INFO  existing database detected; taking pre-migration backup before applying migrations..."
    bash "$ROOT/scripts/backup.sh" \
      --project "$PROJECT_NAME" \
      --compose-file "$COMPOSE_FILE" \
      --env-file "$ENV_FILE" \
      --backup-dir "${BACKUP_DIR:-$ROOT/backups}"
  fi
fi

# 5. Build backend images (server + worker) tagged with git commit
echo "INFO  building backend-server and backend-worker images (tag=$IMAGE_TAG)..."
dc build backend-server backend-worker

# 6. Provision Meilisearch scoped keys in order BEFORE starting apps (F19)
echo "INFO  provisioning scoped Meilisearch search-only and indexing keys..."
MEILI_KEYS_OUT="$(dc run --rm --no-deps --entrypoint node backend-server -e '
  const { ensureScopedMeiliKeys } = require("./src/scripts/meili-provision-keys.js");
  ensureScopedMeiliKeys(process.env.MEILI_HOST, process.env.MEILI_MASTER_KEY)
    .then(({ searchKey, indexKey }) => {
      console.log("MEILI_SEARCH_KEY=" + searchKey);
      console.log("MEILI_INDEX_KEY=" + indexKey);
    })
    .catch((err) => { console.error(err); process.exit(1); });
')"
MEILI_SEARCH_KEY="$(echo "$MEILI_KEYS_OUT" | grep '^MEILI_SEARCH_KEY=' | tail -1 | cut -d= -f2-)"
MEILI_INDEX_KEY="$(echo "$MEILI_KEYS_OUT" | grep '^MEILI_INDEX_KEY=' | tail -1 | cut -d= -f2-)"
if [ -z "$MEILI_SEARCH_KEY" ] || [ -z "$MEILI_INDEX_KEY" ] || [ "$MEILI_SEARCH_KEY" = "$MEILI_INDEX_KEY" ]; then
  echo "FAIL  failed to provision distinct Meilisearch keys" >&2
  exit 1
fi
update_env_var "MEILI_SEARCH_KEY" "$MEILI_SEARCH_KEY"
update_env_var "MEILI_INDEX_KEY" "$MEILI_INDEX_KEY"
load_env_file_strict "$ENV_FILE"
echo "OK    provisioned distinct Meilisearch search-only and indexing keys"

# 7. Run Medusa database migrations as a one-off container BEFORE app starts (F19, F24)
echo "INFO  running Medusa database migrations..."
dc run --rm --no-deps backend-server ./node_modules/.bin/medusa db:migrate

# 8. Seed admin user & base store (idempotent) and write publishable API key to env file (F19, F20)
echo "INFO  seeding admin user and provisioning publishable API key..."
dc run --rm --no-deps backend-server ./node_modules/.bin/medusa exec ./src/scripts/seed-admin.js
SEED_OUT="$(dc run --rm --no-deps backend-server ./node_modules/.bin/medusa exec ./src/scripts/seed-base.js)"
echo "$SEED_OUT"
PK="$(echo "$SEED_OUT" | grep -oE 'PUBLISHABLE_API_KEY=pk_[A-Za-z0-9]+' | tail -1 | cut -d= -f2-)"
if [ -z "$PK" ]; then
  echo "FAIL  could not extract PUBLISHABLE_API_KEY from seed-base output" >&2
  exit 1
fi
update_env_var "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY" "$PK"
load_env_file_strict "$ENV_FILE"
echo "OK    publishable API key written to $ENV_FILE"

# 9. Import catalogue & reindex Meilisearch with scoped MEILI_INDEX_KEY
echo "INFO  importing catalogue (idempotent)..."
dc run --rm --no-deps backend-server node /app/tools/catalog/import.mjs --live
echo "INFO  reindexing Meilisearch with scoped MEILI_INDEX_KEY..."
dc run --rm --no-deps backend-server ./node_modules/.bin/medusa exec ./src/scripts/search-reindex.js

# 10. Build storefront image AFTER publishable key is provisioned, passing NEXT_PUBLIC_* build args (F20)
echo "INFO  building storefront image (tag=$IMAGE_TAG) with NEXT_PUBLIC_* build args..."
dc build \
  --build-arg "NEXT_PUBLIC_MEDUSA_BACKEND_URL=${MEDUSA_BACKEND_URL}" \
  --build-arg "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=${NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY}" \
  --build-arg "NEXT_PUBLIC_STORE_NAME=${STORE_NAME:-POD Store}" \
  --build-arg "NEXT_PUBLIC_STORE_URL=${STOREFRONT_URL}" \
  --build-arg "NEXT_PUBLIC_MEDIA_BASE_URL=${NEXT_PUBLIC_MEDIA_BASE_URL:-}" \
  storefront

# 11. Start application services & Caddy
echo "INFO  starting backend-server, backend-worker, storefront, and caddy..."
dc up -d --wait backend-server backend-worker storefront caddy
echo "$IMAGE_TAG" > "$CURRENT_TAG_FILE"
if [ ! -s "$PREV_TAG_FILE" ]; then
  echo "$IMAGE_TAG" > "$PREV_TAG_FILE"
fi

if [ "$SKIP_SMOKE" = "1" ]; then
  echo "DEPLOY: OK project=$PROJECT_NAME tag=$IMAGE_TAG"
  exit 0
fi

# 12. Smoke checks
BASE_URL="${STOREFRONT_URL}"
UPTIME_ARGS=(--base-url "$BASE_URL")
if [ "$INSECURE_TLS" = "1" ]; then
  UPTIME_ARGS+=(--insecure)
fi
bash "$ROOT/scripts/uptime-check.sh" "${UPTIME_ARGS[@]}"
echo "DEPLOY: OK project=$PROJECT_NAME tag=$IMAGE_TAG"
