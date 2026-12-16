#!/usr/bin/env bash
set -euo pipefail

# shellcheck source=archive-pin.sh
source "$(dirname "$0")/../archive-pin.sh"
archive_pin zizmor
if [[ -z "$url" ]]; then
  echo "sha=$sha" >> "$GITHUB_OUTPUT"
fi
