#!/usr/bin/env bash
set -euo pipefail

tool=$1
case "$tool" in
  skillspector) archive=skillspector.tar.zst ;;
  zizmor) archive=zizmor.tar.gz ;;
  *) exit 1 ;;
esac
pin="$PWD/security-tools/$tool-archive.json"
package=$(jq -er .package "$pin")
[[ "$package" == "socketdev/workflows/$tool" ]]
sha=$(jq -er .archiveSha256 "$pin")
lock=$(jq -er .lockSha256 "$pin")
[[ "$sha" =~ ^[a-f0-9]{64}$ && "$lock" =~ ^[a-f0-9]{64}$ ]]
printf '%s  security-tools/%s.txt\n' "$lock" "$tool" | sha256sum -c -

verify_archive() {
  printf '%s  %s\n' "$sha" "$archive" | sha256sum -c -
}
