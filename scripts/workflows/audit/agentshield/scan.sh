#!/usr/bin/env bash
set -eo pipefail

if [[ "$GITHUB_REPOSITORY" != SocketDev/workflows ]]; then
  node scripts/check-npm-lock.mts .config/security-tools/agentshield
  if [[ "$AGENTSHIELD_READY" != true ]]; then
    npm ci --prefix .config/security-tools/agentshield --ignore-scripts --no-audit --no-fund
  fi
fi
# Isolate Claude inputs from unrelated package locks.
config="$RUNNER_TEMP/claude-config"
node scripts/project-claude-files.mts "$GITHUB_WORKSPACE/target" \
  "$RUNNER_TEMP/claude-files" "$config"
# Evidence can include literal credentials. Only emit numeric counts.
# The pinned CLI may exit before a large pipe finishes flushing.
report=$(mktemp)
trap 'unlink "$report"' EXIT
scan() {
  local status=0
  .config/security-tools/agentshield/node_modules/.bin/agentshield scan --path "$1" --format json >"$report" 2>/dev/null || status=$?
  jq -ce '.summary | {filesScanned, totalFindings, critical, high, medium, low, info}
      | select(all(.[]; type == "number"))' "$report" 2>/dev/null || return $?
  if [[ "$status" != 2 ]]; then return "$status"; fi
  python3.12 -I scripts/audit-baseline.py "$1" "$report" "$status"
}
outcome=0
scan "$config" || outcome=$?
# Keep guide baselines separate from findings in the imported rules.
if [[ -d "${config}-imports" ]]; then
  echo 'Scanning imported AGENTS.md'
  scan "${config}-imports" || outcome=$?
fi
exit "$outcome"
