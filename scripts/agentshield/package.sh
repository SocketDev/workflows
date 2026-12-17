#!/usr/bin/env bash
set -euo pipefail

node scripts/check-npm-lock.mts security-tools/agentshield
npm ci --prefix security-tools/agentshield --ignore-scripts --no-audit --no-fund
test -x security-tools/agentshield/node_modules/.bin/agentshield
# Normalize owners and permissions across developer machines and hosted runners.
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX,go-w' -C security-tools/agentshield -cf - node_modules |
  gzip -n > "$RUNNER_TEMP/agentshield.tar.gz"
sha256sum security-tools/agentshield/package-lock.json "$RUNNER_TEMP/agentshield.tar.gz"
