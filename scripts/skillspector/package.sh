#!/usr/bin/env bash
set -euo pipefail

bash scripts/install-scanners.sh skillspector
bash scripts/skillspector/apply-backport.sh
# Archive the import tree only. Each runner creates its own venv and scripts.
site="$RUNNER_TEMP/security-tools/lib/python3.12/site-packages"
test -x "$RUNNER_TEMP/security-tools/bin/skillspector"
# pip hashes the install path in launcher scripts outside this archive.
sed -i '\|^\.\./\.\./\.\./bin/|d' "$site"/*.dist-info/RECORD
# Use pinned Node.js so packing never runs code from the new wheels.
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX,go-w' -C "$site" -cf - . |
  node scripts/skillspector/compress.mts > "$RUNNER_TEMP/skillspector.tar.zst"
sha256sum .config/security-tools/skillspector.txt scripts/skillspector/reuse-text-views.patch "$RUNNER_TEMP/skillspector.tar.zst"
