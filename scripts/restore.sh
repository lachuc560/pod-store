#!/usr/bin/env bash
# Safely restores a backup produced by scripts/backup.sh into a NEW isolated database
# (<name>_restore_<timestamp>), validates migrations and manifest row counts, pauses
# fulfilment submissions in the restored database, and ONLY when `--switch` is passed
# stops backend writers, swaps databases (keeping the old one as <name>_before_<timestamp>),
# restores file volumes, and restarts backend services.
#
# Without `--switch`, nothing live changes.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/parse-env.sh
. "$ROOT/scripts/lib/parse-env.sh"

COMPOSE_FILE="$ROOT/infra/docker-compose.prod.yml"
PROJECT_NAME=""
ENV_FILE=""
BACKUP_DIR=""
DUMP_FILE=""
UPLOADS_ARCHIVE=""
PRIVATE_ARCHIVE=""
UPLOADS_DEST=""
PRIVATE_DEST=""
TARGET_DB=""
LIVE_DB_OVERRIDE=""
SWITCH_LIVE=0
STAMP="$(date -u +%Y%m%d%H%M%S)"

usage() {
  cat <<'EOF'
Usage: scripts/restore.sh [options]
  --backup-dir <dir>      Backup directory containing postgres.sql.gz, manifest.json, SHA256SUMS
  --dump <file.sql.gz>    Explicit compressed PostgreSQL dump file
  --uploads <file.tar.gz> Optional uploads archive to restore
  --private <file.tar.gz> Optional private-data archive to restore
  --uploads-dest <dir>    Destination directory for uploads extraction
  --private-dest <dir>    Destination directory for private-data extraction
  --compose-file <path>   Docker Compose file (default: infra/docker-compose.prod.yml)
  --project <name>        Docker Compose project name (-p)
  --env-file <path>       Env file for Compose & credentials (parsed strictly, never sourced)
  --live-db <name>        Override live database name (defaults to POSTGRES_DB)
  --target-db <name>      Override restore database name (default: <live_db>_restore_<timestamp>)
  --stamp <YYYYMMDDHHMMSS> Override timestamp suffix for restore/before database names
  --switch                After validation passes, stop backend server+worker, swap DBs
                          (keeping old as <name>_before_<timestamp>), restore volumes, and restart.
                          Without --switch, nothing live is touched.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    --dump) DUMP_FILE="$2"; shift 2 ;;
    --uploads) UPLOADS_ARCHIVE="$2"; shift 2 ;;
    --private) PRIVATE_ARCHIVE="$2"; shift 2 ;;
    --uploads-dest) UPLOADS_DEST="$2"; shift 2 ;;
    --private-dest) PRIVATE_DEST="$2"; shift 2 ;;
    --compose-file) COMPOSE_FILE="$2"; shift 2 ;;
    --project) PROJECT_NAME="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --live-db) LIVE_DB_OVERRIDE="$2"; shift 2 ;;
    --target-db) TARGET_DB="$2"; shift 2 ;;
    --stamp) STAMP="$2"; shift 2 ;;
    --switch) SWITCH_LIVE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ -n "$ENV_FILE" ]; then
  load_env_file_strict "$ENV_FILE"
fi

POSTGRES_USER="${POSTGRES_USER:-podstore}"
LIVE_DB="${LIVE_DB_OVERRIDE:-${POSTGRES_DB:-podstore}}"
RESTORE_DB="${TARGET_DB:-${LIVE_DB}_restore_${STAMP}}"
BEFORE_DB="${LIVE_DB}_before_${STAMP}"

for dbn in "$LIVE_DB" "$RESTORE_DB" "$BEFORE_DB"; do
  if ! [[ "$dbn" =~ ^[a-zA-Z0-9_]+$ ]]; then
    echo "FAIL  invalid database name: $dbn" >&2
    exit 1
  fi
done

if [ "$RESTORE_DB" = "$LIVE_DB" ]; then
  echo "FAIL  restore always stages into a new database distinct from live DB '$LIVE_DB'; pass --switch to cut over after checks" >&2
  exit 1
