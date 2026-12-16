#!/usr/bin/env bash
set -eo pipefail

status=0
timeout --kill-after=5s 15m "$RUNNER_TEMP/security-tools/bin/python" -I -B \
  "$WORKFLOW_TOOLS/scripts/scan-skills.py" \
  "$RUNNER_TEMP/skill-files" --parallel </dev/null || status=$?
if [[ "$status" == 124 ]]; then
  echo '::error::SkillSpector exceeded the 15-minute scan limit. Check which skills were still running.'
elif [[ "$status" == 1 ]]; then
  echo "::error::SkillSpector failed. Fix any scan errors first. Check the flagged skill folder and its scripts. $AUDIT_REVIEW"
elif [[ "$status" != 0 ]]; then
  echo "::error::SkillSpector stopped with exit code $status. Fix the first scan error above and retry."
fi
if [[ "$status" != 0 ]]; then echo "See $AUDIT_GUIDE for help."; fi
exit "$status"
