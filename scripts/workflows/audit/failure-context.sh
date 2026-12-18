print_audit_failure_context() {
  local tool=$1 mode=$2 guide=$3 version target_sha=${GITHUB_SHA:-} workflow_sha ref=master
  version=$(jq -r --arg tool "$tool" '.[$tool].version // empty' \
    "$WORKFLOW_TOOLS/.config/security-tools/manifest.json" 2>/dev/null) || version=''
  if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    version='version unavailable'
  fi
  printf 'Scanner: %s (%s, %s)\n' "$tool" "$version" "$mode"

  if [[ "$target_sha" =~ ^[0-9a-f]{40}$ ]]; then
    printf 'Scanned commit: %s\n' "$target_sha"
  fi
  workflow_sha=$(git -C "$WORKFLOW_TOOLS" rev-parse --verify HEAD 2>/dev/null) || workflow_sha=''
  if [[ "$workflow_sha" =~ ^[0-9a-f]{40}$ ]]; then
    ref=$workflow_sha
    printf 'Workflow commit: %s\n' "$workflow_sha"
  fi
  if [[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]; then
    printf 'GitHub run: %s, attempt %s\n' "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT"
  fi
  printf 'Failure time (UTC): %s\n' "$(date -u '+%Y-%m-%d %H:%M:%S')"
  if [[ -n "$guide" ]]; then
    printf 'Reproduce privately: https://github.com/SocketDev/workflows/blob/%s/%s\n' "$ref" "$guide"
  fi
}
