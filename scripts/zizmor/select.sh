#!/usr/bin/env bash
set -euo pipefail

# The next zizmor wheel update retires the temporary build.
pin=security-tools/zizmor-archive.json
lock=$(sha256sum security-tools/zizmor.txt)
expected=$(jq -er .lockSha256 "$pin")
[[ "$expected" =~ ^[a-f0-9]{64}$ ]]
if [[ "${lock%% *}" == "$expected" ]]; then
  sha=$(jq -er .archiveSha256 "$pin")
  [[ "$sha" =~ ^[a-f0-9]{64}$ ]]
  echo "sha=$sha" >> "$GITHUB_OUTPUT"
fi
