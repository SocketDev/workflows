#!/usr/bin/env bash
# Shared by the publisher and the audit. The registry never chooses a version.
export package=socketdev/workflows/security-tools

archive_pin() {
  local tool=$1 manifest=.config/security-tools/manifest.json lock=".config/security-tools/$1.txt"
  local key=$1 pin expected actual wheel
  url=''
  case "$tool" in
    skillspector) archive=skillspector.tar.zst ;;
    agentshield) archive=agentshield.tar.gz; lock=.config/security-tools/agentshield/package-lock.json; key=ecc-agentshield ;;
    zizmor) archive=zizmor.tar.gz ;;
    jactionlint) ;;
    *) return 1 ;;
  esac
  if [[ "$tool" != jactionlint ]]; then
    pin=$(jq -ce --arg key "$key" '.[$key].archive | objects' "$manifest")
    if [[ "$tool" == skillspector ]]; then
      actual=$(sha256sum scripts/skillspector/reuse-text-views.patch)
      expected=$(jq -er .patchSha256 <<< "$pin")
      [[ "${actual%% *}" == "$expected" ]] || {
        echo "Refresh the SkillSpector patch hash in $manifest" >&2
        return 1
      }
    fi
    actual=$(sha256sum "$lock")
    expected=$(jq -er .lockSha256 <<< "$pin")
    [[ "$expected" =~ ^[a-f0-9]{64}$ ]]
    if [[ "${actual%% *}" == "$expected" ]]; then
      sha=$(jq -er .archiveSha256 <<< "$pin")
      [[ "$sha" =~ ^[a-f0-9]{64}$ ]]
      return
    fi
    # A new zizmor release replaces the temporary build with its locked wheel.
    [[ "$tool" == zizmor ]] || { echo "Refresh the $key archive in $manifest for $lock" >&2; return 1; }
  fi
  wheel=$(python3.12 -I -B -S "$(dirname "${BASH_SOURCE[0]}")/scanner_wheels.py" --archive "$tool")
  read -r sha url <<< "$wheel"
  archive=${url##*/}
}

verify_archive() {
  printf '%s  %s\n' "$sha" "${1:-$archive}" | sha256sum -c -
}
