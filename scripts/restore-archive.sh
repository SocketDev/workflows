#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/archive-pin.sh"
temp=$RUNNER_TEMP
work=$(mktemp -d)
# A later invalid pin can end the loop while earlier downloads are in flight.
trap 'wait; rm -rf "$work"' EXIT

# An unavailable package selects the locked upstream install for that tool.
# A failed checksum always stops the audit.
fetch() {
  local status
  status=$(curl --silent --show-error --location --proto '=https' \
    --proto-redir '=https' --connect-timeout 5 --max-time 30 \
    --write-out '%{http_code}' "$@") || status=000
  case "$status" in
    200) ;;
    000|401|403|404|429|5??)
      echo "GHCR unavailable ($status). Using locked upstream downloads for $tool."
      return 1 ;;
    *) echo "Unexpected registry response: HTTP $status" >&2; return 2 ;;
  esac
}

restore() {
  if [[ ! -f "$file" ]]; then
    fetch -o "$work/$archive" -H "Authorization: Bearer $bearer" \
      "https://ghcr.io/v2/$package/blobs/sha256:$sha" || {
      [[ $? == 1 ]] && return 0
      return 1
    }
    verify_archive "$work/$archive"
    mv "$work/$archive" "$file"
  else
    verify_archive "$file"
  fi
  case "$archive" in
    zizmor.tar.gz)
      mkdir "$temp/bulk"
      tar -xzf "$file" -C "$temp/bulk" zizmor
      test -x "$temp/bulk/zizmor"
      echo "$temp/bulk" >> "$GITHUB_PATH"
      echo 'zizmor=true' >> "$GITHUB_OUTPUT" ;;
    agentshield.tar.gz)
      tar -xzf "$file" -C .config/security-tools/agentshield
      test -x .config/security-tools/agentshield/node_modules/.bin/agentshield
      echo 'agentshield=true' >> "$GITHUB_OUTPUT" ;;
  esac
}

# GHCR issues one anonymous pull token for all missing files.
request_pull_token() {
  if fetch -o "$work/auth" --get https://ghcr.io/token \
      --data-urlencode service=ghcr.io --data-urlencode "scope=repository:$package:pull"; then
    bearer=$(jq -er '.token | strings | select(length > 0)' "$work/auth")
    echo "::add-mask::$bearer"
  else
    [[ $? == 1 ]] || status=1
    bearer=''
  fi
}

unset bearer
pids=()
status=0
for tool in "$@"; do
  archive_pin "$tool"
  file="$temp/$archive"
  if [[ -n "$url" ]]; then
    mkdir -p "$temp/linter-wheels"
    file="$temp/linter-wheels/$archive"
  fi
  if [[ ! -f "$file" ]]; then
    if [[ -z "${bearer+x}" ]]; then request_pull_token; fi
    [[ -n "$bearer" ]] || continue
  fi
  restore &
  pids+=("$!")
done
if (( ${#pids[@]} )); then
  for pid in "${pids[@]}"; do wait "$pid" || status=1; done
fi
exit "$status"
