#!/usr/bin/env bash
# Creates a compressed PostgreSQL dump, uploads archive, and private-data archive for POD Store.
# Meilisearch is intentionally excluded because it is rebuildable from PostgreSQL via `search:reindex`.
#
# F8/F16/F17:
# - Uses strict env file parser (no source, no eval).
# - Archives durable private data root (/app/data/private: print files, private assets, manual bundles, uploads)
#   and public uploads (/app/apps/backend/uploads), mounting named Docker volumes directly so backups work
#   even while backend containers are stopped.
# - Fails loudly if an expected directory/volume is missing (never succeeds with a fake empty archive).
# - Writes counts and bytes per archive + key table row counts into manifest.json.
# - When STORAGE_PROVIDER=s3, records bucket and prefix in manifest.json and prints versioning notice.
# - Stages into a temp directory and promotes atomically only after validation & checksums pass.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/parse-env.sh
. "$ROOT/scripts/lib/parse-env.sh"

COMPOSE_FILE="$ROOT/infra/docker-compose.prod.yml"
PROJECT_NAME=""
ENV_FILE=""
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
WEEK_STAMP="$(date -u +%G-W%V)"
FORCE_WEEKLY=0
DAILY_KEEP=14
WEEKLY_KEEP=8
UPLOADS_SOURCE=""
PRIVATE_SOURCE=""

usage() {
  cat <<'EOF'
Usage: scripts/backup.sh [options]
  --compose-file <path>   Docker Compose file (default: infra/docker-compose.prod.yml)
  --project <name>        Docker Compose project name (-p)
  --env-file <path>       Env file for Compose & credentials (parsed strictly, never sourced)
  --backup-dir <path>     Root directory for daily/ and weekly/ backups
  --uploads-dir <path>    Local uploads directory (overrides Docker volume detection)
  --private-dir <path>    Local private data root (overrides Docker volume detection)
  --timestamp <stamp>     Override UTC timestamp (YYYYMMDD-HHMMSS)
  --weekly                Also promote this backup to weekly/
  --daily-keep <n>        Number of daily backups to retain (default: 14)
  --weekly-keep <n>       Number of weekly backups to retain (default: 8)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --compose-file) COMPOSE_FILE="$2"; shift 2 ;;
    --project) PROJECT_NAME="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    --uploads-dir) UPLOADS_SOURCE="$2"; shift 2 ;;
    --private-dir) PRIVATE_SOURCE="$2"; shift 2 ;;
    --timestamp) TIMESTAMP="$2"; shift 2 ;;
    --weekly) FORCE_WEEKLY=1; shift ;;
    --daily-keep) DAILY_KEEP="$2"; shift 2 ;;
    --weekly-keep) WEEKLY_KEEP="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ -n "$ENV_FILE" ]; then
  load_env_file_strict "$ENV_FILE"
fi

POSTGRES_USER="${POSTGRES_USER:-podstore}"
POSTGRES_DB="${POSTGRES_DB:-podstore}"
STORAGE_PROVIDER="${STORAGE_PROVIDER:-local}"
S3_BUCKET="${S3_BUCKET:-}"
S3_PREFIX="${S3_PREFIX:-}"
S3_ENDPOINT="${S3_ENDPOINT:-}"
BACKUP_S3_BUCKET="${BACKUP_S3_BUCKET:-}"
BACKUP_S3_ENDPOINT="${BACKUP_S3_ENDPOINT:-}"
BACKUP_S3_PREFIX="${BACKUP_S3_PREFIX:-podstore-backups}"
BACKUP_ENCRYPTION_KEY="${BACKUP_ENCRYPTION_KEY:-}"
BACKUP_ENCRYPTION_KEY_FILE="${BACKUP_ENCRYPTION_KEY_FILE:-}"

COMPOSE_ARGS=()
if [ -n "$PROJECT_NAME" ]; then
  COMPOSE_ARGS+=(-p "$PROJECT_NAME")
fi
COMPOSE_ARGS+=(-f "$COMPOSE_FILE")
if [ -n "$ENV_FILE" ]; then
  COMPOSE_ARGS+=(--env-file "$ENV_FILE")
fi

# Determine effective project name for named-volume lookup
EFFECTIVE_PROJECT="$PROJECT_NAME"
if [ -z "$EFFECTIVE_PROJECT" ]; then
  EFFECTIVE_PROJECT="$(docker compose "${COMPOSE_ARGS[@]}" config --format json 2>/dev/null \
    | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.name||"");' 2>/dev/null || true)"
fi

