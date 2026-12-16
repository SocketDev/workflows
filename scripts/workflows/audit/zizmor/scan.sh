#!/usr/bin/env bash
set -eo pipefail

export PATH="$RUNNER_TEMP/linters/bin:$PATH"
files="$RUNNER_TEMP/audit-files"
node "$WORKFLOW_TOOLS/scripts/reviewed-triggers.mts" "$files"
scan() {
  xargs -0 -r sh -c '"$@" || exit 255' _ zizmor \
    "$@" --no-ignores --min-severity medium --
}
if [[ ! -s "$files.reviewed" ]]; then
  scan --gh-token "$GH_TOKEN" --no-config < "$files"
  exit 0
fi

# Check triggers on every unapproved file. Share one online pass for all other rules.
status=0
scan --offline --no-config < "$files" || status=$?
printf 'rules:\n  dangerous-triggers:\n    disable: true\n' > "$RUNNER_TEMP/reviewed.yml"
cat "$files" "$files.reviewed" | scan --gh-token "$GH_TOKEN" --config "$RUNNER_TEMP/reviewed.yml" || status=$?
exit "$status"
