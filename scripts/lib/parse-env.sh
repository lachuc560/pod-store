#!/usr/bin/env bash
# Strict Compose-style env file parser (F16):
# - Never uses `source`, `.`, or `eval`.
# - Accepts only blank lines, `#` comments, and `KEY=value` lines.
# - Strips matching outer single or double quotes.
# - Preserves spaces, `#`, `$`, and `=` inside values verbatim (no shell expansion).
# - Rejects malformed non-comment lines.

load_env_file_strict() {
  local env_file="$1"
  if [ ! -f "$env_file" ]; then
    echo "FAIL  env file not found: $env_file" >&2
    return 1
  fi

  local line_no=0
  local raw_line line key val first_char last_char
  while IFS= read -r raw_line || [ -n "$raw_line" ]; do
    line_no=$((line_no + 1))
    # Strip trailing CR for CRLF compatibility
    line="${raw_line%$'\r'}"

    # Skip empty / whitespace-only lines and comment lines
    if [[ "$line" =~ ^[[:space:]]*$ ]] || [[ "$line" =~ ^[[:space:]]*# ]]; then
      continue
    fi

    # Require strict KEY=value format
    if [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"

      # Strip matching outer single or double quotes only (no escape/variable expansion)
      if [ "${#val}" -ge 2 ]; then
        first_char="${val:0:1}"
        last_char="${val: -1}"
        if { [ "$first_char" = '"' ] && [ "$last_char" = '"' ]; } || \
           { [ "$first_char" = "'" ] && [ "$last_char" = "'" ]; }; then
          val="${val:1:${#val}-2}"
        fi
      fi

      printf -v "$key" '%s' "$val"
      export "$key"
    else
      echo "FAIL  malformed line $line_no in env file $env_file (expected KEY=value)" >&2
      return 1
    fi
  done < "$env_file"
}