umask 077
mkdir -p "$BACKUP_DIR/daily" "$BACKUP_DIR/weekly"
chmod 700 "$BACKUP_DIR" "$BACKUP_DIR/daily" "$BACKUP_DIR/weekly" 2>/dev/null || true

STAGE_DIR="$BACKUP_DIR/.staging-${TIMESTAMP}-$$"
DAILY_DIR="$BACKUP_DIR/daily/$TIMESTAMP"
mkdir -p "$STAGE_DIR"
cleanup_stage() {
  if [ -d "$STAGE_DIR" ]; then
    rm -rf "$STAGE_DIR"
  fi
}
trap cleanup_stage EXIT

echo "INFO  dumping PostgreSQL database '$POSTGRES_DB'..."
docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --clean --if-exists \
  | gzip -9 > "$STAGE_DIR/postgres.sql.gz"

if [ ! -s "$STAGE_DIR/postgres.sql.gz" ]; then
  echo "FAIL  postgres.sql.gz is empty" >&2
  exit 1
fi

# Capture exact row counts from source database for manifest verification during restore (F18)
query_table_count() {
  local tbl="$1"
  docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "
      SELECT CASE
        WHEN to_regclass('public.\"$tbl\"') IS NULL THEN -1
        ELSE (SELECT count(*) FROM \"$tbl\")
      END;
    " 2>/dev/null | tr -d '[:space:]'
}

CNT_ORDERS="$(query_table_count "order")"
CNT_PRODUCTS="$(query_table_count "product")"
CNT_FULFIL_REQUESTS="$(query_table_count "fulfil_request")"
CNT_FULFIL_STATES="$(query_table_count "fulfil_order_state")"
CNT_POD_TEMPLATES="$(query_table_count "pod_template")"
CNT_POD_DESIGNS="$(query_table_count "pod_design")"

archive_directory_or_volume() {
  local label="$1"
  local explicit_dir="$2"
  local vol_suffix="$3"
  local fallback_host_dir="$4"
  local out_tar="$5"

  if [ -n "$explicit_dir" ]; then
    if [ ! -d "$explicit_dir" ]; then
      echo "FAIL  expected $label directory is missing: $explicit_dir" >&2
      exit 1
    fi
    tar -C "$explicit_dir" -czf "$out_tar" .
    return 0
  fi

  local vol_name="${EFFECTIVE_PROJECT}_${vol_suffix}"
  if [ -n "$EFFECTIVE_PROJECT" ] && docker volume inspect "$vol_name" >/dev/null 2>&1; then
    docker run --rm -v "${vol_name}:/src:ro" alpine:3.21 tar -C /src -czf - . > "$out_tar"
    return 0
  fi

  if [ -n "$fallback_host_dir" ] && [ -d "$fallback_host_dir" ]; then
    tar -C "$fallback_host_dir" -czf "$out_tar" .
    return 0
  fi

  echo "FAIL  expected $label storage is missing (neither volume '$vol_name' nor directory '${fallback_host_dir:-<none>}' exists)" >&2
  exit 1
}

echo "INFO  archiving public uploads (Meilisearch excluded; rebuildable via search:reindex)..."
archive_directory_or_volume \
  "uploads" \
  "$UPLOADS_SOURCE" \
  "uploads_data" \
  "$ROOT/apps/backend/uploads" \
  "$STAGE_DIR/uploads.tar.gz"

echo "INFO  archiving durable private data root (/app/data/private: print files, manual bundles, private uploads)..."
archive_directory_or_volume \
  "private-data" \
  "$PRIVATE_SOURCE" \
  "private_data" \
  "$ROOT/logs/fulfil" \
  "$STAGE_DIR/private-data.tar.gz"

if [ "$STORAGE_PROVIDER" = "s3" ]; then
  echo "INFO  STORAGE_PROVIDER=s3 (bucket=${S3_BUCKET:-<unset>}, prefix=${S3_PREFIX:-<root>}): object storage MUST have bucket versioning enabled (backup.sh records bucket metadata and does not copy the bucket)."
fi

tar_file_count() {
  local archive="$1"
  tar -tzf "$archive" | awk '!/\/$/ && $0 != "." && $0 != "./" { c++ } END { print c + 0 }'
}

file_bytes() {
  wc -c < "$1" | tr -d '[:space:]'
}

PG_BYTES="$(file_bytes "$STAGE_DIR/postgres.sql.gz")"
UP_BYTES="$(file_bytes "$STAGE_DIR/uploads.tar.gz")"
UP_FILES="$(tar_file_count "$STAGE_DIR/uploads.tar.gz")"
PRV_BYTES="$(file_bytes "$STAGE_DIR/private-data.tar.gz")"
PRV_FILES="$(tar_file_count "$STAGE_DIR/private-data.tar.gz")"

ENCRYPTED=0
ENCRYPTION_KEY_TMP=""
if [ -n "$BACKUP_ENCRYPTION_KEY_FILE" ]; then
  if [ ! -f "$BACKUP_ENCRYPTION_KEY_FILE" ]; then
    echo "FAIL  BACKUP_ENCRYPTION_KEY_FILE not found: $BACKUP_ENCRYPTION_KEY_FILE" >&2
    exit 1
  fi
  BACKUP_ENCRYPTION_KEY="$(cat "$BACKUP_ENCRYPTION_KEY_FILE")"
fi

ARCHIVE_PG="postgres.sql.gz"
ARCHIVE_UP="uploads.tar.gz"
ARCHIVE_PRV="private-data.tar.gz"

if [ -n "$BACKUP_ENCRYPTION_KEY" ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "FAIL  openssl is required when BACKUP_ENCRYPTION_KEY is set" >&2
    exit 1
  fi
  ENCRYPTED=1
  ENCRYPTION_KEY_TMP="$STAGE_DIR/.enc.key"
  printf '%s' "$BACKUP_ENCRYPTION_KEY" > "$ENCRYPTION_KEY_TMP"
  chmod 600 "$ENCRYPTION_KEY_TMP"

  for base in postgres.sql.gz uploads.tar.gz private-data.tar.gz; do
    openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
      -in "$STAGE_DIR/$base" -out "$STAGE_DIR/${base}.enc" -pass "file:$ENCRYPTION_KEY_TMP"
    rm -f "$STAGE_DIR/$base"
  done
  rm -f "$ENCRYPTION_KEY_TMP"

  ARCHIVE_PG="postgres.sql.gz.enc"
  ARCHIVE_UP="uploads.tar.gz.enc"
  ARCHIVE_PRV="private-data.tar.gz.enc"
  PG_BYTES="$(file_bytes "$STAGE_DIR/$ARCHIVE_PG")"
  UP_BYTES="$(file_bytes "$STAGE_DIR/$ARCHIVE_UP")"
  PRV_BYTES="$(file_bytes "$STAGE_DIR/$ARCHIVE_PRV")"
fi

M_TS="$TIMESTAMP" \
M_DB="$POSTGRES_DB" \
M_STORAGE_PROVIDER="$STORAGE_PROVIDER" \
M_ENCRYPTED="$ENCRYPTED" \
M_ARCHIVE_PG="$ARCHIVE_PG" \
M_ARCHIVE_UP="$ARCHIVE_UP" \
M_ARCHIVE_PRV="$ARCHIVE_PRV" \
M_PG_BYTES="$PG_BYTES" \
M_UP_FILES="$UP_FILES" \
M_UP_BYTES="$UP_BYTES" \
M_PRV_FILES="$PRV_FILES" \
M_PRV_BYTES="$PRV_BYTES" \
M_CNT_ORDERS="$CNT_ORDERS" \
M_CNT_PRODUCTS="$CNT_PRODUCTS" \
M_CNT_FULFIL_REQUESTS="$CNT_FULFIL_REQUESTS" \
M_CNT_FULFIL_STATES="$CNT_FULFIL_STATES" \
M_CNT_POD_TEMPLATES="$CNT_POD_TEMPLATES" \
M_CNT_POD_DESIGNS="$CNT_POD_DESIGNS" \
M_S3_BUCKET="$S3_BUCKET" \
M_S3_PREFIX="$S3_PREFIX" \
M_S3_ENDPOINT="$S3_ENDPOINT" \
M_DAILY_KEEP="$DAILY_KEEP" \
M_WEEKLY_KEEP="$WEEKLY_KEEP" \
M_OUT="$STAGE_DIR/manifest.json" \
node -e '
  const fs = require("fs");
  const encrypted = process.env.M_ENCRYPTED === "1";
  const pgName = process.env.M_ARCHIVE_PG;
  const upName = process.env.M_ARCHIVE_UP;
  const prvName = process.env.M_ARCHIVE_PRV;
  const manifest = {
    timestamp: process.env.M_TS,
    database: process.env.M_DB,
    storage_provider: process.env.M_STORAGE_PROVIDER,
    encrypted,
    ...(encrypted ? { encryption_cipher: "aes-256-cbc-pbkdf2" } : {}),
    includes: [pgName, upName, prvName],
    excluded: ["meilisearch (rebuildable via search:reindex)"],
    archives: {
      [pgName]: { files: 1, bytes: Number(process.env.M_PG_BYTES) },
      [upName]: { files: Number(process.env.M_UP_FILES), bytes: Number(process.env.M_UP_BYTES) },
      [prvName]: { files: Number(process.env.M_PRV_FILES), bytes: Number(process.env.M_PRV_BYTES) },
    },
    table_counts: {
      order: Number(process.env.M_CNT_ORDERS),
      product: Number(process.env.M_CNT_PRODUCTS),
      fulfil_request: Number(process.env.M_CNT_FULFIL_REQUESTS),
      fulfil_order_state: Number(process.env.M_CNT_FULFIL_STATES),
      pod_template: Number(process.env.M_CNT_POD_TEMPLATES),
      pod_design: Number(process.env.M_CNT_POD_DESIGNS),
    },
    object_storage:
      process.env.M_STORAGE_PROVIDER === "s3"
        ? {
            provider: "s3",
            bucket: process.env.M_S3_BUCKET || "",
            prefix: process.env.M_S3_PREFIX || "",
            endpoint: process.env.M_S3_ENDPOINT || "",
            versioning_required: true,
            note: "Object storage bucket is not copied by backup.sh; bucket versioning must be enabled.",
          }
        : null,
    retention: { daily: Number(process.env.M_DAILY_KEEP), weekly: Number(process.env.M_WEEKLY_KEEP) },
  };
  fs.writeFileSync(process.env.M_OUT, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
'

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$STAGE_DIR" && sha256sum "$ARCHIVE_PG" "$ARCHIVE_UP" "$ARCHIVE_PRV" manifest.json > SHA256SUMS)
else
  (cd "$STAGE_DIR" && shasum -a 256 "$ARCHIVE_PG" "$ARCHIVE_UP" "$ARCHIVE_PRV" manifest.json > SHA256SUMS)
fi
chmod 600 "$STAGE_DIR"/*

# Promote staged backup atomically only after every validation & checksum succeeded
rm -rf "$DAILY_DIR"
mv "$STAGE_DIR" "$DAILY_DIR"

# Weekly promotion: on Sundays (ISO day 7), if --weekly passed, or if this ISO week has no snapshot yet.
DAY_OF_WEEK="$(date -u +%u)"
WEEKLY_TARGET="$BACKUP_DIR/weekly/$WEEK_STAMP"
if [ "$FORCE_WEEKLY" = "1" ] || [ "$DAY_OF_WEEK" = "7" ] || [ ! -d "$WEEKLY_TARGET" ]; then
  rm -rf "$WEEKLY_TARGET"
  cp -R "$DAILY_DIR" "$WEEKLY_TARGET"
  echo "INFO  promoted weekly snapshot to $WEEKLY_TARGET"
fi

prune_dir() {
  local parent="$1"
  local keep="$2"
  [ -d "$parent" ] || return 0
  local entries=()
  while IFS= read -r line; do
    [ -n "$line" ] && entries+=("$line")
  done < <(find "$parent" -mindepth 1 -maxdepth 1 -type d | sort)
  local total="${#entries[@]}"
  if [ "$total" -gt "$keep" ]; then
    local remove_count=$((total - keep))
    for ((i = 0; i < remove_count; i++)); do
      rm -rf "${entries[$i]}"
      echo "INFO  pruned old backup ${entries[$i]}"
    done
  fi
}

prune_dir "$BACKUP_DIR/daily" "$DAILY_KEEP"
prune_dir "$BACKUP_DIR/weekly" "$WEEKLY_KEEP"

if [ -n "$BACKUP_S3_BUCKET" ]; then
  S3_DEST="s3://${BACKUP_S3_BUCKET}/${BACKUP_S3_PREFIX}/daily/${TIMESTAMP}/"
  echo "INFO  uploading backup to $S3_DEST..."
  if command -v aws >/dev/null 2>&1; then
    AWS_ARGS=()
    if [ -n "$BACKUP_S3_ENDPOINT" ]; then
      AWS_ARGS+=(--endpoint-url "$BACKUP_S3_ENDPOINT")
    fi
    aws "${AWS_ARGS[@]}" s3 cp "$DAILY_DIR" "$S3_DEST" --recursive --sse AES256 --only-show-errors
  elif command -v rclone >/dev/null 2>&1; then
    rclone copy "$DAILY_DIR" ":s3:${BACKUP_S3_BUCKET}/${BACKUP_S3_PREFIX}/daily/${TIMESTAMP}"
  else
    echo "FAIL  BACKUP_S3_BUCKET is set but neither 'aws' nor 'rclone' CLI is installed." >&2
    exit 1
  fi
  echo "INFO  off-site upload completed"
fi

echo "BACKUP: OK $DAILY_DIR (uploads=${UP_FILES} files/${UP_BYTES}B, private=${PRV_FILES} files/${PRV_BYTES}B)"
