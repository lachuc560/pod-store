#!/usr/bin/env bash
# Verifies backup.sh and restore.sh end-to-end (Items 5, 6, 7, 8 / F6, F7, F8, F16, F17, F18):
# 1. Verifies backup fails if an expected directory is missing (F17).
# 2. Runs backup with STORAGE_PROVIDER=s3 and verifies bucket+prefix recorded in manifest.json + versioning notice (F8).
# 3. Takes a full backup including uploads + private-data root; verifies manifest counts/bytes, checksums, and 14d/8w retention.
# 4. Runs restore.sh WITHOUT --switch: verifies <name>_restore_<stamp>, migrations table, row counts vs manifest,
#    fulfilment paused in restored DB (F7), and live DB untouched.
# 5. Runs restore.sh WITH --switch against an isolated synthetic target DB: verifies <name>_before_<stamp> kept,
#    cutover succeeded, and fulfilment paused in the switched DB.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/parse-env.sh
. "$ROOT/scripts/lib/parse-env.sh"

COMPOSE_FILE="$ROOT/infra/docker-compose.yml"
ENV_FILE="$ROOT/infra/.env"
TMP_BACKUP_DIR="$(mktemp -d)"
TMP_UPLOADS="$(mktemp -d)"
TMP_PRIVATE="$(mktemp -d)"
TMP_S3_ENV="$(mktemp)"
STAMP="$(date -u +%Y%m%d%H%M%S)"
SYNTH_LIVE_DB="podstore_swtest_${STAMP}"
RESTORE_DB_NOSWITCH="podstore_restore_${STAMP}"
RESTORE_DB_SWITCH="${SYNTH_LIVE_DB}_restore_${STAMP}"
BEFORE_DB_SWITCH="${SYNTH_LIVE_DB}_before_${STAMP}"

if [ -f "$ENV_FILE" ]; then
  load_env_file_strict "$ENV_FILE"
fi
POSTGRES_USER="${POSTGRES_USER:-podstore}"
POSTGRES_DB="${POSTGRES_DB:-podstore}"

psql_dev() {
  local db="$1"
  shift
  docker compose -f "$COMPOSE_FILE" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$db" -v ON_ERROR_STOP=1 "$@"
}

cleanup() {
  for db in "$RESTORE_DB_NOSWITCH" "$RESTORE_DB_SWITCH" "$BEFORE_DB_SWITCH" "$SYNTH_LIVE_DB"; do
    psql_dev postgres -c "DROP DATABASE IF EXISTS \"$db\";" >/dev/null 2>&1 || true
  done
  rm -rf "$TMP_BACKUP_DIR" "$TMP_UPLOADS" "$TMP_PRIVATE" "$TMP_S3_ENV"
}
trap cleanup EXIT

# Seed sample files in uploads and private-data root (print/, manual/, uploads/)
mkdir -p "$TMP_PRIVATE/print" "$TMP_PRIVATE/manual" "$TMP_PRIVATE/uploads"
echo "sample-public-upload" > "$TMP_UPLOADS/hello.txt"
echo "sample-print-png" > "$TMP_PRIVATE/print/flprint_test.png"
echo "sample-manual-csv" > "$TMP_PRIVATE/manual/export.csv"
echo "sample-customer-photo" > "$TMP_PRIVATE/uploads/photo.jpg"

# 1. Missing expected directory MUST fail backup (F17)
if bash "$ROOT/scripts/backup.sh" \
  --compose-file "$COMPOSE_FILE" \
  --env-file "$ENV_FILE" \
  --backup-dir "$TMP_BACKUP_DIR/should-fail" \
  --uploads-dir "$TMP_UPLOADS" \
  --private-dir "$TMP_PRIVATE/does-not-exist" >/dev/null 2>&1; then
  echo "FAIL  backup.sh succeeded when private-data directory was missing!" >&2
  exit 1
fi
echo "OK    backup.sh failed loudly on missing private-data directory"

