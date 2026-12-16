#!/usr/bin/env bash
set -euo pipefail

node scripts/check-npm-lock.mts security-tools
npm ci --prefix security-tools --ignore-scripts --no-audit --no-fund
test -x security-tools/node_modules/.bin/agentshield
# Normalize owners and permissions across developer machines and hosted runners.
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX,go-w' -C security-tools -cf - node_modules |
  gzip -n > "$RUNNER_TEMP/agentshield.tar.gz"
sha256sum security-tools/package-lock.json "$RUNNER_TEMP/agentshield.tar.gz"
