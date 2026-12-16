#!/usr/bin/env bash
set -eo pipefail

export PATH="$RUNNER_TEMP/linters/bin:$PATH"
files="$RUNNER_TEMP/audit-files"
node "$WORKFLOW_TOOLS/scripts/reviewed-triggers.mts" "$files"
trap 'rm -f "$RUNNER_TEMP/zizmor.json"' EXIT
scan() {
  local phase=$1
  shift
  # Exit 255 stops xargs at the first bad batch. Its 124 is not a timeout.
  # shellcheck disable=SC2016
  xargs -0 -r sh -c '
    echo "Running the $0 zizmor scan."
    report="$RUNNER_TEMP/zizmor.json"
    zizmor "$@" > "$report" && exit 0
    code=$?
    node "$WORKFLOW_TOOLS/scripts/workflows/audit/zizmor/report.mts" "$0" "$code" < "$report"
    exit 255
  ' "$phase" "$@" --no-ignores --min-severity medium --format json-v1 -- || return 1
}
if [[ ! -s "$files.reviewed" ]]; then
  scan online --gh-token "$GH_TOKEN" --no-config < "$files"
  exit 0
fi

# Check triggers on unreviewed files. Offline, zizmor can't tell which
# checkout version a SHA pins, so leave credential checks to the online pass.
status=0
printf 'rules:\n  artipacked:\n    disable: true\n' > "$RUNNER_TEMP/offline.yml"
scan offline --offline --config "$RUNNER_TEMP/offline.yml" < "$files" || status=$?

# Check every file online, even if the trigger check failed.
printf 'rules:\n  dangerous-triggers:\n    disable: true\n' > "$RUNNER_TEMP/reviewed.yml"
cat "$files" "$files.reviewed" | scan online --gh-token "$GH_TOKEN" --config "$RUNNER_TEMP/reviewed.yml" || status=$?
exit "$status"
