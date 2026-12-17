#!/usr/bin/env bash
set -eo pipefail

status=0
timeout --kill-after=5s 15m "$RUNNER_TEMP/security-tools/bin/python" -I -B \
  "$WORKFLOW_TOOLS/scripts/scan-skills.py" \
  "$RUNNER_TEMP/skill-files" --parallel </dev/null || status=$?
if [[ "$status" == 124 ]]; then
  echo '::error::SkillSpector exceeded the 15-minute scan limit. Check which skills were still running.'
elif [[ "$status" == 1 ]]; then
  echo "::error::SkillSpector failed. Check the messages above for scan gaps or new findings. Keep the report private."
elif [[ "$status" != 0 ]]; then
  echo "::error::SkillSpector stopped with exit code $status. Fix the first scan error above and retry."
fi
if [[ "$status" != 0 ]]; then
  echo "Skill scan guide: ${AUDIT_SKILL_GUIDE:-$AUDIT_GUIDE}"
fi
exit "$status"
