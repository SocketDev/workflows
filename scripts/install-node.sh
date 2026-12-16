#!/usr/bin/env bash
set -euo pipefail
version=$(jq -er '.node.version' .config/runtimes.json)
digest=$(jq -er '.node["linux-x64"].sha256' .config/runtimes.json)
[[ "$version" =~ ^26\.[0-9]+\.[0-9]+$ && "$digest" =~ ^[a-f0-9]{64}$ ]]
archive="node-v$version-linux-x64.tar.xz"
curl -fsSL --retry 3 "https://nodejs.org/dist/v$version/$archive" -o "$RUNNER_TEMP/$archive"
printf '%s  %s\n' "$digest" "$RUNNER_TEMP/$archive" | sha256sum -c -
tar -xJf "$RUNNER_TEMP/$archive" -C "$RUNNER_TEMP"
echo "$RUNNER_TEMP/${archive%.tar.xz}/bin" >> "$GITHUB_PATH"
