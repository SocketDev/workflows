#!/usr/bin/env bash
set -euo pipefail
pin=.config/runtimes.json
version=$(jq -er '.python.version' "$pin")
build=$(jq -er '.python.build' "$pin")
sha=$(jq -er '.python["linux-x64"].sha256' "$pin")
[[ "$version" =~ ^3\.12\.[0-9]+$ ]] || exit 1
[[ "$build" =~ ^[0-9]{8}$ ]] || exit 1
[[ "$sha" =~ ^[a-f0-9]{64}$ ]] || exit 1

cd "$RUNNER_TEMP"
asset="cpython-${version}+${build}-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz"
releases=https://github.com/astral-sh/python-build-standalone/releases
curl -fsSL --retry 3 "$releases/download/$build/$asset" -o "$asset"
printf '%s  %s\n' "$sha" "$asset" | sha256sum -c -
tar -xzf "$asset"
bin="$RUNNER_TEMP/python/bin"
"$bin/python3.12" -I -c 'import sys; sys.exit(sys.version.split()[0] != sys.argv[1])' "$version"
"$bin/python3.12" -I -m pip --version
echo "$bin" >> "$GITHUB_PATH"
echo "AUDIT_PYTHON=$bin/python3.12" >> "$GITHUB_ENV"
