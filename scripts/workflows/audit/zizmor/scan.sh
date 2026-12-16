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

# Check triggers on unreviewed files. Offline, zizmor can't tell which
# checkout version a SHA pins, so leave credential checks to the online pass.
status=0
printf 'rules:\n  artipacked:\n    disable: true\n' > "$RUNNER_TEMP/offline.yml"
scan --offline --config "$RUNNER_TEMP/offline.yml" < "$files" || status=$?

# Check every file online, even if the trigger check failed.
printf 'rules:\n  dangerous-triggers:\n    disable: true\n' > "$RUNNER_TEMP/reviewed.yml"
cat "$files" "$files.reviewed" | scan --gh-token "$GH_TOKEN" --config "$RUNNER_TEMP/reviewed.yml" || status=$?
exit "$status"
