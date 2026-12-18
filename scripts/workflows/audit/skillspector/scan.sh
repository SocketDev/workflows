#!/usr/bin/env bash
set -eo pipefail

status=0
timeout --kill-after=5s 15m "$RUNNER_TEMP/security-tools/bin/python" -I -B \
  "$WORKFLOW_TOOLS/scripts/scan-skills.py" \
  "$RUNNER_TEMP/skill-files" --parallel </dev/null || status=$?
if [[ "$status" == 124 ]]; then
  echo '::error::SkillSpector exceeded the 15-minute scan limit. Coverage is incomplete. Use the progress log to find the skills still scanning, then retry the same commit.'
elif [[ "$status" == 137 ]]; then
  echo '::error::SkillSpector was killed (exit 137). Check the job time and runner logs for a time or memory limit.'
elif [[ "$status" == 1 ]]; then
  echo "::error::SkillSpector failed. Check the messages above for scan gaps or new findings. Keep the report private."
elif [[ "$status" != 0 ]]; then
  echo "::error::SkillSpector stopped with exit code $status. Fix the first scan error above and retry."
fi
if [[ "$status" != 0 ]]; then
  mode='static scan, bundled advisories'
  if [[ "${SOCKET_LIVE_OSV:-}" == true ]]; then
    mode='static scan, live OSV'
  fi
  source "$WORKFLOW_TOOLS/scripts/workflows/audit/failure-context.sh"
  print_audit_failure_context skillspector "$mode" ''
  echo "Skill scan guide: ${AUDIT_SKILL_GUIDE:-$AUDIT_GUIDE}"
fi
exit "$status"