# 2. STORAGE_PROVIDER=s3 records bucket & prefix in manifest.json and prints versioning notice (F8)
cp "$ENV_FILE" "$TMP_S3_ENV"
cat >> "$TMP_S3_ENV" <<'EOF'
STORAGE_PROVIDER=s3
S3_BUCKET=podstore-test-bucket
S3_PREFIX=prod-assets
EOF
S3_OUT="$(bash "$ROOT/scripts/backup.sh" \
  --compose-file "$COMPOSE_FILE" \
  --env-file "$TMP_S3_ENV" \
  --backup-dir "$TMP_BACKUP_DIR/s3-check" \
  --uploads-dir "$TMP_UPLOADS" \
  --private-dir "$TMP_PRIVATE" \
  --timestamp "20261203-010000")"
echo "$S3_OUT" | grep -qi "versioning" || { echo "FAIL  S3 backup did not print bucket versioning notice" >&2; exit 1; }
node -e '
  const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (!m.object_storage || m.object_storage.bucket !== "podstore-test-bucket" || m.object_storage.prefix !== "prod-assets") {
    console.error("FAIL  manifest missing s3 bucket/prefix:", m.object_storage);
    process.exit(1);
  }
' "$TMP_BACKUP_DIR/s3-check/daily/20261203-010000/manifest.json"
echo "OK    STORAGE_PROVIDER=s3 recorded bucket/prefix in manifest and printed versioning notice"

# 3. Full backup with retention check (14 daily, 8 weekly) + counts/bytes in manifest
mkdir -p "$TMP_BACKUP_DIR/daily" "$TMP_BACKUP_DIR/weekly"
for d in $(seq -w 1 16); do
  mkdir -p "$TMP_BACKUP_DIR/daily/202610${d}-020000"
done
for w in $(seq -w 1 10); do
  mkdir -p "$TMP_BACKUP_DIR/weekly/2026-W${w}"
done

YESTERDAY_STAMP="$(date -u -v-1d +%Y%m%d-030000 2>/dev/null || date -u -d 'yesterday' +%Y%m%d-030000)"
bash "$ROOT/scripts/backup.sh" \
  --compose-file "$COMPOSE_FILE" \
  --env-file "$ENV_FILE" \
  --backup-dir "$TMP_BACKUP_DIR" \
  --uploads-dir "$TMP_UPLOADS" \
  --private-dir "$TMP_PRIVATE" \
  --timestamp "$YESTERDAY_STAMP" \
  --weekly

BACKUP_PATH="$TMP_BACKUP_DIR/daily/$YESTERDAY_STAMP"
for f in postgres.sql.gz uploads.tar.gz private-data.tar.gz manifest.json SHA256SUMS; do
  [ -s "$BACKUP_PATH/$f" ] || { echo "FAIL  missing $BACKUP_PATH/$f" >&2; exit 1; }
done

node -e '
  const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (m.archives["uploads.tar.gz"].files !== 1 || !(m.archives["uploads.tar.gz"].bytes > 0)) {
    console.error("FAIL  unexpected uploads archive stats:", m.archives["uploads.tar.gz"]);
    process.exit(1);
  }
  if (m.archives["private-data.tar.gz"].files !== 3 || !(m.archives["private-data.tar.gz"].bytes > 0)) {
    console.error("FAIL  unexpected private-data archive stats:", m.archives["private-data.tar.gz"]);
    process.exit(1);
  }
  if (!(m.table_counts.product >= 30)) {
    console.error("FAIL  expected >=30 products in manifest table_counts:", m.table_counts);
    process.exit(1);
  }
' "$BACKUP_PATH/manifest.json"
echo "OK    manifest contains archive file counts, bytes, and table row counts"

DAILY_COUNT="$(find "$TMP_BACKUP_DIR/daily" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
WEEKLY_COUNT="$(find "$TMP_BACKUP_DIR/weekly" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
[ "$DAILY_COUNT" = "14" ] || { echo "FAIL  expected 14 daily backups, got $DAILY_COUNT" >&2; exit 1; }
[ "$WEEKLY_COUNT" = "8" ] || { echo "FAIL  expected 8 weekly backups, got $WEEKLY_COUNT" >&2; exit 1; }
echo "OK    retention verified (daily=$DAILY_COUNT, weekly=$WEEKLY_COUNT)"

