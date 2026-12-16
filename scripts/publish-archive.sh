#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/archive-pin.sh" "$1"
cd "$RUNNER_TEMP"
verify_archive

media=application/zstd
if [[ "$tool" == zizmor ]]; then media=application/gzip; fi
asset=oras_1.4.0_linux_amd64.tar.gz
url=https://github.com/oras-project/oras/releases/download/v1.4.0
curl -fsSL --retry 3 "$url/$asset" -o "$asset"
oras_sha=d8e1dce2fd8ce996f1d901845b688eb0cf505a6082897606f053825bb47935d1
printf '%s  %s\n' "$oras_sha" "$asset" | sha256sum -c -
tar -xzf "$asset" oras
printf '%s' "$GH_TOKEN" | ./oras login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
./oras push --annotation "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
  "ghcr.io/$package:$GITHUB_SHA" "$archive:$media"
