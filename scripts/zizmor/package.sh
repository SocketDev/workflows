#!/usr/bin/env bash
set -euo pipefail

commit=$(jq -er .zizmor.archive.commit .config/security-tools/manifest.json)
[[ "$commit" =~ ^[a-f0-9]{40}$ ]]
src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT
git init -q "$src"
git -C "$src" fetch --no-tags --depth=1 https://github.com/zizmorcore/zizmor.git "$commit"
git -C "$src" checkout -q --detach "$commit"

# Keep the compiler, build paths and archive metadata fixed across runners.
docker run --rm --platform linux/amd64 -v "$src:/src:ro" -w /src \
  -e CARGO_HOME=/build/cargo -e CARGO_TARGET_DIR=/build/target \
  -e CARGO_PROFILE_RELEASE_LTO=false -e CARGO_PROFILE_RELEASE_STRIP=symbols \
  rust@sha256:9146b0f62e1939989aa96fc8d89699a43c5635bf212819235a773e1a9e71a98f \
  bash -euo pipefail -c '
    cargo build -j 6 --locked --release --bin zizmor >&2
    tar --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=755 \
      -cf - LICENSE -C /build/target/release zizmor | gzip -n
  ' > "$RUNNER_TEMP/zizmor.tar.gz"
sha256sum "$RUNNER_TEMP/zizmor.tar.gz"
