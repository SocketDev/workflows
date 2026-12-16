#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
site="$RUNNER_TEMP/security-tools/lib/python3.12/site-packages"
git -C "$site" apply -p2 "$@" "$here/reuse-text-views.patch"
