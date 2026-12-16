#!/usr/bin/env bash
# Shared by the publisher and the audit. The registry never chooses a version.
export package=socketdev/workflows/security-tools

archive_pin() {
  local tool=$1 pin="security-tools/$1-archive.json" lock="security-tools/$1.txt"
  local expected actual wheel
  url=''
  case "$tool" in
    skillspector)
      archive=skillspector.tar.zst
      actual=$(sha256sum scripts/skillspector/reuse-text-views.patch)
      expected=$(jq -er .patchSha256 "$pin")
      [[ "${actual%% *}" == "$expected" ]] || { echo "Refresh $pin for the SkillSpector patch" >&2; return 1; }
      ;;
    agentshield) archive=agentshield.tar.gz; lock=security-tools/package-lock.json ;;
    zizmor) archive=zizmor.tar.gz ;;
    jactionlint) ;;
    *) return 1 ;;
  esac
  if [[ "$tool" != jactionlint ]]; then
    actual=$(sha256sum "$lock")
    expected=$(jq -er .lockSha256 "$pin")
    [[ "$expected" =~ ^[a-f0-9]{64}$ ]]
    if [[ "${actual%% *}" == "$expected" ]]; then
      sha=$(jq -er .archiveSha256 "$pin")
      [[ "$sha" =~ ^[a-f0-9]{64}$ ]]
      return
    fi
    # A new zizmor release replaces the temporary build with its locked wheel.
    [[ "$tool" == zizmor ]] || { echo "Refresh $pin for $lock" >&2; return 1; }
  fi
  wheel=$(python3.12 -I -B -S "$(dirname "${BASH_SOURCE[0]}")/scanner_wheels.py" --archive "$tool")
  read -r sha url <<< "$wheel"
  archive=${url##*/}
}

verify_archive() {
  printf '%s  %s\n' "$sha" "${1:-$archive}" | sha256sum -c -
}
