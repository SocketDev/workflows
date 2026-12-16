#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/archive-pin.sh"
registry="ghcr.io/$package"
oras="$RUNNER_TEMP/oras"
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d)
trap 'rm -rf "$DOCKER_CONFIG"' EXIT

# Visibility applies to the whole package. Probe one tag with an empty config.
if [[ "$1" == check ]]; then
  archive_pin jactionlint
  if ! "$oras" manifest fetch --descriptor "$registry:jactionlint-$sha" >/dev/null; then
    echo "::error::Anonymous download failed. Check GHCR. On first publish, open $package → Package settings → Change visibility → Public, then rerun this job."
    exit 1
  fi
  exit 0
fi

[[ "$1" == plan || "$1" == publish ]]
printf '%s' "$GH_TOKEN" | "$oras" login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
for tool in skillspector agentshield jactionlint zizmor; do
  archive_pin "$tool"
  tag="$registry:$tool-$sha"
  if [[ "$1" == plan ]]; then
    # ORAS 1.4 exits 1 for both a missing tag and a failed lookup.
    if manifest=$("$oras" manifest fetch "$tag" 2>"$DOCKER_CONFIG/error"); then
      jq -e --arg digest "sha256:$sha" \
        '.layers | length == 1 and .[0].digest == $digest' <<< "$manifest" >/dev/null || {
        echo "::error::Unexpected manifest for $tag. Check the published digest."
        exit 1
      }
      continue
    fi
    if [[ $(<"$DOCKER_CONFIG/error") != *": $tag: not found" ]]; then
      echo "::error::Could not check $tag. Check GHCR access and retry before rebuilding."
      exit 1
    fi
    touch "$RUNNER_TEMP/publish-$tool"
    echo "changed=true" >> "$GITHUB_OUTPUT"
    if [[ -n "$url" ]]; then
      curl -fsSL --retry 3 --proto '=https' "$url" -o "$RUNNER_TEMP/$archive"
      verify_archive "$RUNNER_TEMP/$archive"
    else
      echo "$tool=true" >> "$GITHUB_OUTPUT"
    fi
    continue
  fi

  [[ -f "$RUNNER_TEMP/publish-$tool" ]] || continue
  verify_archive "$RUNNER_TEMP/$archive"
  case "$archive" in
    *.zst) media=application/zstd ;;
    *.gz) media=application/gzip ;;
    *.whl) media=application/zip ;;
  esac
  (cd "$RUNNER_TEMP" && "$oras" push --annotation \
    "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
    "$tag" "$archive:$media")
done