fi

MANIFEST_FILE=""
BACKUP_TIMESTAMP="unknown"
DECRYPT_TMP_DIR=""
cleanup_decrypt_tmp() {
  if [ -n "$DECRYPT_TMP_DIR" ] && [ -d "$DECRYPT_TMP_DIR" ]; then
    rm -rf "$DECRYPT_TMP_DIR"
  fi
}
trap cleanup_decrypt_tmp EXIT

if [ -n "$BACKUP_DIR" ]; then
  MANIFEST_FILE="$BACKUP_DIR/manifest.json"
  if [ ! -f "$BACKUP_DIR/SHA256SUMS" ]; then
    echo "FAIL  SHA256SUMS missing in $BACKUP_DIR" >&2
    exit 1
  fi
  echo "INFO  verifying backup checksums..."
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$BACKUP_DIR" && sha256sum -c SHA256SUMS >/dev/null)
  else
    (cd "$BACKUP_DIR" && shasum -a 256 -c SHA256SUMS >/dev/null)
  fi
  if [ -f "$MANIFEST_FILE" ]; then
    BACKUP_TIMESTAMP="$(node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(m.timestamp||"unknown");' "$MANIFEST_FILE")"
  fi

  IS_ENCRYPTED=0
  if [ -f "$BACKUP_DIR/postgres.sql.gz.enc" ]; then
    IS_ENCRYPTED=1
  elif [ -f "$MANIFEST_FILE" ] && node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(m.encrypted===true?0:1);' "$MANIFEST_FILE" 2>/dev/null; then
    IS_ENCRYPTED=1
  fi

  if [ "$IS_ENCRYPTED" = "1" ]; then
    BACKUP_ENCRYPTION_KEY="${BACKUP_ENCRYPTION_KEY:-}"
    BACKUP_ENCRYPTION_KEY_FILE="${BACKUP_ENCRYPTION_KEY_FILE:-}"
    if [ -n "$BACKUP_ENCRYPTION_KEY_FILE" ]; then
      if [ ! -f "$BACKUP_ENCRYPTION_KEY_FILE" ]; then
        echo "FAIL  BACKUP_ENCRYPTION_KEY_FILE not found: $BACKUP_ENCRYPTION_KEY_FILE" >&2
        exit 1
      fi
      BACKUP_ENCRYPTION_KEY="$(cat "$BACKUP_ENCRYPTION_KEY_FILE")"
    fi
    if [ -z "$BACKUP_ENCRYPTION_KEY" ]; then
      echo "FAIL  backup is encrypted; set BACKUP_ENCRYPTION_KEY or BACKUP_ENCRYPTION_KEY_FILE" >&2
      exit 1
    fi
    if ! command -v openssl >/dev/null 2>&1; then
      echo "FAIL  openssl is required to decrypt backup" >&2
      exit 1
    fi
    umask 077
    DECRYPT_TMP_DIR="$(mktemp -d)"
    KEY_TMP="$DECRYPT_TMP_DIR/.dec.key"
    printf '%s' "$BACKUP_ENCRYPTION_KEY" > "$KEY_TMP"
    chmod 600 "$KEY_TMP"

    for base in postgres.sql.gz uploads.tar.gz private-data.tar.gz; do
      if [ -f "$BACKUP_DIR/${base}.enc" ]; then
        openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
          -in "$BACKUP_DIR/${base}.enc" -out "$DECRYPT_TMP_DIR/$base" -pass "file:$KEY_TMP"
      fi
    done
    rm -f "$KEY_TMP"

    DUMP_FILE="${DUMP_FILE:-$DECRYPT_TMP_DIR/postgres.sql.gz}"
    [ -z "$UPLOADS_ARCHIVE" ] && [ -f "$DECRYPT_TMP_DIR/uploads.tar.gz" ] && UPLOADS_ARCHIVE="$DECRYPT_TMP_DIR/uploads.tar.gz"
    [ -z "$PRIVATE_ARCHIVE" ] && [ -f "$DECRYPT_TMP_DIR/private-data.tar.gz" ] && PRIVATE_ARCHIVE="$DECRYPT_TMP_DIR/private-data.tar.gz"
  else
    DUMP_FILE="${DUMP_FILE:-$BACKUP_DIR/postgres.sql.gz}"
    if [ -z "$UPLOADS_ARCHIVE" ] && [ -f "$BACKUP_DIR/uploads.tar.gz" ]; then
      UPLOADS_ARCHIVE="$BACKUP_DIR/uploads.tar.gz"
    fi
    if [ -z "$PRIVATE_ARCHIVE" ] && [ -f "$BACKUP_DIR/private-data.tar.gz" ]; then
      PRIVATE_ARCHIVE="$BACKUP_DIR/private-data.tar.gz"
    fi
  fi
