#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/archive-pin.sh" "$1"
cd "$RUNNER_TEMP"

# A repo may lack package access, or the first publish may still be running.
# Only an unavailable download selects wheels. Bad bytes always fail the job.
fetch() {
  local status
  status=$(curl --silent --show-error --location --proto '=https' \
    --proto-redir '=https' --connect-timeout 5 --max-time 30 \
    --write-out '%{http_code}' "$@") || status=000
  case "$status" in
    200) ;;
    000|401|403|404|429|5??)
      echo "GHCR unavailable ($status). Using locked $tool wheels."
      exit 0 ;;
    *) echo "Unexpected registry response: HTTP $status" >&2; exit 1 ;;
  esac
}

if [[ ! -f "$archive" ]]; then
  auth=$(mktemp)
  trap 'rm -f "$auth"' EXIT
  fetch -o "$auth" -u "$GITHUB_ACTOR:$GH_TOKEN" --get https://ghcr.io/token \
    --data-urlencode service=ghcr.io --data-urlencode "scope=repository:$package:pull"
  bearer=$(jq -er '.token | strings | select(length > 0)' "$auth")
  echo "::add-mask::$bearer"
  fetch -o "$archive" -H "Authorization: Bearer $bearer" \
    "https://ghcr.io/v2/$package/blobs/sha256:$sha"
fi
verify_archive
if [[ "$tool" == zizmor ]]; then
  mkdir bulk
  tar -xzf "$archive" -C bulk zizmor
  test -x bulk/zizmor
  echo "$RUNNER_TEMP/bulk" >> "$GITHUB_PATH"
  echo "Using zizmor from $(jq -er .commit "$pin")"
else
  python3.12 -I -m venv --without-pip security-tools
  tar --zstd -xf "$archive" -C security-tools/lib/python3.12/site-packages
fi
echo 'ready=true' >> "$GITHUB_OUTPUT"
