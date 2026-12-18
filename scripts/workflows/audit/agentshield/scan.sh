#!/usr/bin/env bash
set -eo pipefail

report=''
phase='Tool setup'
finish() {
  local status=$?
  if [[ -n "$report" ]]; then
    unlink "$report" || :
  fi
  if [[ "$status" != 0 ]]; then
    printf 'AgentShield phase: %s (exit %s)\n' "$phase" "$status" >&2
    source "$WORKFLOW_TOOLS/scripts/workflows/audit/failure-context.sh"
    print_audit_failure_context ecc-agentshield 'projected Claude inputs' \
      '.claude/skills/reviewing-audits/references/config.md' >&2
  fi
}
trap finish EXIT

if [[ "$GITHUB_REPOSITORY" != SocketDev/workflows ]]; then
  node scripts/check-npm-lock.mts .config/security-tools/agentshield
  if [[ "$AGENTSHIELD_READY" != true ]]; then
    npm ci --prefix .config/security-tools/agentshield --ignore-scripts --no-audit --no-fund
  fi
fi
# Isolate Claude inputs from unrelated package locks.
phase='Collect Claude files'
config="$RUNNER_TEMP/claude-config"
node scripts/project-claude-files.mts "$GITHUB_WORKSPACE/target" \
  "$RUNNER_TEMP/claude-files" "$config" >/dev/null 2>&1 || {
    status=$?
    echo 'AgentShield could not collect the Claude files. Check the settings JSON, hook paths, and links in the scanned commit.' >&2
    exit "$status"
  }
# Evidence can include literal credentials. Emit only safe diagnostics.
# The pinned CLI may exit before a large pipe finishes flushing.
phase='Create a private scan report'
report=$(mktemp)
phase='Scan Claude files and check saved reviews'
scan() {
  local status=0
  .config/security-tools/agentshield/node_modules/.bin/agentshield scan --path "$1" --format json >"$report" 2>/dev/null || status=$?
  jq -ce '.summary | {filesScanned, totalFindings, critical, high, medium, low, info}
      | select(all(.[]; type == "number"))' "$report" 2>/dev/null || {
    local summary_status=$?
    echo "AgentShield did not produce a valid report (scanner exit $status). Check the pinned install and retry the same commit." >&2
    return "$summary_status"
  }
  if [[ "$status" == 2 ]]; then
    python3.12 -I scripts/audit-baseline.py "$1" "$report" "$status"
    return $?
  fi
  if [[ "$status" != 0 ]]; then
    echo "AgentShield could not finish (exit $status). The scan did not establish whether this commit is safe. Check the pinned install and retry." >&2
  fi
  return "$status"
}
outcome=0
scan "$config" || outcome=$?
# Keep guide baselines separate from findings in the imported rules.
if [[ -d "${config}-imports" ]]; then
  echo 'Scanning imported AGENTS.md'
  scan "${config}-imports" || outcome=$?
fi
exit "$outcome"