fi

if [ -z "$DUMP_FILE" ] || [ ! -f "$DUMP_FILE" ]; then
  echo "FAIL  dump file not found: ${DUMP_FILE:-<none>}" >&2
  exit 1
fi

COMPOSE_ARGS=()
if [ -n "$PROJECT_NAME" ]; then
  COMPOSE_ARGS+=(-p "$PROJECT_NAME")
fi
COMPOSE_ARGS+=(-f "$COMPOSE_FILE")
if [ -n "$ENV_FILE" ]; then
  COMPOSE_ARGS+=(--env-file "$ENV_FILE")
fi

EFFECTIVE_PROJECT="$PROJECT_NAME"
if [ -z "$EFFECTIVE_PROJECT" ]; then
  EFFECTIVE_PROJECT="$(docker compose "${COMPOSE_ARGS[@]}" config --format json 2>/dev/null \
    | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.name||"");' 2>/dev/null || true)"
fi

psql_exec() {
  local db="$1"
  shift
  docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$db" -v ON_ERROR_STOP=1 "$@"
}

echo "INFO  creating fresh isolated restore database '$RESTORE_DB' (live DB '$LIVE_DB' untouched)..."
psql_exec postgres \
  -c "DROP DATABASE IF EXISTS \"$RESTORE_DB\";" \
  -c "CREATE DATABASE \"$RESTORE_DB\" OWNER \"$POSTGRES_USER\";" >/dev/null

echo "INFO  loading $DUMP_FILE into '$RESTORE_DB'..."
gunzip -c "$DUMP_FILE" | psql_exec "$RESTORE_DB" >/dev/null

# F7: Pause fulfilment submissions immediately in the restored database before any cutover or un-pause
echo "INFO  setting fulfilment submissions switch to 'paused' in '$RESTORE_DB'..."
psql_exec "$RESTORE_DB" -c "
  DO \$\$
  BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'fulfil_setting') THEN
      UPDATE \"fulfil_setting\"
      SET \"value\" = 'paused',
          \"updated_by\" = 'restore.sh',
          \"reason\" = 'Automatically paused after restore; reconcile payments and supplier orders before un-pausing.',
          \"updated_at\" = now()
      WHERE \"key\" = 'submissions_paused' AND \"deleted_at\" IS NULL;
      IF NOT FOUND THEN
        INSERT INTO \"fulfil_setting\" (\"id\", \"key\", \"value\", \"updated_by\", \"reason\", \"created_at\", \"updated_at\")
        VALUES ('flset_post_restore_pause', 'submissions_paused', 'paused', 'restore.sh', 'Automatically paused after restore; reconcile payments and supplier orders before un-pausing.', now(), now());
      END IF;
    END IF;
  END
  \$\$;
" >/dev/null