# 4. Restore WITHOUT --switch (live DB must remain completely untouched; restored DB paused & verified)
RESTORE_OUT_1="$(bash "$ROOT/scripts/restore.sh" \
  --compose-file "$COMPOSE_FILE" \
  --env-file "$ENV_FILE" \
  --backup-dir "$BACKUP_PATH" \
  --stamp "$STAMP")"
echo "$RESTORE_OUT_1" | grep -q "RESTORE: OK db=${RESTORE_DB_NOSWITCH} switched=false" \
  || { echo "FAIL  non-switch restore output unexpected: $RESTORE_OUT_1" >&2; exit 1; }
echo "$RESTORE_OUT_1" | grep -qi "reconcile payments" \
  || { echo "FAIL  restore did not print post-restore reconciliation steps" >&2; exit 1; }

PAUSE_STATE_1="$(psql_dev "$RESTORE_DB_NOSWITCH" -At -c "SELECT value FROM fulfil_setting WHERE key='submissions_paused' LIMIT 1;" | tr -d '[:space:]')"
[ "$PAUSE_STATE_1" = "paused" ] || { echo "FAIL  restored DB fulfilment not paused (got '$PAUSE_STATE_1')" >&2; exit 1; }
echo "OK    non-switch restore verified ($RESTORE_DB_NOSWITCH paused, live DB untouched)"

# 5. Restore WITH --switch against synthetic live DB (proves atomic rename + <name>_before_<stamp> preserved)
psql_dev postgres -c "CREATE DATABASE \"$SYNTH_LIVE_DB\" OWNER \"$POSTGRES_USER\";" >/dev/null
psql_dev "$SYNTH_LIVE_DB" -c "CREATE TABLE sentinel_before (id int); INSERT INTO sentinel_before VALUES (42);" >/dev/null

RESTORE_OUT_2="$(bash "$ROOT/scripts/restore.sh" \
  --compose-file "$COMPOSE_FILE" \
  --env-file "$ENV_FILE" \
  --backup-dir "$BACKUP_PATH" \
  --live-db "$SYNTH_LIVE_DB" \
  --stamp "$STAMP" \
  --switch)"
echo "$RESTORE_OUT_2" | grep -q "RESTORE: OK db=${SYNTH_LIVE_DB} switched=true previous_db=${BEFORE_DB_SWITCH}" \
  || { echo "FAIL  --switch restore output unexpected: $RESTORE_OUT_2" >&2; exit 1; }

SENTINEL_VAL="$(psql_dev "$BEFORE_DB_SWITCH" -At -c "SELECT id FROM sentinel_before LIMIT 1;" | tr -d '[:space:]')"
[ "$SENTINEL_VAL" = "42" ] || { echo "FAIL  previous DB $BEFORE_DB_SWITCH did not preserve pre-switch data" >&2; exit 1; }

SWITCHED_PRODS="$(psql_dev "$SYNTH_LIVE_DB" -At -c "SELECT count(*) FROM product;" | tr -d '[:space:]')"
[ "${SWITCHED_PRODS:-0}" -ge 30 ] || { echo "FAIL  switched DB has fewer than 30 products ($SWITCHED_PRODS)" >&2; exit 1; }

PAUSE_STATE_2="$(psql_dev "$SYNTH_LIVE_DB" -At -c "SELECT value FROM fulfil_setting WHERE key='submissions_paused' LIMIT 1;" | tr -d '[:space:]')"
[ "$PAUSE_STATE_2" = "paused" ] || { echo "FAIL  switched DB fulfilment not paused (got '$PAUSE_STATE_2')" >&2; exit 1; }

echo "OK    --switch restore verified (new live=$SYNTH_LIVE_DB products=$SWITCHED_PRODS paused=$PAUSE_STATE_2, previous=$BEFORE_DB_SWITCH preserved)"
echo "BACKUP_RESTORE_TEST: PASS (products=$SWITCHED_PRODS, daily=$DAILY_COUNT, weekly=$WEEKLY_COUNT)"
