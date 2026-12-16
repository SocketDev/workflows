#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
site="$RUNNER_TEMP/security-tools/lib/python3.12/site-packages"
patch="$here/reuse-text-views.patch"
if git -C "$site" apply --reverse --check -p2 "$patch" 2>/dev/null; then
  exit 0
fi
git -C "$site" apply -p2 "$@" "$patch"
