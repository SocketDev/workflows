#!/usr/bin/env bash
set -euo pipefail

pin=security-tools/skillspector-archive.json
package=$(jq -er .package "$pin")
sha=$(jq -er .archiveSha256 "$pin")
lock=$(jq -er .lockSha256 "$pin")
[[ "$sha" =~ ^[a-f0-9]{64}$ && "$lock" =~ ^[a-f0-9]{64}$ ]]
printf '%s  security-tools/skillspector.txt\n' "$lock" | sha256sum -c -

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
      echo "GHCR unavailable ($status). Using locked SkillSpector wheels."
      exit 0 ;;
    *) echo "Unexpected registry response: HTTP $status" >&2; exit 1 ;;
  esac
}

auth=$(mktemp)
trap 'rm -f "$auth"' EXIT
fetch -o "$auth" -u "$GITHUB_ACTOR:$GH_TOKEN" --get https://ghcr.io/token \
  --data-urlencode service=ghcr.io --data-urlencode "scope=repository:$package:pull"
bearer=$(jq -er '.token | strings | select(length > 0)' "$auth")
echo "::add-mask::$bearer"
fetch -o skillspector.tar.zst -H "Authorization: Bearer $bearer" \
  "https://ghcr.io/v2/$package/blobs/sha256:$sha"

printf '%s  skillspector.tar.zst\n' "$sha" | sha256sum -c -
python3.12 -I -m venv --without-pip security-tools
tar --zstd -xf skillspector.tar.zst -C security-tools/lib/python3.12/site-packages
echo 'ready=true' >> "$GITHUB_OUTPUT"
