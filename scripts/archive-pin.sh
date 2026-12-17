#!/usr/bin/env bash
# Shared by the publisher and the audit. The registry never chooses a version.
export package=socketdev/workflows/security-tools

archive_pin() {
  local tool=$1 manifest=.config/security-tools/manifest.json lock=".config/security-tools/$1.txt"
  local key=$1 lock_hash patch_hash='' wheel
  url=''
  case "$tool" in
    skillspector) archive=skillspector.tar.zst ;;
    agentshield)
      archive=agentshield.tar.gz
      lock=.config/security-tools/agentshield/package-lock.json
      key=ecc-agentshield ;;
    zizmor) archive=zizmor.tar.gz ;;
    jactionlint) ;;
    *) return 1 ;;
  esac
  if [[ "$tool" != jactionlint ]]; then
    lock_hash=$(sha256sum "$lock") || return 1
    if [[ "$tool" == skillspector ]]; then
      patch_hash=$(sha256sum scripts/skillspector/reuse-text-views.patch) || return 1
    fi
    # A new zizmor release replaces the temporary build with its locked wheel.
    sha=$(jq -ser --arg key "$key" --arg lock "${lock_hash%% *}" --arg patch "${patch_hash%% *}" '
      def hash($field):
        (.[$field] | strings | select(test("\\A[a-f0-9]{64}\\z"))) //
        error("Fix \($key).archive.\($field) in \(input_filename)");
      if length != 1 then error("Expected one manifest in \(input_filename)") end |
      .[0][$key].archive |
      if type != "object" then error("Restore \($key).archive in \(input_filename)")
      elif $key == "skillspector" and hash("patchSha256") != $patch then
        error("Refresh the SkillSpector patch hash in \(input_filename)")
      elif hash("lockSha256") == $lock then hash("archiveSha256")
      elif $key == "zizmor" then "wheel"
      else error("Refresh the \($key) archive in \(input_filename) after the lock change")
      end
    ' "$manifest") || return 1
    [[ "$sha" == wheel ]] || return 0
  fi
  wheel=$(python3.12 -I -B -S "$(dirname "${BASH_SOURCE[0]}")/scanner_wheels.py" --archive "$tool")
  read -r sha url <<< "$wheel"
  archive=${url##*/}
}

verify_archive() {
  printf '%s  %s\n' "$sha" "${1:-$archive}" | sha256sum -c -
}
