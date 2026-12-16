#!/usr/bin/env bash
set -euo pipefail

bash scripts/install-scanners.sh skillspector
# Keep the archive stock so cached archives and locked wheels share one patch path.
bash scripts/skillspector/apply-backport.sh --check
# Archive the import tree only. Each runner creates its own venv and scripts.
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  -C "$RUNNER_TEMP/security-tools/lib/python3.12/site-packages" -cf - . \
  | zstd -q -T0 -9 -o "$RUNNER_TEMP/skillspector.tar.zst"
sha256sum security-tools/skillspector.txt "$RUNNER_TEMP/skillspector.tar.zst"
