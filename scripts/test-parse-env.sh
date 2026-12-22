#!/usr/bin/env bash
# Regression test for Item 5 (F16): strict env file parser (no source, no eval)
# Tests spaces, #, $, =, single/double quotes, no command execution, and real infra/.env.prod.example.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/parse-env.sh
. "$ROOT/scripts/lib/parse-env.sh"

# 1. Verify neither backup.sh nor restore.sh uses `source`, `eval`, or `. "$ENV_FILE"`
for f in "$ROOT/scripts/backup.sh" "$ROOT/scripts/restore.sh"; do
  if grep -v '^[[:space:]]*#' "$f" | grep -nE '(^|[[:space:]])(source|eval)[[:space:]]|^[[:space:]]*\.[[:space:]]+"?\$ENV_FILE'; then
    echo "FAIL  $f still uses source/eval on env file" >&2
    exit 1
  fi
done
echo "OK    backup.sh and restore.sh do not source or eval env files"

# 2. Test tricky values: spaces, #, $, =, quotes, and command substitution literal (never executed)
TMP_ENV="$(mktemp)"
MARKER_FILE="$(mktemp -u)"
trap 'rm -f "$TMP_ENV" "$MARKER_FILE"' EXIT

cat > "$TMP_ENV" <<EOF
# Comment line
STORE_NAME=POD Store
ADMIN_ALLOW_IPS=127.0.0.1 ::1
HASH_VAL=abc#def#ghi
DOLLAR_VAL=price_\$100_\$(touch $MARKER_FILE)
EQUALS_VAL=base64==token=extra
DOUBLE_QUOTED="hello # \$HOME = world"
SINGLE_QUOTED='single # \$USER = value'
EMPTY_VAL=
EOF

load_env_file_strict "$TMP_ENV"

assert_eq() {
  local name="$1" actual="$2" expected="$3"
  if [ "$actual" != "$expected" ]; then
    echo "FAIL  $name: expected [$expected], got [$actual]" >&2
    exit 1
  fi
}

assert_eq "STORE_NAME" "$STORE_NAME" "POD Store"
assert_eq "ADMIN_ALLOW_IPS" "$ADMIN_ALLOW_IPS" "127.0.0.1 ::1"
assert_eq "HASH_VAL" "$HASH_VAL" "abc#def#ghi"
assert_eq "DOLLAR_VAL" "$DOLLAR_VAL" "price_\$100_\$(touch $MARKER_FILE)"
assert_eq "EQUALS_VAL" "$EQUALS_VAL" "base64==token=extra"
assert_eq "DOUBLE_QUOTED" "$DOUBLE_QUOTED" 'hello # $HOME = world'
assert_eq "SINGLE_QUOTED" "$SINGLE_QUOTED" 'single # $USER = value'
assert_eq "EMPTY_VAL" "$EMPTY_VAL" ""

if [ -e "$MARKER_FILE" ]; then
  echo "FAIL  command substitution inside env value was executed!" >&2
  exit 1
fi
echo "OK    strict parser preserved spaces, #, $, =, quotes without shell expansion"

# 3. Parse the REAL infra/.env.prod.example without errors
(
  load_env_file_strict "$ROOT/infra/.env.prod.example"
  [ "$STORE_NAME" = "POD Store" ] || { echo "FAIL  STORE_NAME mismatch on .env.prod.example" >&2; exit 1; }
  [ "$ADMIN_ALLOW_IPS" = "127.0.0.1 ::1" ] || { echo "FAIL  ADMIN_ALLOW_IPS mismatch on .env.prod.example" >&2; exit 1; }
)
echo "OK    strict parser parsed real infra/.env.prod.example cleanly"

# 4. Malformed line must fail loudly
BAD_ENV="$(mktemp)"
echo "not_a_valid_assignment_line" > "$BAD_ENV"
if (load_env_file_strict "$BAD_ENV" >/dev/null 2>&1); then
  rm -f "$BAD_ENV"
  echo "FAIL  malformed env line was accepted" >&2
  exit 1
fi
rm -f "$BAD_ENV"
echo "OK    malformed line rejected"

echo "PARSE_ENV_TEST: PASS"