# F18: Verify migrations table exists & check key row counts against manifest.json
echo "INFO  verifying restored database '$RESTORE_DB'..."
MIG_COUNT="$(psql_exec "$RESTORE_DB" -At -c "
  SELECT CASE
    WHEN to_regclass('public.\"mikro_orm_migrations\"') IS NULL THEN -1
    ELSE (SELECT count(*) FROM \"mikro_orm_migrations\")
  END;
" | tr -d '[:space:]')"

if [ "${MIG_COUNT:--1}" -le 0 ]; then
  echo "FAIL  migrations table 'mikro_orm_migrations' is missing or empty in '$RESTORE_DB' (count=$MIG_COUNT)" >&2
  exit 1
fi
echo "OK    migrations table present ($MIG_COUNT applied migration(s))"

query_restored_count() {
  local tbl="$1"
  psql_exec "$RESTORE_DB" -At -c "
    SELECT CASE
      WHEN to_regclass('public.\"$tbl\"') IS NULL THEN -1
      ELSE (SELECT count(*) FROM \"$tbl\")
    END;
  " | tr -d '[:space:]'
}

R_ORDERS="$(query_restored_count "order")"
R_PRODUCTS="$(query_restored_count "product")"
R_FULFIL_REQS="$(query_restored_count "fulfil_request")"
R_FULFIL_STATES="$(query_restored_count "fulfil_order_state")"
R_TEMPLATES="$(query_restored_count "pod_template")"
R_DESIGNS="$(query_restored_count "pod_design")"

echo "INFO  restored counts: orders=$R_ORDERS products=$R_PRODUCTS fulfil_requests=$R_FULFIL_REQS fulfil_states=$R_FULFIL_STATES templates=$R_TEMPLATES designs=$R_DESIGNS"

if [ -n "$MANIFEST_FILE" ] && [ -f "$MANIFEST_FILE" ]; then
  node -e '
    const fs = require("fs");
    const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const tc = m.table_counts || {};
    const actual = {
      order: Number(process.argv[2]),
      product: Number(process.argv[3]),
      fulfil_request: Number(process.argv[4]),
    };
    for (const [tbl, got] of Object.entries(actual)) {
      if (typeof tc[tbl] === "number" && tc[tbl] !== got) {
        console.error(`FAIL  manifest count mismatch for ${tbl}: manifest=${tc[tbl]} restored=${got}`);
        process.exit(1);
      }
    }
    console.log("OK    restored row counts match manifest.json");
  ' "$MANIFEST_FILE" "$R_ORDERS" "$R_PRODUCTS" "$R_FULFIL_REQS"
fi

PAUSE_VAL="$(psql_exec "$RESTORE_DB" -At -c "
  SELECT CASE
    WHEN to_regclass('public.\"fulfil_setting\"') IS NULL THEN 'no_table'
    ELSE COALESCE((SELECT value FROM \"fulfil_setting\" WHERE key = 'submissions_paused' LIMIT 1), 'missing')
  END;
" | tr -d '[:space:]')"
if [ "$PAUSE_VAL" != "paused" ] && [ "$PAUSE_VAL" != "no_table" ]; then
  echo "FAIL  expected fulfil_setting submissions_paused='paused' in '$RESTORE_DB', got '$PAUSE_VAL'" >&2
  exit 1
fi
echo "OK    fulfilment switch verified paused in '$RESTORE_DB' ($PAUSE_VAL)"

restore_archive_to_dest_or_volume() {
  local label="$1"
  local archive="$2"
  local explicit_dest="$3"
  local vol_suffix="$4"

  [ -n "$archive" ] && [ -f "$archive" ] || return 0
  if [ -n "$explicit_dest" ]; then
    mkdir -p "$explicit_dest"
    tar -xzf "$archive" -C "$explicit_dest"
    echo "INFO  extracted $label into $explicit_dest"
    return 0
  fi
  local vol_name="${EFFECTIVE_PROJECT}_${vol_suffix}"
  if [ -n "$EFFECTIVE_PROJECT" ] && docker volume inspect "$vol_name" >/dev/null 2>&1; then
    docker run --rm -i -v "${vol_name}:/dest" alpine:3.21 sh -c 'rm -rf /dest/* /dest/.[!.]* /dest/..?* 2>/dev/null || true; tar -xzf - -C /dest' < "$archive"
    echo "INFO  extracted $label into Docker volume $vol_name"
  fi
}

print_reconciliation_steps() {
  cat <<EOF

================================================================================
POST-RESTORE RECONCILIATION REQUIRED BEFORE UN-PAUSING FULFILMENT (backup: $BACKUP_TIMESTAMP)
================================================================================
Fulfilment submissions have been set to PAUSED in the restored database so
replayed webhooks or restored pending requests cannot create duplicate supplier
orders. Complete EVERY step below before un-pausing:

  1. Verify fulfilment is paused:
     Check Admin -> Fulfilment Settings (submissions_paused = paused).
  2. Reconcile payments made AFTER backup timestamp ($BACKUP_TIMESTAMP):
     Review Stripe and PayPal dashboards for payments captured, refunded, or
     disputed after $BACKUP_TIMESTAMP and reconcile against orders in the store.
  3. Reconcile supplier orders made AFTER backup timestamp ($BACKUP_TIMESTAMP):
     Check each supplier portal (e.g. Merchize) for orders submitted after
     $BACKUP_TIMESTAMP. Mark any already-submitted request in POD Store with
     its supplier reference so it is never transmitted twice.
  4. Rebuild Meilisearch index from the restored database:
     docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.prod \\
       run --rm --no-deps backend-server ./node_modules/.bin/medusa exec ./src/scripts/search-reindex.js
  5. Only after steps 1-4 are confirmed, un-pause fulfilment submissions:
     POST /admin/fulfil/settings/pause with {"paused": false, "reason": "Post-restore reconciliation complete"}
================================================================================
EOF
}

if [ "$SWITCH_LIVE" != "1" ]; then
  if [ -n "$UPLOADS_DEST" ]; then
    restore_archive_to_dest_or_volume "uploads" "$UPLOADS_ARCHIVE" "$UPLOADS_DEST" "uploads_data"
  fi
  if [ -n "$PRIVATE_DEST" ]; then
    restore_archive_to_dest_or_volume "private-data" "$PRIVATE_ARCHIVE" "$PRIVATE_DEST" "private_data"
  fi
  print_reconciliation_steps
  echo "RESTORE: OK db=$RESTORE_DB switched=false (live db '$LIVE_DB' unchanged)"
  exit 0
fi

# --switch: stop backend writers, swap databases atomically keeping old DB as <name>_before_<timestamp>,
# restore file volumes, and restart backend server and worker.
HAS_BACKEND_SERVICES=0
if docker compose "${COMPOSE_ARGS[@]}" config --services 2>/dev/null | grep -Eq '^(backend-server|backend-worker)$'; then
  HAS_BACKEND_SERVICES=1
  echo "INFO  stopping backend-server and backend-worker before database cutover..."
  docker compose "${COMPOSE_ARGS[@]}" stop backend-server backend-worker >/dev/null 2>&1 || true
fi

echo "INFO  terminating active connections to '$LIVE_DB' and '$RESTORE_DB'..."
psql_exec postgres -c "
  SELECT pg_terminate_backend(pid)
  FROM pg_stat_activity
  WHERE datname IN ('$LIVE_DB', '$RESTORE_DB')
    AND pid <> pg_backend_pid();
" >/dev/null

echo "INFO  renaming '$LIVE_DB' -> '$BEFORE_DB' and '$RESTORE_DB' -> '$LIVE_DB'..."
psql_exec postgres \
  -c "ALTER DATABASE \"$LIVE_DB\" RENAME TO \"$BEFORE_DB\";" \
  -c "ALTER DATABASE \"$RESTORE_DB\" RENAME TO \"$LIVE_DB\";" >/dev/null

restore_archive_to_dest_or_volume "uploads" "$UPLOADS_ARCHIVE" "$UPLOADS_DEST" "uploads_data"
restore_archive_to_dest_or_volume "private-data" "$PRIVATE_ARCHIVE" "$PRIVATE_DEST" "private_data"

if [ "$HAS_BACKEND_SERVICES" = "1" ]; then
  echo "INFO  starting backend-server and backend-worker..."
  docker compose "${COMPOSE_ARGS[@]}" up -d --wait backend-server backend-worker
fi

print_reconciliation_steps
echo "RESTORE: OK db=$LIVE_DB switched=true previous_db=$BEFORE_DB"
